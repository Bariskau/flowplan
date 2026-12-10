/**
 * Terminal sessions live outside React: each one owns an xterm instance and
 * its DOM node, which the panel moves in and out of view. That keeps the
 * screen, scrollback and cursor intact when tabs switch or the panel closes.
 */
import "@fontsource-variable/jetbrains-mono/wght.css";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { listen } from "@tauri-apps/api/event";
import * as api from "./api";
import { attachChips, cardReference, eraseLength, pasteData } from "./cardRefs";
import { ColourStream } from "./terminalColours";
import type { RunStatus, SessionTool, TerminalSessionInfo } from "../types";

export interface TerminalEntry {
  info: TerminalSessionInfo;
  term: Terminal;
  fit: FitAddon;
  element: HTMLDivElement;
  /** Bytes arrived while the tab was not visible. */
  unread: boolean;
  /** Card references pasted into this session. */
  references: Set<string>;
  /** The agent is in the middle of a turn (not waiting for the person). */
  busy: boolean;
  lastOutput?: number;
  chips: { redraw: () => void; dispose: () => void };
}

type Listener = () => void;

// Ghostty's palette on the panel's own background, with FlowPlan's violet
// and pink in place of yellow and magenta.
const THEME = {
  // See-through: the agent panel's glass shows behind the text.
  background: "rgba(0, 0, 0, 0)",
  foreground: "#ececf1",
  cursor: "#ff4d94",
  cursorAccent: "#1f2025",
  selectionBackground: "rgba(182, 156, 255, 0.28)",
  black: "#1d1f21",
  red: "#ff6b6b",
  green: "#b5bd68",
  yellow: "#b69cff",
  blue: "#81a2be",
  magenta: "#ff6fae",
  cyan: "#8abeb7",
  white: "#c5c8c6",
  brightBlack: "#6b6d76",
  brightRed: "#ff8a8a",
  brightGreen: "#b9ca4a",
  brightYellow: "#cdb8ff",
  brightBlue: "#7aa6da",
  brightMagenta: "#ff94c2",
  brightCyan: "#70c0b1",
  brightWhite: "#ffffff",
};

const FONT_FAMILY = '"JetBrains Mono Variable", Menlo, monospace';
// xterm measures its cell from the font when it opens; the bundled font may
// still be loading then, so terminals measure again once it is in.
const fontReady = typeof document !== "undefined" && document.fonts ? document.fonts.load('13px "JetBrains Mono Variable"') : Promise.resolve();

class TerminalStore {
  private entries = new Map<string, TerminalEntry>();
  private order: string[] = [];
  private listeners = new Set<Listener>();
  private activeId: string | null = null;
  /** Plan chats being started, so a second click waits for the first. */
  private startingChats = new Map<string, Promise<TerminalEntry>>();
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
        entry.busy = false;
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

  /** A plan's agent chat, while it runs. Each plan has at most one. */
  chatForPlan(planId: string | null | undefined): TerminalEntry | null {
    if (!planId) return null;
    return (
      this.list().find(
        (entry) => entry.info.planId === planId && !entry.info.cardId && entry.info.tool !== "shell" && entry.info.exitCode == null,
      ) ?? null
    );
  }

  /**
   * Where a question or a card reference goes. One rule, whichever tab is in
   * front: a card that is running here gets it in its own session; anything
   * else goes to the plan's chat.
   */
  chatTarget(planId: string | null | undefined, cardId?: string | null): TerminalEntry | null {
    if (!planId) return null;
    const run = cardId ? this.findByCard(cardId) : null;
    if (run && run.info.planId === planId && run.info.tool !== "shell") return run;
    return this.chatForPlan(planId);
  }

  /**
   * Asks about a plan: into the agent tab in front or the plan's chat, or
   * as the opening message of a new chat.
   */
  async ask(planId: string, tool: SessionTool, text: string, cardId?: string | null): Promise<TerminalEntry> {
    const target = this.chatTarget(planId, cardId);
    if (target) {
      this.setActive(target.info.id);
      this.sendMessage(target.info.id, text);
      return target;
    }
    const starting = this.startingChats.get(planId);
    if (starting) {
      const entry = await starting;
      this.sendMessage(entry.info.id, text);
      return entry;
    }
    const promise = this.spawn({ tool, planId, message: text }).finally(() => this.startingChats.delete(planId));
    this.startingChats.set(planId, promise);
    return promise;
  }

  /** A live chat in a project that has no plan yet. */
  projectChat(projectId: string | null | undefined): TerminalEntry | null {
    if (!projectId) return null;
    return (
      this.list().find(
        (entry) =>
          entry.info.projectId === projectId &&
          !entry.info.planId &&
          !entry.info.cardId &&
          entry.info.tool !== "shell" &&
          entry.info.exitCode == null,
      ) ?? null
    );
  }

  /** Opens the project's planning chat, or brings back the open one. */
  async openProjectChat(projectId: string, tool: SessionTool, message?: string): Promise<TerminalEntry> {
    const existing = this.projectChat(projectId);
    if (existing) {
      this.setActive(existing.info.id);
      if (message) this.sendMessage(existing.info.id, message);
      return existing;
    }
    return this.spawn({ tool, projectId, message: message ?? null });
  }

  /** Makes a project chat the chat of the plan it created. */
  async bindPlan(id: string, planId: string, title: string) {
    const entry = this.entries.get(id);
    if (!entry) return;
    const info = await api.ptyBindPlan(id, planId, title);
    entry.info = { ...entry.info, ...info };
    this.emit();
  }

  /** The plan's chat: the open one, the one starting, or a new one. */
  openChat(planId: string, tool: SessionTool): Promise<TerminalEntry> {
    // One chat per plan: the open one comes back, whichever agent it runs.
    const existing = this.chatForPlan(planId);
    if (existing) {
      this.setActive(existing.info.id);
      return Promise.resolve(existing);
    }
    const starting = this.startingChats.get(planId);
    if (starting) return starting;
    const promise = this.spawn({ tool, planId }).finally(() => this.startingChats.delete(planId));
    this.startingChats.set(planId, promise);
    return promise;
  }

  /** Sends a message into a session as if typed and submitted. */
  sendMessage(id: string, text: string) {
    const entry = this.entries.get(id);
    if (!entry || entry.info.exitCode != null) return false;
    api.ptyWrite(id, pasteData(entry.term, text)).catch(() => {});
    // Submit once the paste has landed.
    setTimeout(() => api.ptyWrite(id, "\r").catch(() => {}), 120);
    entry.term.focus();
    return true;
  }

  /** Pastes a card reference into a session's input, without sending it. */
  addCardReference(id: string, card: { id: string; title: string }, siblings: string[] = []) {
    const entry = this.entries.get(id);
    if (!entry || entry.info.exitCode != null) return false;
    const reference = cardReference(card, siblings);
    entry.references.add(reference);
    api.ptyWrite(id, pasteData(entry.term, ` ${reference} `)).catch(() => {});
    entry.chips.redraw();
    entry.term.focus();
    return true;
  }

  findByCard(cardId: string) {
    return this.list().find((entry) => entry.info.cardId === cardId && entry.info.exitCode == null) ?? null;
  }

  private createEntry(info: TerminalSessionInfo, term: Terminal, fit: FitAddon, element: HTMLDivElement) {
    const references = new Set<string>();
    const entry: TerminalEntry = { info, term, fit, element, unread: false, busy: false, references, chips: attachChips(term, element, references) };
    this.entries.set(info.id, entry);
    if (!this.order.includes(info.id)) this.order.push(info.id);
    term.onData((data) => {
      if (entry.info.exitCode != null) return;
      // Backspace right after a card reference erases it whole.
      const out = data === "\x7f" ? "\x7f".repeat(eraseLength(term, references)) : data;
      api.ptyWrite(entry.info.id, out).catch(() => {});
    });
    term.onResize(({ cols, rows }) => {
      if (entry.info.exitCode != null) return;
      api.ptyResize(entry.info.id, cols, rows).catch(() => {});
    });
    return entry;
  }

  private newTerminal() {
    const term = new Terminal({
      fontFamily: FONT_FAMILY,
      fontSize: 13,
      lineHeight: 1.15,
      cursorBlink: true,
      allowProposedApi: true,
      allowTransparency: true,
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
    void fontReady.then(() => {
      term.options.fontFamily = "monospace";
      term.options.fontFamily = FONT_FAMILY;
      if (element.isConnected) fit.fit();
    });
    return { term, fit, element };
  }

  async spawn(options: {
    tool: SessionTool;
    projectId?: string | null;
    planId?: string | null;
    cardId?: string | null;
    message?: string | null;
  }): Promise<TerminalEntry> {
    const { term, fit, element } = this.newTerminal();
    const pending: string[] = [];
    const colours = new ColourStream();
    let entry: TerminalEntry | null = null;
    const onData = (bytes: Uint8Array) => {
      const text = colours.convert(bytes);
      if (!entry) {
        pending.push(text);
        return;
      }
      entry.term.write(text);
      this.noteOutput(entry);
      if (this.activeId !== entry.info.id && !entry.unread) {
        entry.unread = true;
        this.emit();
      }
    };
    try {
      const info = await api.ptySpawn({ ...options, cols: term.cols || 100, rows: term.rows || 30, onData });
      entry = this.createEntry(info, term, fit, element);
      for (const text of pending) term.write(text);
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
      const colours = new ColourStream();
      await api
        .ptyAttach(info.id, (bytes) => {
          entry.term.write(colours.convert(bytes));
          this.noteOutput(entry);
        })
        .catch(() => {});
    }
    if (sessions.length && !this.activeId) this.activeId = sessions[sessions.length - 1].id;
    this.emit();
  }

  private busyChecks = new Map<string, number>();

  /**
   * Whether the agent is mid-turn, read from its own footer: Claude Code and
   * Codex show "esc to interrupt" only while they work. Agents without that
   * hint count as busy while output keeps arriving.
   */
  private noteOutput(entry: TerminalEntry) {
    const id = entry.info.id;
    const check = () => {
      const buffer = entry.term.buffer.active;
      const lines: string[] = [];
      for (let row = Math.max(0, buffer.baseY + entry.term.rows - 8); row < buffer.baseY + entry.term.rows; row += 1) {
        lines.push(buffer.getLine(row)?.translateToString(true) ?? "");
      }
      const footer = /esc to interrupt/i.test(lines.join("\n"));
      const quietFor = Date.now() - (entry.lastOutput ?? 0);
      const busy = entry.info.exitCode == null && (footer || (entry.info.tool === "agy" && quietFor < 2500));
      if (busy !== entry.busy) {
        entry.busy = busy;
        this.emit();
      }
    };
    entry.lastOutput = Date.now();
    window.clearTimeout(this.busyChecks.get(id));
    // Once after the burst settles, and again later in case the screen goes quiet.
    this.busyChecks.set(
      id,
      window.setTimeout(() => {
        check();
        this.busyChecks.set(id, window.setTimeout(check, 3000));
      }, 250),
    );
  }

  async kill(id: string) {
    await api.ptyKill(id);
  }

  /** Ends a session and waits until its process has exited. */
  private async end(id: string) {
    const entry = this.entries.get(id);
    if (!entry || entry.info.exitCode != null) return;
    await api.ptyKill(id).catch(() => {});
    for (let waited = 0; waited < 5000 && entry.info.exitCode == null; waited += 50) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  /**
   * Runs the plan's chat on another agent: the open chat ends and a new one
   * starts. The plan lives in FlowPlan, so the new agent picks it up from there.
   */
  async switchChatAgent(planId: string, tool: SessionTool): Promise<TerminalEntry> {
    const current = this.chatForPlan(planId);
    if (current) {
      if (current.info.tool === tool) {
        this.setActive(current.info.id);
        return current;
      }
      await this.end(current.info.id);
      await this.close(current.info.id).catch(() => {});
    }
    return this.openChat(planId, tool);
  }

  /** Ends a card's session and removes its tab, once the card is settled. */
  async retire(id: string) {
    await this.end(id);
    await this.close(id).catch(() => {});
  }

  async close(id: string) {
    const entry = this.entries.get(id);
    if (!entry) return;
    if (entry.info.exitCode == null) throw new Error("Stop the process before closing its tab.");
    await api.ptyClose(id).catch(() => {});
    entry.chips.dispose();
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
