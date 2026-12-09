import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  X,
  Plus,
  TerminalWindow,
  Stop,
  Broom,
  Copy,
  Check,
  FolderOpen,
  CaretDown,
  Sparkle,
  Cube,
  Planet,
} from "@phosphor-icons/react";
import "@xterm/xterm/css/xterm.css";
import { terminals, type TerminalEntry } from "../lib/terminals";
import * as api from "../lib/api";
import type { Project, SessionTool } from "../types";
import IconButton from "./ui/IconButton";
import DropdownMenu, { DropdownItem } from "./ui/DropdownMenu";
import ConfirmDialog from "./ui/ConfirmDialog";

const HEIGHT_KEY = "flowplan.terminal.height";
const MIN_HEIGHT = 160;

export function toolIcon(tool: SessionTool, size = 13) {
  switch (tool) {
    case "claude":
      return <Sparkle size={size} weight="fill" className="text-[#e8875b]" />;
    case "codex":
      return <Cube size={size} weight="fill" className="text-white/70" />;
    case "agy":
      return <Planet size={size} weight="fill" className="text-[#6ea8ff]" />;
    default:
      return <TerminalWindow size={size} className="text-white/55" />;
  }
}

export const TOOL_LABEL: Record<SessionTool, string> = {
  claude: "Claude Code",
  codex: "Codex",
  agy: "Antigravity",
  shell: "Shell",
};

function useTerminals() {
  useSyncExternalStore(terminals.subscribe, terminals.getVersion);
  return { list: terminals.list(), activeId: terminals.active };
}

function StatusDot({ entry }: { entry: TerminalEntry }) {
  if (entry.info.exitCode == null) {
    return <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#5ee38f] shadow-[0_0_8px_rgba(94,227,143,0.7)]" title="Running" />;
  }
  return (
    <span
      className={`h-1.5 w-1.5 shrink-0 rounded-full ${entry.info.exitCode === 0 ? "bg-white/25" : "bg-fp-danger"}`}
      title={`Exited with code ${entry.info.exitCode}`}
    />
  );
}

interface TerminalPanelProps {
  open: boolean;
  onClose: () => void;
  /** Project for new sessions started from the + menu. */
  project: Project | null;
  leftOffset: string;
  rightOffset: string;
  onShowCard: (planId: string, cardId: string) => void;
  onError: (title: string, detail: string) => void;
}

export default function TerminalPanel({ open, onClose, project, leftOffset, rightOffset, onShowCard, onError }: TerminalPanelProps) {
  const { list, activeId } = useTerminals();
  const active = list.find((entry) => entry.info.id === activeId) ?? list[list.length - 1] ?? null;
  const hostRef = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(() => {
    const saved = Number(localStorage.getItem(HEIGHT_KEY));
    return Number.isFinite(saved) && saved >= MIN_HEIGHT ? saved : 300;
  });
  const [confirmStop, setConfirmStop] = useState<TerminalEntry | null>(null);
  const [copied, setCopied] = useState(false);

  // Show the active session's own DOM node in the host.
  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host || !open) return;
    for (const child of Array.from(host.children)) {
      if (!active || child !== active.element) host.removeChild(child);
    }
    if (active && active.element.parentElement !== host) host.appendChild(active.element);
    if (active) {
      requestAnimationFrame(() => {
        try {
          active.fit.fit();
        } catch {}
        active.term.focus();
      });
    }
  }, [active, open]);

  // Keep the terminal grid in step with the panel size.
  useEffect(() => {
    const host = hostRef.current;
    if (!host || !open) return;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const current = terminals.get(terminals.active ?? "");
        try {
          current?.fit.fit();
        } catch {}
      });
    });
    observer.observe(host);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [open]);

  const startResize = useCallback(
    (event: React.PointerEvent) => {
      event.preventDefault();
      const startY = event.clientY;
      const startHeight = height;
      const max = Math.max(MIN_HEIGHT, window.innerHeight - 140);
      const onMove = (move: PointerEvent) => {
        setHeight(Math.min(max, Math.max(MIN_HEIGHT, startHeight + (startY - move.clientY))));
      };
      const onUp = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        setHeight((value) => {
          localStorage.setItem(HEIGHT_KEY, String(value));
          return value;
        });
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    },
    [height],
  );

  const startSession = async (tool: SessionTool) => {
    if (!project) {
      onError("No project folder", "Choose the plan's project folder first, from the toolbar.");
      return;
    }
    try {
      await terminals.spawn({ tool, projectId: project.id });
    } catch (error) {
      onError(`Could not start ${TOOL_LABEL[tool]}`, error instanceof Error ? error.message : String(error));
    }
  };

  const closeTab = async (entry: TerminalEntry) => {
    if (entry.info.exitCode == null) {
      setConfirmStop(entry);
      return;
    }
    await terminals.close(entry.info.id).catch(() => {});
  };

  const copyOutput = async () => {
    if (!active) return;
    const buffer = active.term.buffer.active;
    const lines: string[] = [];
    for (let index = 0; index < buffer.length; index += 1) {
      lines.push(buffer.getLine(index)?.translateToString(true) ?? "");
    }
    await navigator.clipboard.writeText(lines.join("\n").replace(/\n+$/, "")).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1400);
  };

  if (!open) return null;

  return (
    <div
      className="fixed z-40 flex flex-col overflow-hidden rounded-2xl border border-white/8 bg-[rgba(20,21,24,0.94)] backdrop-blur-[28px] shadow-[0_-12px_40px_rgba(0,0,0,0.35)] animate-terminal-in"
      style={{ left: leftOffset, right: rightOffset, bottom: "var(--spacing-fp-gap)", height }}
      aria-label="Terminal"
    >
      {/* Resize handle */}
      <div
        onPointerDown={startResize}
        className="absolute inset-x-0 top-0 z-10 h-1.5 cursor-ns-resize"
        role="separator"
        aria-orientation="horizontal"
        aria-label="Resize terminal"
      />

      {/* Tabs */}
      <div className="flex h-9 shrink-0 items-center gap-1 border-b border-white/[0.06] pl-2 pr-1.5">
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto [scrollbar-width:none]">
          {list.map((entry) => {
            const selected = entry === active;
            return (
              <div
                key={entry.info.id}
                onClick={() => terminals.setActive(entry.info.id)}
                className={`group/tab flex h-7 max-w-[220px] shrink-0 cursor-pointer items-center gap-1.5 rounded-lg pl-2 pr-1 text-[11.5px] transition-colors ${
                  selected ? "bg-white/[0.08] text-white/90" : "text-white/50 hover:bg-white/[0.04] hover:text-white/75"
                }`}
                title={`${TOOL_LABEL[entry.info.tool]} · ${entry.info.cwd}`}
              >
                {toolIcon(entry.info.tool, 12)}
                <span className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">{entry.info.title}</span>
                {entry.unread && !selected ? (
                  <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-fp-info" title="New output" />
                ) : (
                  <StatusDot entry={entry} />
                )}
                <button
                  type="button"
                  aria-label="Close tab"
                  onClick={(event) => {
                    event.stopPropagation();
                    void closeTab(entry);
                  }}
                  className="ml-0.5 flex h-5 w-5 items-center justify-center rounded-md border-none bg-transparent text-white/35 opacity-0 transition-opacity hover:bg-white/10 hover:text-white/80 group-hover/tab:opacity-100"
                >
                  <X size={10} weight="bold" />
                </button>
              </div>
            );
          })}
          <DropdownMenu
            trigger={
              <button
                type="button"
                className="flex h-7 shrink-0 items-center gap-1 rounded-lg border-none bg-transparent px-2 text-[11.5px] text-white/45 hover:bg-white/[0.05] hover:text-white/80"
                aria-label="New terminal"
              >
                <Plus size={12} weight="bold" />
                {list.length === 0 && <span>New</span>}
                <CaretDown size={9} />
              </button>
            }
          >
            <DropdownItem
              onClick={() => void startSession("shell")}
              icon={toolIcon("shell", 14)}
              label="Shell"
              description={project?.path ?? "No project folder"}
            />
            <DropdownItem onClick={() => void startSession("claude")} icon={toolIcon("claude", 14)} label="Claude Code" />
            <DropdownItem onClick={() => void startSession("codex")} icon={toolIcon("codex", 14)} label="Codex" />
            <DropdownItem onClick={() => void startSession("agy")} icon={toolIcon("agy", 14)} label="Antigravity" />
          </DropdownMenu>
        </div>
        <IconButton variant="ghost" size="sm" icon={<X size={12} />} label="Hide terminal (sessions keep running)" onClick={onClose} />
      </div>

      {/* Session bar */}
      {active && (
        <div className="flex h-8 shrink-0 items-center gap-2 border-b border-white/[0.04] px-3 text-[11px] text-white/45">
          <button
            type="button"
            onClick={() => api.revealPath(active.info.cwd).catch((error) => onError("Could not open folder", String(error)))}
            className="flex min-w-0 items-center gap-1.5 rounded-md border-none bg-transparent px-1 py-0.5 font-mono text-white/45 hover:bg-white/[0.05] hover:text-white/80"
            title="Reveal in Finder"
          >
            <FolderOpen size={12} className="shrink-0" />
            <span className="overflow-hidden text-ellipsis whitespace-nowrap [direction:rtl] text-left">{active.info.cwd}</span>
          </button>
          {active.info.cardId && active.info.planId && (
            <button
              type="button"
              onClick={() => onShowCard(active.info.planId!, active.info.cardId!)}
              className="shrink-0 rounded-md border-none bg-white/[0.04] px-2 py-0.5 text-[11px] text-white/60 hover:bg-white/[0.08] hover:text-white/90"
            >
              Show card
            </button>
          )}
          <div className="ml-auto flex shrink-0 items-center gap-0.5">
            <IconButton
              variant="ghost"
              size="sm"
              label={copied ? "Copied" : "Copy output"}
              icon={copied ? <Check size={12} className="text-fp-accent" /> : <Copy size={12} />}
              onClick={() => void copyOutput()}
            />
            <IconButton variant="ghost" size="sm" label="Clear screen" icon={<Broom size={12} />} onClick={() => active.term.clear()} />
            {active.info.exitCode == null && (
              <IconButton
                variant="ghost"
                size="sm"
                label="Stop process"
                icon={<Stop size={12} weight="fill" className="text-fp-danger" />}
                onClick={() => setConfirmStop(active)}
              />
            )}
          </div>
        </div>
      )}

      {/* Screen */}
      <div className="relative min-h-0 flex-1">
        <div ref={hostRef} className="absolute inset-0" />
        {!active && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-center">
            <TerminalWindow size={22} className="text-white/20" />
            <div className="text-[12px] text-white/45">No terminals yet</div>
            <div className="max-w-[340px] text-[11.5px] leading-relaxed text-white/30">
              Run a card to start an agent with the card's brief, or open a shell
              {project ? ` in ${project.name}` : ""} from the + menu.
            </div>
          </div>
        )}
      </div>

      {confirmStop && (
        <ConfirmDialog
          title={confirmStop.info.cardId ? "Stop this run?" : "Stop this process?"}
          onCancel={() => setConfirmStop(null)}
          icon={<Stop size={18} weight="fill" className="text-fp-danger" />}
          actions={[
            {
              label: "Stop",
              variant: "danger",
              onClick: () => {
                const target = confirmStop;
                setConfirmStop(null);
                terminals.kill(target.info.id).catch((error) => onError("Could not stop", String(error)));
              },
            },
          ]}
        >
          {confirmStop.info.cardId
            ? "The agent stops where it is and the card goes back to not started. Changes it already made to files stay; the terminal output is kept until you close the tab."
            : "The process is stopped. Its output stays until you close the tab."}
        </ConfirmDialog>
      )}
    </div>
  );
}
