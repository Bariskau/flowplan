import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import ClampedMarkdown from "./ui/ClampedMarkdown";
import {
  X,
  Plus,
  TerminalWindow,
  Stop,
  Broom,
  Copy,
  Check,
  FolderOpen,
  ArrowsOutSimple,
  ArrowsInSimple,
  CardsThree,
  CaretRight,
} from "@phosphor-icons/react";
import "@xterm/xterm/css/xterm.css";
import { terminals, type TerminalEntry } from "../lib/terminals";
import * as api from "../lib/api";
import { TC } from "../lib/theme";
import type { Card, Project, SessionTool } from "../types";
import { STATUS_COPY, relativeTime } from "./RunFlow";
import DropdownMenu, { DropdownItem } from "./ui/DropdownMenu";
import ConfirmDialog from "./ui/ConfirmDialog";
import ProviderLogo from "./ui/ProviderLogo";
import { useInstalledAgents } from "../lib/defaultAgent";

const MIN_WIDTH = 380;

export function toolIcon(tool: SessionTool, size = 13) {
  if (tool === "shell") return <TerminalWindow size={size} className="text-white/55" />;
  return <ProviderLogo tool={tool} size={size} />;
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

/**
 * Over a session that ended: what happened, and the way back. Starting again
 * can fail (the agent was uninstalled, the folder moved); the reason shows here.
 */
function EndedBar({
  entry,
  card,
  onRestart,
  onClose,
  onShowCard,
}: {
  entry: TerminalEntry;
  card?: Card;
  onRestart: () => Promise<void>;
  onClose: () => void;
  onShowCard?: () => void;
}) {
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const code = entry.info.exitCode;
  const clean = code === 0;
  const label = TOOL_LABEL[entry.info.tool];
  const title = card
    ? card.run?.status === "done"
      ? "This run finished"
      : "This run ended"
    : clean
      ? `${label} ended`
      : `${label} stopped (exit code ${code})`;
  const detail = error
    ? error
    : card
      ? "The card keeps its status and summary. Open the card to review it or run it again."
      : "The conversation above stays readable until you close this tab.";

  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-0 flex justify-center p-3">
      <div className="fp-ended pointer-events-auto flex w-full max-w-[460px] items-start gap-3 p-3">
        <span className={`mt-1 h-2 w-2 shrink-0 rounded-full ${error || !clean ? "bg-fp-danger" : "bg-white/35"}`} />
        <div className="min-w-0 flex-1">
          <div className="text-[13px] font-semibold text-white/90">{error ? `Could not start ${label}` : title}</div>
          <div className="mt-0.5 text-[12px] leading-snug text-white/50">{detail}</div>
          <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
            {card && onShowCard ? (
              <button type="button" onClick={onShowCard} className="fp-ended-primary">
                Open card
              </button>
            ) : (
              <button
                type="button"
                disabled={starting}
                onClick={() => {
                  setStarting(true);
                  setError(null);
                  onRestart()
                    .catch((reason) => setError(reason instanceof Error ? reason.message : String(reason)))
                    .finally(() => setStarting(false));
                }}
                className="fp-ended-primary"
              >
                {starting ? "Starting…" : error ? "Try again" : entry.info.tool === "shell" ? "New shell" : "Start a new chat"}
              </button>
            )}
            <button type="button" onClick={onClose} className="fp-ended-secondary">
              Close tab
            </button>
          </div>
        </div>
      </div>
    </div>
  );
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
  width: number;
  onResize: (width: number) => void;
  /** Project for new sessions started from the + menu. */
  project: Project | null;
  /** The open plan: agents started from + chat about it. */
  planId?: string | null;
  /** The card a session runs, when it runs one. */
  findCard: (planId: string, cardId: string) => Card | undefined;
  onShowCard: (planId: string, cardId: string) => void;
  onError: (title: string, detail: string) => void;
}

/**
 * The agent panel, floating on the right: which run this is and how it is
 * going on top (with Stop), and the agent's own conversation below it.
 */
export default function TerminalPanel({ open, onClose, width, onResize, project, planId, findCard, onShowCard, onError }: TerminalPanelProps) {
  const { list, activeId } = useTerminals();
  const active = list.find((entry) => entry.info.id === activeId) ?? list[list.length - 1] ?? null;
  // Card runs are workers, not chats: they stay off the tab strip (unless one
  // is open) and sit behind the Runs menu.
  const tabs = list.filter((entry) => !entry.info.cardId || entry === active);
  const runs = list.filter((entry) => entry.info.cardId && entry.info.exitCode == null);
  const planChat = planId
    ? list.find((entry) => entry.info.planId === planId && !entry.info.cardId && entry.info.tool !== "shell" && entry.info.exitCode == null) ?? null
    : null;
  const [confirmSwitch, setConfirmSwitch] = useState<SessionTool | null>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const [confirmStop, setConfirmStop] = useState<TerminalEntry | null>(null);
  const [copied, setCopied] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const [resizing, setResizing] = useState(false);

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
      const startX = event.clientX;
      const startWidth = width;
      const max = Math.max(MIN_WIDTH, window.innerWidth - 120);
      setMaximized(false);
      setResizing(true);
      const onMove = (move: PointerEvent) => {
        onResize(Math.round(Math.min(max, Math.max(MIN_WIDTH, startWidth + (startX - move.clientX)))));
      };
      const onUp = () => {
        setResizing(false);
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    },
    [width, onResize],
  );

  const installed = useInstalledAgents();

  const startSession = async (tool: SessionTool) => {
    if (!project) {
      onError("No project folder", "Choose the plan's project folder first, from the toolbar.");
      return;
    }
    try {
      // One chat per plan: another agent takes the chat over instead of a second.
      if (tool !== "shell" && planId) await terminals.switchChatAgent(planId, tool);
      else await terminals.spawn({ tool, projectId: project.id, planId: null });
    } catch (error) {
      onError(`Could not start ${TOOL_LABEL[tool]}`, error instanceof Error ? error.message : String(error));
    }
  };

  /** A new session in place of one that ended: the same chat, project or shell. */
  const restart = async (entry: TerminalEntry) => {
    const { tool, planId: entryPlan, projectId, id } = entry.info;
    if (tool !== "shell" && entryPlan) await terminals.openChat(entryPlan, tool);
    else if (tool !== "shell" && projectId) await terminals.openProjectChat(projectId, tool);
    else await terminals.spawn({ tool, projectId: projectId ?? project?.id ?? null, planId: null });
    await terminals.close(id).catch(() => {});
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

  // A new or chosen tab past the strip's edge scrolls into view.
  const activeTabId = active?.info.id;
  useEffect(() => {
    if (!open || !activeTabId) return;
    document
      .querySelector<HTMLElement>(`[role="tab"][data-session="${CSS.escape(activeTabId)}"]`)
      ?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" });
  }, [open, activeTabId]);

  if (!open) return null;

  const card = active?.info.planId && active.info.cardId ? findCard(active.info.planId, active.info.cardId) : undefined;
  const processRunning = active?.info.exitCode == null;
  // The card's own status when the session runs one, else the process's.
  const runStatus = card?.run?.status ?? (active ? (processRunning ? "running" : active.info.exitCode === 0 ? "done" : "failed") : "pending");
  const statusCopy = STATUS_COPY[runStatus];
  const typeColor = card ? TC[card.type] ?? null : null;

  const iconBtn = (label: string, icon: React.ReactNode, onClick: () => void, pressed?: boolean) => (
    <button type="button" className="fp-icon-btn" aria-label={label} title={label} aria-pressed={pressed} onClick={onClick}>
      {icon}
    </button>
  );

  return (
    <section
      aria-label="Agent"
      className={`fp-dock-right ${resizing ? "select-none" : ""}`}
      style={{ width: maximized ? "min(100%, calc(100vw - 120px))" : width, maxWidth: "calc(100vw - 120px)", transition: resizing ? "none" : "width 0.3s cubic-bezier(0.32,0.72,0,1)" }}
    >
      {/* Resize from the left edge */}
      <div
        onPointerDown={startResize}
        onDoubleClick={() => setMaximized((value) => !value)}
        className="group/resize absolute inset-y-0 left-0 z-10 w-1.5 cursor-col-resize"
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize agent panel"
      >
        <div className="h-full w-[2px] bg-transparent transition-colors group-hover/resize:bg-[#3291ff]/60" />
      </div>

      {/* Sessions */}
      <div className="flex h-[52px] shrink-0 items-center gap-1.5 pl-3 pr-2" data-tauri-drag-region="deep">
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto [scrollbar-width:none]" role="tablist">
          {tabs.map((entry) => {
            const selected = entry === active;
            return (
              <div
                key={entry.info.id}
                role="tab"
                data-session={entry.info.id}
                aria-selected={selected}
                tabIndex={0}
                onClick={() => terminals.setActive(entry.info.id)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") terminals.setActive(entry.info.id);
                }}
                className={`group/tab relative flex h-8 max-w-[220px] shrink-0 items-center gap-2 rounded-full pl-3 pr-1 text-[12px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-[#3291ff]/70 ${
                  selected ? "bg-white/[0.14] text-white" : "text-white/55 hover:bg-white/[0.07] hover:text-white/85"
                }`}
                title={`${TOOL_LABEL[entry.info.tool]} · ${entry.info.cwd}`}
              >
                {toolIcon(entry.info.tool, 13)}
                <span className="min-w-0 truncate font-medium">{entry.info.title}</span>
                {entry.unread && !selected ? (
                  <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#60a5fa]" title="New output" />
                ) : (
                  <StatusDot entry={entry} />
                )}
                <button
                  type="button"
                  aria-label="Close session"
                  onClick={(event) => {
                    event.stopPropagation();
                    void closeTab(entry);
                  }}
                  className="grid h-6 w-6 place-items-center rounded-full border-none bg-transparent text-white/45 opacity-0 transition-opacity hover:bg-white/10 hover:text-white group-hover/tab:opacity-100 focus-visible:opacity-100"
                >
                  <X size={10} weight="bold" />
                </button>
              </div>
            );
          })}
          {runs.length > 0 && (
            <DropdownMenu
              trigger={
                <button
                  type="button"
                  className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border-none bg-transparent px-2.5 text-[12px] font-medium text-white/60 transition-colors hover:bg-white/[0.07] hover:text-white/90"
                  title="Cards running in their own sessions"
                >
                  <span className="h-1.5 w-1.5 rounded-full bg-[#60a5fa] shadow-[0_0_8px_rgba(96,165,250,0.8)]" />
                  {runs.length === 1 ? "1 run" : `${runs.length} runs`}
                </button>
              }
            >
              {runs.map((entry) => (
                <DropdownItem
                  key={entry.info.id}
                  onClick={() => terminals.setActive(entry.info.id)}
                  icon={toolIcon(entry.info.tool, 14)}
                  label={entry.info.title}
                  checked={entry === active}
                  description={`${TOOL_LABEL[entry.info.tool]} · working on this card`}
                />
              ))}
            </DropdownMenu>
          )}
          <DropdownMenu
            trigger={
              list.length === 0 ? (
                <button
                  type="button"
                  className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border-none bg-white/[0.08] pl-2.5 pr-3.5 text-[12.5px] font-medium text-white/85 transition-colors hover:bg-white/[0.13]"
                  title="New chat"
                >
                  <Plus size={13} weight="bold" />
                  New chat
                </button>
              ) : (
                <button type="button" className="fp-icon-btn shrink-0" aria-label="New chat" title="New chat">
                  <Plus size={14} weight="bold" />
                </button>
              )
            }
          >
            {(["claude", "codex", "agy"] as const).map((tool) => {
              const missing = installed !== null && !installed.includes(tool);
              const description = missing
                ? "Not installed"
                : !planId
                  ? "New chat in this folder"
                  : planChat?.info.tool === tool
                    ? "Open the plan's chat"
                    : planChat
                      ? "Move the plan's chat to this agent"
                      : "Start the plan's chat";
              return (
                <DropdownItem
                  key={tool}
                  onClick={() => (planChat && planChat.info.tool !== tool ? setConfirmSwitch(tool) : void startSession(tool))}
                  icon={toolIcon(tool, 14)}
                  label={TOOL_LABEL[tool]}
                  checked={planChat?.info.tool === tool}
                  disabled={missing}
                  description={description}
                />
              );
            })}
            <DropdownItem
              onClick={() => void startSession("shell")}
              icon={toolIcon("shell", 14)}
              label="Shell"
              description={project?.path ?? "No project folder"}
            />
          </DropdownMenu>
        </div>
        {iconBtn(
          maximized ? "Restore size" : "Expand",
          maximized ? <ArrowsInSimple size={15} /> : <ArrowsOutSimple size={15} />,
          () => setMaximized((value) => !value),
          maximized,
        )}
        {iconBtn("Hide (⌘J) — sessions keep running", <X size={15} />, onClose)}
      </div>

      {/* A chat: one quiet line. Closing its tab ends it, so it needs no Stop. */}
      {active && !active.info.cardId && (
        <div className="mx-3 mb-1.5 flex h-8 shrink-0 items-center gap-2 rounded-[10px] px-1.5 text-[11.5px] text-white/50">
          <span className={`h-[7px] w-[7px] shrink-0 rounded-full ${processRunning ? "bg-[#5ee38f]" : active.info.exitCode === 0 ? "bg-white/30" : "bg-fp-danger"}`} />
          <span className="shrink-0 font-medium text-white/75">{processRunning ? "Live" : "Ended"}</span>
          <span className="shrink-0">· {TOOL_LABEL[active.info.tool]}</span>
          <button
            type="button"
            onClick={() => api.revealPath(active.info.cwd).catch((error) => onError("Could not open folder", String(error)))}
            className="ml-1 inline-flex min-w-0 flex-1 items-center gap-1.5 border-none bg-transparent p-0 text-left font-mono text-[11px] text-white/35 transition-colors hover:text-white/75"
            title={`Reveal ${active.info.cwd} in Finder`}
          >
            <FolderOpen size={12} className="shrink-0" />
            <span className="truncate [direction:rtl]">{active.info.cwd}</span>
          </button>
          {iconBtn(copied ? "Copied" : "Copy conversation", copied ? <Check size={14} className="text-fp-accent" /> : <Copy size={14} />, () => void copyOutput())}
          {iconBtn("Clear screen", <Broom size={14} />, () => active.term.clear())}
        </div>
      )}

      {/* Run: what this card's session is doing, and Stop */}
      {active && active.info.cardId && (
        <div className="mx-3 mb-2 shrink-0 rounded-[18px] bg-white/[0.06] p-3 shadow-[inset_0_0_0_1px_rgba(255,255,255,0.06)]">
          <div className="flex items-center gap-3">
            <div
              className="grid h-9 w-9 shrink-0 place-items-center rounded-[11px]"
              style={{ background: typeColor ? `${typeColor.c}26` : "rgba(255,255,255,0.08)" }}
            >
              {toolIcon(active.info.tool, 17)}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="truncate text-[13px] font-semibold text-white">{card?.title ?? active.info.title}</span>
              </div>
              <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[11.5px] text-white/50">
                <span className={`h-[7px] w-[7px] shrink-0 rounded-full ${statusCopy.dot}`} />
                <span className="shrink-0 font-medium text-white/75">{card ? statusCopy.label : processRunning ? "Running" : `Exited (${active.info.exitCode})`}</span>
                <span className="shrink-0">· {TOOL_LABEL[active.info.tool]}</span>
                {card?.run?.startedAt && <span className="shrink-0">· {relativeTime(card.run.finishedAt ?? card.run.startedAt)}</span>}
              </div>
            </div>
            {processRunning && card?.run?.status && card.run.status !== "running" ? (
              // The card is settled; the agent stays open for follow-up questions.
              <button
                type="button"
                onClick={() => void terminals.kill(active.info.id).catch(() => {})}
                title="End this agent session; the card keeps its result"
                className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border-none bg-white/[0.09] px-3.5 text-[12px] font-medium text-white/80 transition-[background,transform] hover:bg-white/[0.14] active:scale-[0.97]"
              >
                End session
              </button>
            ) : processRunning ? (
              <button
                type="button"
                onClick={() => setConfirmStop(active)}
                className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border-none bg-[#ff453a]/90 px-3.5 text-[12px] font-semibold text-white transition-[background,transform] hover:bg-[#ff453a] active:scale-[0.97]"
              >
                <Stop size={11} weight="fill" />
                Stop
              </button>
            ) : (
              <span className="shrink-0 rounded-full bg-white/[0.08] px-2.5 py-1 text-[11px] font-medium text-white/55">Finished</span>
            )}
          </div>
          {card?.run?.summary && (
            <div className="mt-2.5">
              <ClampedMarkdown text={card.run.summary} lines={3} fontSize={12} />
            </div>
          )}
          <div className="mt-2.5 flex items-center gap-1 border-t border-white/[0.06] pt-2">
            <button
              type="button"
              onClick={() => api.revealPath(active.info.cwd).catch((error) => onError("Could not open folder", String(error)))}
              className="inline-flex min-w-0 flex-1 items-center gap-1.5 rounded-full border-none bg-transparent px-1.5 py-1 text-left font-mono text-[11px] text-white/45 transition-colors hover:text-white/80"
              title={`Reveal ${active.info.cwd} in Finder`}
            >
              <FolderOpen size={13} className="shrink-0" />
              <span className="truncate [direction:rtl]">{active.info.cwd}</span>
            </button>
            {card &&
              iconBtn("Show card", <CardsThree size={15} />, () => onShowCard(active.info.planId!, active.info.cardId!))}
            {iconBtn(copied ? "Copied" : "Copy conversation", copied ? <Check size={15} className="text-fp-accent" /> : <Copy size={15} />, () => void copyOutput())}
            {iconBtn("Clear screen", <Broom size={15} />, () => active.term.clear())}
          </div>
        </div>
      )}

      {/* Chat: the agent's own session */}
      <div className="relative min-h-0 flex-1 overflow-hidden">
        <div ref={hostRef} className="absolute inset-0 py-2 pl-3 pr-1" />
        {active && !processRunning && (
          <EndedBar
            key={active.info.id}
            entry={active}
            card={card}
            onRestart={() => restart(active)}
            onClose={() => void terminals.close(active.info.id).catch(() => {})}
            onShowCard={card ? () => onShowCard(active.info.planId!, active.info.cardId!) : undefined}
          />
        )}
        {!active && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 px-8 text-center">
            <div className="grid h-11 w-11 place-items-center rounded-[14px] bg-white/[0.07]">
              <TerminalWindow size={20} className="text-white/55" />
            </div>
            <div className="mt-1 text-[13px] font-semibold text-white/85">No agent running</div>
            <div className="max-w-[300px] text-[12px] leading-relaxed text-white/45">
              Run a card or the plan, or open a chat with +. While a chat is open, a card's
              Send to chat button adds it to your message.
            </div>
            <span className="mt-1 inline-flex items-center gap-1 text-[11px] text-white/30">
              <CaretRight size={10} /> ⌘J shows and hides this panel
            </span>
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
            ? "The agent stops where it is and the card goes back to not started. Changes it already made to files stay; the conversation is kept until you close the session."
            : "The process is stopped. Its output stays until you close the session."}
        </ConfirmDialog>
      )}
      {confirmSwitch && planChat && (
        <ConfirmDialog
          title={`Move the plan's chat to ${TOOL_LABEL[confirmSwitch]}?`}
          onCancel={() => setConfirmSwitch(null)}
          icon={toolIcon(confirmSwitch, 18)}
          actions={[
            {
              label: `Switch to ${TOOL_LABEL[confirmSwitch]}`,
              variant: "accent",
              onClick: () => {
                const tool = confirmSwitch;
                setConfirmSwitch(null);
                void startSession(tool);
              },
            },
          ]}
        >
          {`The ${TOOL_LABEL[planChat.info.tool]} chat ends and ${TOOL_LABEL[confirmSwitch]} takes over. The plan and its cards stay as they are, and the new agent reads them from FlowPlan; the old conversation itself does not carry over.`}
        </ConfirmDialog>
      )}
    </section>
  );
}
