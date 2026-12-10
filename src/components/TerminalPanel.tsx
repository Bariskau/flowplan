import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  X,
  TerminalWindow,
  Stop,
  Broom,
  Copy,
  Check,
  ArrowsOutSimple,
  ArrowsInSimple,
  CaretRight,
  CaretDown,
  ArrowLeft,
} from "@phosphor-icons/react";
import "@xterm/xterm/css/xterm.css";
import { terminals, type TerminalEntry } from "../lib/terminals";
import type { Card, Project, SessionTool } from "../types";
import { STATUS_COPY } from "./RunFlow";
import DropdownMenu, { DropdownItem } from "./ui/DropdownMenu";
import ConfirmDialog from "./ui/ConfirmDialog";
import ProviderLogo from "./ui/ProviderLogo";
import { useAvailableAgent, useInstalledAgents } from "../lib/defaultAgent";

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
  // One chat: the plan's (or, before a plan exists, the folder's). Card runs
  // are workers: the panel shows one only when it is picked from the Runs menu.
  const chat =
    list
      .filter(
        (entry) =>
          !entry.info.cardId &&
          entry.info.tool !== "shell" &&
          (planId ? entry.info.planId === planId : !!project && entry.info.projectId === project.id && !entry.info.planId),
      )
      .sort((a, b) => Number(a.info.exitCode == null) - Number(b.info.exitCode == null))
      .at(-1) ?? null;
  const selected = list.find((entry) => entry.info.id === activeId) ?? null;
  // Anything but the chat (a card run, or an install command's shell) is shown
  // only while picked, with a way back to the chat.
  const active = selected && selected !== chat && (selected.info.cardId || selected.info.tool === "shell") ? selected : chat;
  const runs = list.filter((entry) => (entry.info.cardId || entry.info.tool === "shell") && entry.info.exitCode == null);
  const chatLive = chat?.info.exitCode == null && !!chat;
  const [confirmSwitch, setConfirmSwitch] = useState<SessionTool | null>(null);
  const availableAgent = useAvailableAgent();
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
        const current = terminals.list().find((entry) => entry.element.parentElement === host);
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

  /** Starts the chat on this agent; a live chat on another agent ends first, and its history goes with it. */
  const startChat = async (tool: SessionTool) => {
    if (!project) {
      onError("No project folder", "Choose the plan's project folder first, from the toolbar.");
      return;
    }
    try {
      if (planId) await terminals.switchChatAgent(planId, tool);
      else {
        if (chat && chat.info.tool !== tool) await terminals.retire(chat.info.id);
        await terminals.openProjectChat(project.id, tool);
      }
    } catch (error) {
      onError(`Could not start ${TOOL_LABEL[tool]}`, error instanceof Error ? error.message : String(error));
    }
  };

  const chooseAgent = (tool: SessionTool) => {
    if (chat && chat.info.tool === tool && chatLive) terminals.setActive(chat.info.id);
    else if (chatLive) setConfirmSwitch(tool);
    else void startChat(tool);
  };

  /** A new session in place of one that ended: the same chat, project or shell. */
  const restart = async (entry: TerminalEntry) => {
    const { tool, planId: entryPlan, projectId, id } = entry.info;
    if (tool !== "shell" && entryPlan) await terminals.openChat(entryPlan, tool);
    else if (tool !== "shell" && projectId) await terminals.openProjectChat(projectId, tool);
    else await terminals.spawn({ tool, projectId: projectId ?? project?.id ?? null, planId: null });
    await terminals.close(id).catch(() => {});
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

  const card = active?.info.planId && active.info.cardId ? findCard(active.info.planId, active.info.cardId) : undefined;
  const processRunning = active?.info.exitCode == null;
  // The card's own status when the session runs one, else the process's.
  const runStatus = card?.run?.status ?? (active ? (processRunning ? "running" : active.info.exitCode === 0 ? "done" : "failed") : "pending");
  const statusCopy = STATUS_COPY[runStatus];

  const iconBtn = (label: string, icon: React.ReactNode, onClick: () => void, pressed?: boolean) => (
    <button type="button" className="fp-icon-btn" aria-label={label} title={label} aria-pressed={pressed} onClick={onClick}>
      {icon}
    </button>
  );

  return (
    <section
      aria-label="Agent"
      className={`fp-dock-right fp-agent ${resizing ? "select-none" : ""}`}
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

      {/* Header: the chat's agent, or the card run being watched */}
      <div className="flex h-[52px] shrink-0 items-center gap-1 pl-3 pr-2" data-tauri-drag-region="deep" data-titlebar>
        {active && active !== chat ? (
          <>
            <button
              type="button"
              onClick={() => terminals.setActive(chat ? chat.info.id : null)}
              className="grid h-8 w-8 shrink-0 place-items-center rounded-full border-none bg-transparent text-white/60 transition-colors hover:bg-white/[0.08] hover:text-white"
              aria-label="Back to the chat"
              title="Back to the chat"
            >
              <ArrowLeft size={14} weight="bold" />
            </button>
            <button
              type="button"
              onClick={() => card && onShowCard(active.info.planId!, active.info.cardId!)}
              className="inline-flex min-w-0 items-center gap-2 rounded-full border-none bg-transparent px-1.5 py-1 text-left transition-colors hover:bg-white/[0.06]"
              title={`${card ? statusCopy.label : processRunning ? "Running" : "Ended"} · ${TOOL_LABEL[active.info.tool]} · open the card`}
            >
              <span className={`h-[7px] w-[7px] shrink-0 rounded-full ${statusCopy.dot}`} />
              <span className="truncate text-[13px] font-semibold text-white/90">{card?.title ?? active.info.title}</span>
            </button>
          </>
        ) : (
          <DropdownMenu
            trigger={
              <button
                type="button"
                className="inline-flex h-8 min-w-0 items-center gap-2 rounded-full border-none bg-transparent pl-2 pr-2.5 text-[13px] font-semibold text-white/90 transition-colors hover:bg-white/[0.08]"
                title="Choose the agent for this chat"
              >
                {chat ? toolIcon(chat.info.tool, 15) : <TerminalWindow size={15} className="text-white/55" />}
                <span className="truncate">{chat ? TOOL_LABEL[chat.info.tool] : "Choose an agent"}</span>
                {chat && (
                  <span
                    className={`h-[7px] w-[7px] shrink-0 rounded-full ${chatLive ? "bg-[#5ee38f]" : "bg-white/30"}`}
                    title={chatLive ? "Live" : "Ended"}
                  />
                )}
                <CaretDown size={11} weight="bold" className="shrink-0 text-white/45" />
              </button>
            }
          >
            {(["claude", "codex", "agy"] as const).map((tool) => {
              const missing = installed !== null && !installed.includes(tool);
              const current = chat?.info.tool === tool && chatLive;
              return (
                <DropdownItem
                  key={tool}
                  onClick={() => chooseAgent(tool)}
                  icon={toolIcon(tool, 14)}
                  label={TOOL_LABEL[tool]}
                  checked={current}
                  disabled={missing}
                  description={missing ? "Not installed" : current ? "Current chat" : chatLive ? "Starts over with a new chat" : "Start the chat"}
                />
              );
            })}
          </DropdownMenu>
        )}
        <div className="min-w-0 flex-1" data-tauri-drag-region="deep" />
        {runs.length > 0 && (
          <DropdownMenu
            align="right"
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
        {active && active !== chat && processRunning && (!card?.run?.status || card.run.status === "running") && (
          <button
            type="button"
            onClick={() => setConfirmStop(active)}
            className="ml-1 inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border-none bg-[#ff453a]/90 px-3 text-[12px] font-semibold text-white transition-[background,transform] hover:bg-[#ff453a] active:scale-[0.97]"
          >
            <Stop size={10} weight="fill" />
            Stop
          </button>
        )}
        {active && !active.info.cardId && (
          <>
            {iconBtn(copied ? "Copied" : "Copy conversation", copied ? <Check size={14} className="text-fp-accent" /> : <Copy size={14} />, () => void copyOutput())}
            {iconBtn("Clear screen", <Broom size={14} />, () => active.term.clear())}
          </>
        )}
        {iconBtn(
          maximized ? "Restore size" : "Expand",
          maximized ? <ArrowsInSimple size={15} /> : <ArrowsOutSimple size={15} />,
          () => setMaximized((value) => !value),
          maximized,
        )}
        {iconBtn("Hide (⌘J) — the chat keeps running", <X size={15} />, onClose)}
      </div>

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
            <div className="mt-1 text-[13px] font-semibold text-white/85">No chat yet</div>
            <div className="max-w-[300px] text-[12px] leading-relaxed text-white/45">
              The chat plans with you and answers questions about the cards. Card runs work in their own sessions.
            </div>
            {availableAgent && project && (
              <button
                type="button"
                onClick={() => void startChat(availableAgent)}
                className="mt-2 inline-flex h-8 items-center gap-2 rounded-full border-none bg-white/[0.1] px-3.5 text-[12.5px] font-medium text-white/90 transition-colors hover:bg-white/[0.16]"
              >
                {toolIcon(availableAgent, 14)}
                Start a chat with {TOOL_LABEL[availableAgent]}
              </button>
            )}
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
      {confirmSwitch && chat && (
        <ConfirmDialog
          title={`Start over with ${TOOL_LABEL[confirmSwitch]}?`}
          onCancel={() => setConfirmSwitch(null)}
          icon={toolIcon(confirmSwitch, 18)}
          actions={[
            {
              label: `Start ${TOOL_LABEL[confirmSwitch]}`,
              variant: "accent",
              onClick: () => {
                const tool = confirmSwitch;
                setConfirmSwitch(null);
                void startChat(tool);
              },
            },
          ]}
        >
          {`The ${TOOL_LABEL[chat.info.tool]} chat ends and its history is cleared. ${TOOL_LABEL[confirmSwitch]} starts a new chat; the plan and its cards stay as they are.`}
        </ConfirmDialog>
      )}
    </section>
  );
}
