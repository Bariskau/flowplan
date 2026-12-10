/**
 * Terminal sessions live outside React: each one owns an xterm instance and
 * its DOM node, which the panel moves in and out of view. That keeps the
 * screen, scrollback and cursor intact when tabs switch or the panel closes.
 */
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { listen } from "@tauri-apps/api/event";
import * as api from "./api";
import type { RunStatus, SessionTool, TerminalSessionInfo } from "../types";

export interface TerminalEntry {
  info: TerminalSessionInfo;
  term: Terminal;
  fit: FitAddon;
  element: HTMLDivElement;
  /** Bytes arrived while the tab was not visible. */
  unread: boolean;
}

type Listener = () => void;

const THEME = {
  background: "#00000000",
  foreground: "#d6d6dc",
  cursor: "#ff4d94",
  cursorAccent: "#141518",
  selectionBackground: "rgba(255, 77, 148, 0.28)",
  black: "#1c1d21",
  red: "#ff6b6b",
  green: "#5ee38f",
  yellow: "#f7c95c",
  blue: "#6ea8ff",
  magenta: "#d78bff",
  cyan: "#5fd7e6",
  white: "#d6d6dc",
  brightBlack: "#5b5d66",
  brightRed: "#ff8a8a",
  brightGreen: "#86f0ae",
  brightYellow: "#ffdc8a",
  brightBlue: "#94c0ff",
  brightMagenta: "#e6adff",
  brightCyan: "#8ce8f2",
  brightWhite: "#ffffff",
};

class TerminalStore {
  private entries = new Map<string, TerminalEntry>();
  private order: string[] = [];
  private listeners = new Set<Listener>();
  private activeId: string | null = null;
  private exitUnlisten: Promise<() => void> | null = null;
  private version = 0;

  subscribe = (listener: Listener) => {
    this.listeners.add(listener);
    this.ensureExitListener();
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** Changes on every update; for useSyncExternalStore. */
  getVersion = () => this.version;

  private emit() {
    this.version += 1;
    for (const listener of this.listeners) listener();
  }

  private ensureExitListener() {
    if (this.exitUnlisten || !api.isDesktop()) return;
    this.exitUnlisten = listen<{ sessionId: string; exitCode: number; cardStatus?: RunStatus | null }>(
      "pty-exit",
      (event) => {
        const entry = this.entries.get(event.payload.sessionId);
        if (!entry) return;
        entry.info = { ...entry.info, exitCode: event.payload.exitCode };
        entry.term.write(
          `\r\n\x1b[2m── Process exited with code ${event.payload.exitCode}. Close this tab or start a new session. ──\x1b[0m\r\n`,
        );
        this.emit();
      },
    );
  }

  list(): TerminalEntry[] {
    return this.order.map((id) => this.entries.get(id)).filter((entry): entry is TerminalEntry => !!entry);
  }

  get(id: string) {
    return this.entries.get(id) ?? null;
  }

  get active() {
    return this.activeId;
  }

  setActive(id: string | null) {
    this.activeId = id;
    const entry = id ? this.entries.get(id) : null;
    if (entry) entry.unread = false;
    this.emit();
  }

  findByCard(cardId: string) {
    return this.list().find((entry) => entry.info.cardId === cardId && entry.info.exitCode == null) ?? null;
  }

  private createEntry(info: TerminalSessionInfo, term: Terminal, fit: FitAddon, element: HTMLDivElement) {
    const entry: TerminalEntry = { info, term, fit, element, unread: false };
    this.entries.set(info.id, entry);
    if (!this.order.includes(info.id)) this.order.push(info.id);
    term.onData((data) => {
      if (entry.info.exitCode != null) return;
      api.ptyWrite(entry.info.id, data).catch(() => {});
    });
    term.onResize(({ cols, rows }) => {
      if (entry.info.exitCode != null) return;
      api.ptyResize(entry.info.id, cols, rows).catch(() => {});
    });
    return entry;
  }

  private newTerminal() {
    const term = new Terminal({
      fontFamily: '"SF Mono", "JetBrains Mono", Menlo, monospace',
      fontSize: 11.5,
      lineHeight: 1.3,
      cursorBlink: true,
      allowTransparency: true,
      allowProposedApi: true,
      scrollback: 5000,
      theme: THEME,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.loadAddon(
      new WebLinksAddon((event, uri) => {
        event.preventDefault();
        api.openExternalUrl(uri).catch(() => {});
      }),
    );
    const element = document.createElement("div");
    element.className = "fp-terminal-host";
    term.open(element);
    return { term, fit, element };
  }

  async spawn(options: {
    tool: SessionTool;
    projectId?: string | null;
    planId?: string | null;
    cardId?: string | null;
  }): Promise<TerminalEntry> {
    const { term, fit, element } = this.newTerminal();
    const pending: Uint8Array[] = [];
    let entry: TerminalEntry | null = null;
    const onData = (bytes: Uint8Array) => {
      if (!entry) {
        pending.push(bytes);
        return;
      }
      entry.term.write(bytes);
      if (this.activeId !== entry.info.id && !entry.unread) {
        entry.unread = true;
        this.emit();
      }
    };
    try {
      const info = await api.ptySpawn({ ...options, cols: term.cols || 100, rows: term.rows || 30, onData });
      entry = this.createEntry(info, term, fit, element);
      for (const bytes of pending) term.write(bytes);
      this.activeId = info.id;
      this.emit();
      return entry;
    } catch (error) {
      term.dispose();
      throw error;
    }
  }

  /** Picks up sessions that kept running while the window reloaded. */
  async restore() {
    const sessions = await api.ptyList().catch(() => []);
    for (const info of sessions) {
      if (this.entries.has(info.id)) continue;
      const { term, fit, element } = this.newTerminal();
      const entry = this.createEntry(info, term, fit, element);
      await api
        .ptyAttach(info.id, (bytes) => {
          entry.term.write(bytes);
        })
        .catch(() => {});
    }
    if (sessions.length && !this.activeId) this.activeId = sessions[sessions.length - 1].id;
    this.emit();
  }

  async kill(id: string) {
    await api.ptyKill(id);
  }

  async close(id: string) {
    const entry = this.entries.get(id);
    if (!entry) return;
    if (entry.info.exitCode == null) throw new Error("Stop the process before closing its tab.");
    await api.ptyClose(id).catch(() => {});
    entry.term.dispose();
    entry.element.remove();
    this.entries.delete(id);
    this.order = this.order.filter((candidate) => candidate !== id);
    if (this.activeId === id) this.activeId = this.order[this.order.length - 1] ?? null;
    this.emit();
  }

  runningCount() {
    return this.list().filter((entry) => entry.info.exitCode == null).length;
  }
}

export const terminals = new TerminalStore();
