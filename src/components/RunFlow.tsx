/**
 * Everything between "Run this card" and a live agent terminal: the checks
 * that come first, the agent picker, and the card's run status in the drawer.
 * Each situation that can block or surprise a run has its own answer here.
 */
import { Sheet } from "./ui/Sheet";
import ClampedMarkdown from "./ui/ClampedMarkdown";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
  Play,
  TerminalWindow,
  FolderSimpleDashed,
  FolderSimple,
  Warning,
  GitBranch,
  ArrowsClockwise,
  Copy,
  Check,
  X,
  Plugs,
  Info,
} from "@phosphor-icons/react";
import * as api from "../lib/api";
import { terminals } from "../lib/terminals";
import type { Card, CliInfo, CliTool, Plan, Project, RunPreflight, RunStatus } from "../types";
import Button from "./ui/Button";
import ConfirmDialog from "./ui/ConfirmDialog";
import { toolIcon, TOOL_LABEL } from "./TerminalPanel";

const LAST_TOOL_KEY = "flowplan.run.lastTool";

interface RunFlowOptions {
  plans: Plan[];
  projects: Project[];
  /** Picks a folder and makes it the plan's project; resolves false on cancel. */
  chooseProjectForPlan: (planId: string) => Promise<boolean>;
  relinkProject: (projectId: string) => Promise<void>;
  openTerminal: () => void;
  showCard: (planId: string, cardId: string) => void;
  notify: (title: string, detail: string, error?: boolean) => void;
  /** Re-reads app state after a status change. */
  refresh: () => void;
}

interface DialogState {
  planId: string;
  cardId: string;
  preflight: RunPreflight;
}

type Blocker =
  | { kind: "no-project"; planId: string; cardId: string }
  | { kind: "missing-folder"; projectId: string; path: string; planId: string; cardId: string }
  | { kind: "no-server"; planId: string; cardId: string; preflight: RunPreflight };

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={() => {
        void navigator.clipboard.writeText(text).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1400);
        });
      }}
      className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border-none bg-transparent text-white/40 hover:bg-white/[0.06] hover:text-white/80"
      aria-label="Copy command"
      title="Copy"
    >
      {copied ? <Check size={11} className="text-fp-accent" /> : <Copy size={11} />}
    </button>
  );
}

/** A shell command the user can read, copy or run in the terminal. */
export function CommandRow({ command, onRun }: { command: string; onRun?: () => void }) {
  return (
    <div className="flex items-center gap-1 rounded-lg border border-white/[0.06] bg-black/25 py-1 pl-2.5 pr-1">
      <code className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap font-mono text-[11px] text-white/70 [scrollbar-width:none]">
        {command}
      </code>
      <CopyButton text={command} />
      {onRun && (
        <button
          type="button"
          onClick={onRun}
          className="flex h-6 shrink-0 items-center gap-1 rounded-md border-none bg-white/[0.06] px-2 text-[11px] font-medium text-white/75 hover:bg-white/[0.1] hover:text-white"
        >
          <Play size={9} weight="fill" /> Run
        </button>
      )}
    </div>
  );
}

/** Opens a shell and runs a fixed command in it, visibly. */
export async function runInShell(command: string, projectId: string | null, openTerminal: () => void) {
  const entry = await terminals.spawn({ tool: "shell", projectId });
  openTerminal();
  // Give the login shell a moment to print its prompt first.
  setTimeout(() => {
    void api.ptyWrite(entry.info.id, `${command}\r`);
  }, 350);
}

function Notice({ tone, icon, children }: { tone: "warn" | "info" | "danger"; icon: ReactNode; children: ReactNode }) {
  const toneClass =
    tone === "danger"
      ? "border-fp-danger/20 bg-fp-danger/[0.06] text-fp-danger/90"
      : tone === "warn"
        ? "border-[rgba(247,201,92,0.18)] bg-[rgba(247,201,92,0.05)] text-[#f7d58a]"
        : "border-white/[0.06] bg-white/[0.025] text-white/60";
  return (
    <div className={`flex gap-2 rounded-xl border px-3 py-2 text-[11.5px] leading-relaxed ${toneClass}`}>
      <span className="mt-[2px] shrink-0">{icon}</span>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

/* ---------------- The run sheet ---------------- */

function RunSheet({
  state,
  card,
  tools,
  detecting,
  onRedetect,
  onCancel,
  onRun,
  onRunDependency,
  onOpenShell,
  onRunCommand,
}: {
  state: DialogState;
  card: Card;
  tools: CliInfo[];
  detecting: boolean;
  onRedetect: () => void;
  onCancel: () => void;
  onRun: (tool: CliTool, remember: boolean) => void;
  onRunDependency: (cardId: string) => void;
  onOpenShell: () => void;
  onRunCommand: (command: string) => void;
}) {
  const { preflight } = state;
  const initial = (() => {
    const stored = localStorage.getItem(LAST_TOOL_KEY) as CliTool | null;
    const preferred = preflight.defaultCli ?? stored ?? "claude";
    const installed = tools.find((tool) => tool.tool === preferred && tool.installed);
    return installed?.tool ?? tools.find((tool) => tool.installed)?.tool ?? preferred;
  })();
  const [tool, setTool] = useState<CliTool>(initial);
  const [remember, setRemember] = useState(!preflight.defaultCli);
  const chosen = tools.find((candidate) => candidate.tool === tool);

  useEffect(() => {
    // Detection finished after the sheet opened: move off a missing tool.
    if (chosen && !chosen.installed) {
      const fallback = tools.find((candidate) => candidate.installed);
      if (fallback && tool === initial) setTool(fallback.tool);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tools]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);

  const warnings = [
    !preflight.isGitRepo,
    (preflight.dirtyFiles ?? 0) > 0,
    preflight.unfinishedDependencies.length > 0,
    preflight.othersRunningInFolder.length > 0,
  ].filter(Boolean).length;
  const canRun = !!chosen?.installed;

  return (
    <div
      className="fixed inset-0 z-[1100] flex items-center justify-center fp-scrim animate-modal-overlay"
      onClick={onCancel}
      role="presentation"
    >
      <Sheet
        role="dialog"
        aria-modal="true"
        aria-label={`Run ${card.title}`}
        onClick={(event) => event.stopPropagation()}
        className="flex max-h-[calc(100vh-64px)] w-[460px] max-w-[calc(100vw-48px)] flex-col overflow-hidden rounded-[22px] animate-modal-in"
      >
        <div className="flex items-start gap-3 border-b border-white/[0.06] px-5 pb-4 pt-5">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-fp-success/10 text-fp-success ring-1 ring-inset ring-fp-success/20">
            <Play size={13} weight="fill" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-[10px] font-medium uppercase tracking-[0.14em] text-white/30">Run card</div>
            <h2 className="truncate text-[14px] font-semibold tracking-[-0.01em] text-white/92">{card.title}</h2>
          </div>
          <button
            type="button"
            onClick={onCancel}
            aria-label="Close"
            className="flex h-7 w-7 items-center justify-center rounded-lg border-none bg-transparent text-white/35 hover:bg-white/[0.06] hover:text-white/80"
          >
            <X size={12} weight="bold" />
          </button>
        </div>

        <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 py-4 [scrollbar-width:thin]">
          {/* Where */}
          <div>
            <div className="fp-label">Runs in</div>
            <button
              type="button"
              onClick={() => preflight.projectPath && void api.revealPath(preflight.projectPath)}
              className="flex w-full items-center gap-2 rounded-xl border border-white/[0.06] bg-white/[0.025] px-3 py-2 text-left hover:bg-white/[0.04]"
              title="Reveal in Finder"
            >
              <FolderSimple size={14} className="shrink-0 text-white/45" />
              <div className="min-w-0 flex-1">
                <div className="truncate text-[12px] font-medium text-white/85">{preflight.projectName}</div>
                <div className="truncate font-mono text-[10.5px] text-white/35">{preflight.projectPath}</div>
              </div>
              {preflight.otherProjectThanPlan && (
                <span className="shrink-0 rounded-full bg-white/[0.05] px-2 py-0.5 text-[10px] text-white/45">
                  Card's own project
                </span>
              )}
            </button>
          </div>

          {/* Who */}
          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <span className="fp-label !mb-0">Agent</span>
              <button
                type="button"
                onClick={onRedetect}
                disabled={detecting}
                className="flex items-center gap-1 border-none bg-transparent p-0 text-[10.5px] text-white/35 hover:text-white/70 disabled:opacity-50"
              >
                <ArrowsClockwise size={10} className={detecting ? "animate-spin" : ""} />
                {detecting ? "Detecting…" : "Re-detect"}
              </button>
            </div>
            <div className="grid grid-cols-3 gap-1.5" role="radiogroup" aria-label="Agent">
              {(tools.length ? tools.map((info) => info.tool) : (["claude", "codex", "agy"] as CliTool[])).map((candidate) => {
                const info = tools.find((entry) => entry.tool === candidate);
                const selected = candidate === tool;
                const missing = info ? !info.installed : false;
                return (
                  <button
                    key={candidate}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    onClick={() => setTool(candidate)}
                    className={`flex flex-col items-start gap-1 rounded-xl border px-2.5 py-2 text-left transition-all duration-150 ${
                      selected
                        ? "border-white/20 bg-white/[0.07] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]"
                        : "border-white/[0.06] bg-transparent hover:border-white/12 hover:bg-white/[0.03]"
                    } ${missing ? "opacity-55" : ""}`}
                  >
                    <span className="flex items-center gap-1.5 text-[12px] font-medium text-white/85">
                      {toolIcon(candidate, 13)}
                      {TOOL_LABEL[candidate]}
                    </span>
                    <span className="w-full truncate text-[10px] text-white/35">
                      {!info ? "…" : missing ? "Not installed" : info.version ?? "Installed"}
                    </span>
                  </button>
                );
              })}
            </div>

            {chosen && !chosen.installed && (
              <div className="mt-2 flex flex-col gap-1.5">
                <Notice tone="info" icon={<Info size={12} />}>
                  {chosen.label} is not installed, or FlowPlan can't find it on your shell's PATH. Install it, then
                  press Re-detect.{" "}
                  <button
                    type="button"
                    className="border-none bg-transparent p-0 text-white/70 underline underline-offset-2 hover:text-white"
                    onClick={() => void api.openExternalUrl(chosen.docsUrl)}
                  >
                    Setup guide
                  </button>
                </Notice>
                {chosen.tool !== "agy" && (
                  <CommandRow command={chosen.installCommand} onRun={() => onRunCommand(chosen.installCommand)} />
                )}
              </div>
            )}
            {chosen?.installed && chosen.tool === "agy" && !chosen.mcpReady && (
              <div className="mt-2 flex flex-col gap-1.5">
                <Notice tone="warn" icon={<Plugs size={12} />}>
                  Antigravity can't be connected per session, so it can't mark the card done yet. Connect it once:
                </Notice>
                <CommandRow command={chosen.connectCommand} onRun={() => onRunCommand(chosen.connectCommand)} />
              </div>
            )}
            {chosen?.installed && (
              <label className="mt-2 flex cursor-pointer items-center gap-2 text-[11px] text-white/45 select-none">
                <input
                  type="checkbox"
                  checked={remember}
                  onChange={(event) => setRemember(event.target.checked)}
                  className="accent-[var(--color-fp-accent)]"
                />
                Use {chosen.label} by default in {preflight.projectName}
              </label>
            )}
          </div>

          {/* Heads-up */}
          {warnings > 0 && (
            <div className="flex flex-col gap-1.5">
              {preflight.unfinishedDependencies.length > 0 && (
                <Notice tone="warn" icon={<Warning size={12} />}>
                  {preflight.unfinishedDependencies.length === 1 ? "A card it depends on is" : "Cards it depends on are"}{" "}
                  not done:{" "}
                  {preflight.unfinishedDependencies.map((dependency, index) => (
                    <span key={dependency.id}>
                      {index > 0 && ", "}
                      <button
                        type="button"
                        onClick={() => onRunDependency(dependency.id)}
                        className="border-none bg-transparent p-0 font-medium text-[#ffe2a3] underline decoration-white/20 underline-offset-2 hover:decoration-current"
                        title="Run this card first"
                      >
                        {dependency.title}
                      </button>
                    </span>
                  ))}
                  . The agent may find things missing.
                </Notice>
              )}
              {(preflight.dirtyFiles ?? 0) > 0 && (
                <Notice tone="warn" icon={<GitBranch size={12} />}>
                  {preflight.dirtyFiles} uncommitted {preflight.dirtyFiles === 1 ? "file" : "files"} in this folder. The
                  agent's changes will mix with them; commit or stash first to keep them apart.{" "}
                  <button
                    type="button"
                    onClick={onOpenShell}
                    className="border-none bg-transparent p-0 font-medium text-[#ffe2a3] underline decoration-white/20 underline-offset-2 hover:decoration-current"
                  >
                    Open a shell
                  </button>
                </Notice>
              )}
              {!preflight.isGitRepo && (
                <Notice tone="info" icon={<FolderSimpleDashed size={12} />}>
                  Not a git repository: you won't be able to diff or undo the agent's changes with git.
                </Notice>
              )}
              {preflight.othersRunningInFolder.length > 0 && (
                <Notice tone="info" icon={<TerminalWindow size={12} />}>
                  Also running in this folder: {preflight.othersRunningInFolder.join(", ")}. Their edits may overlap.
                </Notice>
              )}
            </div>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-white/[0.06] px-5 py-3.5">
          <span className="text-[10.5px] text-white/30">Opens in the terminal below. You approve its actions there.</span>
          <div className="flex shrink-0 gap-2">
            <Button variant="ghost" size="md" onClick={onCancel}>
              Cancel
            </Button>
            <Button
              variant="accent"
              size="md"
              disabled={!canRun}
              icon={<Play size={11} weight="fill" />}
              onClick={() => onRun(tool, remember)}
              autoFocus
            >
              {warnings > 0 ? "Run anyway" : `Run with ${chosen?.label ?? TOOL_LABEL[tool]}`}
            </Button>
          </div>
        </div>
      </Sheet>
    </div>
  );
}

/* ---------------- Hook ---------------- */

export function useRunFlow(options: RunFlowOptions) {
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [blocker, setBlocker] = useState<Blocker | null>(null);
  const [tools, setTools] = useState<CliInfo[]>([]);
  const [detecting, setDetecting] = useState(false);
  const [busy, setBusy] = useState(false);

  const detect = useCallback(async () => {
    setDetecting(true);
    try {
      setTools(await api.detectCliTools());
    } finally {
      setDetecting(false);
    }
  }, []);

  const requestRun = useCallback(
    async (planId: string, cardId: string, skipServerCheck = false) => {
      const { notify, openTerminal } = optionsRef.current;
      const live = terminals.findByCard(cardId);
      if (live) {
        terminals.setActive(live.info.id);
        openTerminal();
        return;
      }
      if (busy) return;
      setBusy(true);
      try {
        const preflight = await api.preflightRun(planId, cardId);
        if (preflight.runningSessionId) {
          openTerminal();
          return;
        }
        if (!preflight.projectId) {
          setBlocker({ kind: "no-project", planId, cardId });
          return;
        }
        if (!preflight.folderExists) {
          setBlocker({
            kind: "missing-folder",
            projectId: preflight.projectId,
            path: preflight.projectPath ?? "",
            planId,
            cardId,
          });
          return;
        }
        if (!preflight.mcpServerUp && !skipServerCheck) {
          setBlocker({ kind: "no-server", planId, cardId, preflight });
          return;
        }
        setDialog({ planId, cardId, preflight });
        if (!tools.length) void detect();
      } catch (error) {
        notify("Can't run this card", error instanceof Error ? error.message : String(error), true);
      } finally {
        setBusy(false);
      }
    },
    [busy, detect, tools.length],
  );

  const start = useCallback(async (state: DialogState, tool: CliTool, remember: boolean) => {
    const { notify, openTerminal } = optionsRef.current;
    setDialog(null);
    localStorage.setItem(LAST_TOOL_KEY, tool);
    if (remember && state.preflight.projectId) {
      void api.setProjectDefaultCli(state.preflight.projectId, tool).catch(() => {});
    }
    try {
      await terminals.spawn({ tool, planId: state.planId, cardId: state.cardId });
      openTerminal();
      optionsRef.current.refresh();
    } catch (error) {
      notify(`Could not start ${TOOL_LABEL[tool]}`, error instanceof Error ? error.message : String(error), true);
    }
  }, []);

  const runCommand = useCallback(async (command: string, projectId: string | null) => {
    const { notify, openTerminal } = optionsRef.current;
    try {
      await runInShell(command, projectId, openTerminal);
    } catch (error) {
      notify("Could not open a terminal", error instanceof Error ? error.message : String(error), true);
    }
  }, []);

  // Tell the user how a run ended.
  useEffect(() => {
    if (!api.isDesktop()) return;
    let unlisten: (() => void) | null = null;
    let cancelled = false;
    void import("@tauri-apps/api/event").then(({ listen }) =>
      listen<{ sessionId: string; exitCode: number; cardId?: string | null; cardStatus?: RunStatus | null }>(
        "pty-exit",
        (event) => {
          const { cardId, cardStatus, exitCode } = event.payload;
          if (!cardId) return;
          optionsRef.current.refresh();
          const card = optionsRef.current.plans.flatMap((plan) => plan.steps).find((candidate) => candidate.id === cardId);
          const title = card?.title ?? "Card";
          if (cardStatus === "needs_review") {
            optionsRef.current.notify("Needs your review", `${title}: the agent stopped without reporting a result.`, true);
          } else if (cardStatus === "failed") {
            optionsRef.current.notify("Run failed", `${title} (exit code ${exitCode})`, true);
          } else if (cardStatus === "done") {
            optionsRef.current.notify("Card done", title);
          }
        },
      ).then((stop) => {
        if (cancelled) stop();
        else unlisten = stop;
      }),
    );
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  const setStatus = useCallback(async (planId: string, cardId: string, status: "pending" | "done" | "failed" | "skipped") => {
    try {
      await api.setCardStatus(planId, cardId, status);
      optionsRef.current.refresh();
    } catch (error) {
      optionsRef.current.notify("Could not change status", error instanceof Error ? error.message : String(error), true);
    }
  }, []);

  const dialogCard = dialog
    ? options.plans.find((plan) => plan.id === dialog.planId)?.steps.find((card) => card.id === dialog.cardId)
    : null;

  const element = (
    <>
      {dialog && dialogCard && (
        <RunSheet
          state={dialog}
          card={dialogCard}
          tools={tools}
          detecting={detecting}
          onRedetect={() => void detect()}
          onCancel={() => setDialog(null)}
          onRun={(tool, remember) => void start(dialog, tool, remember)}
          onRunDependency={(dependencyId) => {
            setDialog(null);
            void requestRun(dialog.planId, dependencyId);
          }}
          onOpenShell={() => {
            const projectId = dialog.preflight.projectId ?? null;
            setDialog(null);
            void terminals
              .spawn({ tool: "shell", projectId })
              .then(() => optionsRef.current.openTerminal())
              .catch((error) => optionsRef.current.notify("Could not open a terminal", String(error), true));
          }}
          onRunCommand={(command) => void runCommand(command, dialog.preflight.projectId ?? null)}
        />
      )}
      {blocker?.kind === "no-project" && (
        <ConfirmDialog
          title="Which folder should the agent work in?"
          icon={<FolderSimpleDashed size={18} className="text-white/60" />}
          onCancel={() => setBlocker(null)}
          actions={[
            {
              label: "Choose project folder…",
              variant: "accent",
              onClick: () => {
                const target = blocker;
                setBlocker(null);
                void optionsRef.current.chooseProjectForPlan(target.planId).then((chosen) => {
                  if (chosen) void requestRun(target.planId, target.cardId);
                });
              },
            },
          ]}
        >
          This plan isn't linked to a project yet. Pick the folder the agent should run in; the plan moves into that
          project and the run continues.
        </ConfirmDialog>
      )}
      {blocker?.kind === "missing-folder" && (
        <ConfirmDialog
          title="Project folder not found"
          icon={<Warning size={18} className="text-fp-danger" />}
          onCancel={() => setBlocker(null)}
          actions={[
            {
              label: "Relink folder…",
              onClick: () => {
                const target = blocker;
                setBlocker(null);
                void optionsRef.current.relinkProject(target.projectId).then(() => requestRun(target.planId, target.cardId));
              },
            },
          ]}
        >
          <span className="font-mono text-[11.5px] text-white/70">{blocker.path}</span>
          <br />
          was moved or deleted. Point FlowPlan to where it is now.
        </ConfirmDialog>
      )}
      {blocker?.kind === "no-server" && (
        <ConfirmDialog
          title="Agents can't report back"
          icon={<Plugs size={18} className="text-[#f7c95c]" />}
          onCancel={() => setBlocker(null)}
          actions={[
            {
              label: "Run anyway",
              onClick: () => {
                const target = blocker;
                setBlocker(null);
                void requestRun(target.planId, target.cardId, true);
              },
            },
          ]}
        >
          FlowPlan's MCP server isn't running, usually because another app is using port 3100. The agent can still
          work, but it can't update the card; you'll mark it done yourself. Quit the other app and restart FlowPlan to
          fix this.
        </ConfirmDialog>
      )}
    </>
  );

  return { requestRun, setStatus, element, tools, detect, runCommand };
}

/* ---------------- Drawer section ---------------- */

export const STATUS_COPY: Record<RunStatus, { label: string; dot: string }> = {
  pending: { label: "Not started", dot: "bg-white/25" },
  running: { label: "Running", dot: "bg-[#60a5fa] animate-pulse" },
  done: { label: "Done", dot: "bg-fp-success" },
  failed: { label: "Failed", dot: "bg-fp-danger" },
  skipped: { label: "Skipped", dot: "bg-white/40" },
  needs_review: { label: "Needs review", dot: "bg-[#f7c95c]" },
};

export function relativeTime(ms?: number | null) {
  if (!ms) return "";
  const seconds = Math.round((Date.now() - ms) / 1000);
  if (seconds < 60) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return new Date(ms).toLocaleDateString();
}

export function RunSection({
  card,
  planId,
  canRun,
  planRunning = false,
  onRun,
  onSetStatus,
}: {
  card: Card;
  planId: string;
  canRun: boolean;
  /** The whole plan is running: cards start in its order, not by hand. */
  planRunning?: boolean;
  onRun: () => void;
  onSetStatus: (planId: string, cardId: string, status: "pending" | "done" | "failed" | "skipped") => void;
}) {
  const run = card.run ?? { status: "pending" as RunStatus };
  const copy = STATUS_COPY[run.status];
  const running = run.status === "running";
  const settled = run.status !== "pending" && !running;

  return (
    <div className="mx-4 mt-4 rounded-2xl border border-white/[0.06] bg-white/[0.02] p-3">
      <div className="flex items-center gap-2">
        <span className={`h-2 w-2 shrink-0 rounded-full ${copy.dot}`} />
        <span className="text-[12px] font-medium text-white/85">{copy.label}</span>
        {run.tool && run.status !== "pending" && (
          <span className="flex items-center gap-1 text-[11px] text-white/35">
            · {toolIcon(run.tool, 11)} {TOOL_LABEL[run.tool]}
          </span>
        )}
        <span className="ml-auto text-[10.5px] text-white/30">{relativeTime(run.finishedAt ?? run.startedAt)}</span>
      </div>
      {run.summary && (
        <div className="mt-2">
          <ClampedMarkdown text={run.summary} lines={4} fontSize={12.5} />
        </div>
      )}
      {canRun && planRunning && !running && (
        <div className="mt-2.5 text-[12px] leading-snug text-white/45">
          {settled ? "The plan is running." : "The plan is running; this card starts in its turn."} Stop the plan run to run or change it by hand.
        </div>
      )}
      {canRun && (!planRunning || running) && (
        <div className="mt-3 flex flex-wrap gap-1.5">
          <Button
            variant={running ? "secondary" : "accent"}
            size="sm"
            icon={running ? <TerminalWindow size={11} /> : <Play size={10} weight="fill" />}
            onClick={onRun}
          >
            {running ? "Show terminal" : settled ? "Run again" : "Run…"}
          </Button>
          {(run.status === "needs_review" || run.status === "failed") && (
            <Button variant="secondary" size="sm" icon={<Check size={11} />} onClick={() => onSetStatus(planId, card.id, "done")}>
              Mark done
            </Button>
          )}
          {run.status === "needs_review" && (
            <Button variant="secondary" size="sm" onClick={() => onSetStatus(planId, card.id, "failed")}>
              Mark failed
            </Button>
          )}
          {run.status === "pending" && (
            <Button variant="ghost" size="sm" onClick={() => onSetStatus(planId, card.id, "skipped")}>
              Skip
            </Button>
          )}
          {settled && (
            <Button variant="ghost" size="sm" onClick={() => onSetStatus(planId, card.id, "pending")}>
              Reset
            </Button>
          )}
          {run.status === "pending" && (
            <Button variant="ghost" size="sm" onClick={() => onSetStatus(planId, card.id, "done")}>
              Mark done
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

/* ---------------- Run the whole plan ---------------- */

export interface PlanRunState {
  planId: string;
  tool: CliTool;
  /** Cards this run started, in order. */
  started: string[];
}

const SETTLED: RunStatus[] = ["done", "skipped"];

/** Cards whose dependencies are all done or skipped and that have not run yet. */
export function readyCards(cards: Card[]): Card[] {
  const byId = new Map(cards.map((card) => [card.id, card]));
  return cards.filter((card) => {
    const status = card.run?.status ?? "pending";
    if (status !== "pending") return false;
    return card.dependencies.every((id) => {
      const dependency = byId.get(id);
      return !dependency || SETTLED.includes(dependency.run?.status ?? "pending");
    });
  });
}

/**
 * Runs a plan card after card, in dependency order: each ready card gets its
 * own agent session once the one before it is done. It pauses when a card
 * fails or needs review, and stops when nothing is left to run.
 */
export function usePlanRun(options: {
  plans: Plan[];
  notify: (title: string, detail: string, error?: boolean) => void;
  openTerminal: () => void;
  refresh: () => void;
}) {
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const [state, setState] = useState<PlanRunState | null>(null);
  const spawning = useRef<string | null>(null);
  const [tick, setTick] = useState(0);

  const stop = useCallback((reason?: { title: string; detail: string; error?: boolean }) => {
    setState(null);
    spawning.current = null;
    if (reason) optionsRef.current.notify(reason.title, reason.detail, reason.error);
  }, []);

  const start = useCallback((planId: string, tool: CliTool) => {
    localStorage.setItem(LAST_TOOL_KEY, tool);
    setState({ planId, tool, started: [] });
  }, []);

  useEffect(() => {
    if (!state || spawning.current) return;
    const plan = options.plans.find((candidate) => candidate.id === state.planId);
    if (!plan) {
      stop();
      return;
    }
    const cards = plan.steps;
    if (cards.some((card) => card.run?.status === "running")) return;
    const stuck = cards.find((card) => card.run?.status === "failed" || card.run?.status === "needs_review");
    if (stuck) {
      stop({
        title: "Plan run paused",
        detail: `“${stuck.title}” ${stuck.run?.status === "failed" ? "failed" : "needs your review"}. Fix it, then run the plan again.`,
        error: true,
      });
      return;
    }
    const next = readyCards(cards)[0];
    if (!next) {
      const left = cards.filter((card) => !SETTLED.includes(card.run?.status ?? "pending")).length;
      stop(
        left === 0
          ? { title: "Plan finished", detail: `All ${cards.length} cards are done.` }
          : { title: "Plan run stopped", detail: `${left} cards are waiting on dependencies that can't run.`, error: true },
      );
      return;
    }
    spawning.current = next.id;
    terminals
      .spawn({ tool: state.tool, planId: plan.id, cardId: next.id })
      .then(() => {
        setState((current) => (current ? { ...current, started: [...current.started, next.id] } : current));
        optionsRef.current.openTerminal();
        optionsRef.current.refresh();
      })
      .catch((error) => {
        stop({ title: `Could not start “${next.title}”`, detail: error instanceof Error ? error.message : String(error), error: true });
      })
      .finally(() => {
        // Let the card's running status arrive before looking for the next one.
        setTimeout(() => {
          if (spawning.current === next.id) spawning.current = null;
          optionsRef.current.refresh();
          setTick((value) => value + 1);
        }, 1500);
      });
  }, [options.plans, state, stop, tick]);

  const plan = state ? options.plans.find((candidate) => candidate.id === state.planId) : undefined;
  const total = plan?.steps.length ?? 0;
  const settled = plan?.steps.filter((card) => SETTLED.includes(card.run?.status ?? "pending")).length ?? 0;
  return { state, start, stop: () => stop(), progress: { settled, total } };
}
