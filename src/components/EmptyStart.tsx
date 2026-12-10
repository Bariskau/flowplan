import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { terminals } from "../lib/terminals";
import { ArrowUp, CaretDown, Folder, FolderPlus, PlugsConnected, Plus, DownloadSimple } from "@phosphor-icons/react";
import type { CliInfo, CliTool, Project } from "../types";
import * as api from "../lib/api";
import DropdownMenu, { DropdownItem, DropdownLabel, DropdownSeparator } from "./ui/DropdownMenu";
import ProviderLogo from "./ui/ProviderLogo";

const AGENTS: { tool: CliTool; label: string }[] = [
  { tool: "claude", label: "Claude Code" },
  { tool: "codex", label: "Codex" },
  { tool: "agy", label: "Antigravity" },
];

/** Three linked cards: what a plan looks like, drawn small. */
function PlanGlyph() {
  return (
    <svg width="132" height="56" viewBox="0 0 132 56" fill="none" aria-hidden className="mx-auto mb-5 block">
      <path d="M38 17 C52 17 52 28 66 28 M38 39 C52 39 52 28 66 28 M94 28 H100" stroke="rgba(182,156,255,0.4)" strokeWidth="1.25" />
      <rect x="2" y="8" width="36" height="18" rx="5" fill="rgba(255,255,255,0.05)" stroke="rgba(255,255,255,0.12)" />
      <rect x="2" y="8" width="3" height="18" rx="1.5" fill="#7cb4ff" />
      <rect x="10" y="14" width="18" height="2.5" rx="1.25" fill="rgba(255,255,255,0.3)" />
      <rect x="10" y="19" width="12" height="2" rx="1" fill="rgba(255,255,255,0.14)" />
      <rect x="2" y="30" width="36" height="18" rx="5" fill="rgba(255,255,255,0.05)" stroke="rgba(255,255,255,0.12)" />
      <rect x="2" y="30" width="3" height="18" rx="1.5" fill="#c4a8ff" />
      <rect x="10" y="36" width="14" height="2.5" rx="1.25" fill="rgba(255,255,255,0.3)" />
      <rect x="10" y="41" width="20" height="2" rx="1" fill="rgba(255,255,255,0.14)" />
      <rect x="66" y="19" width="28" height="18" rx="5" fill="rgba(139,108,255,0.16)" stroke="rgba(182,156,255,0.45)" />
      <rect x="73" y="25" width="14" height="2.5" rx="1.25" fill="rgba(220,208,255,0.7)" />
      <rect x="73" y="30" width="9" height="2" rx="1" fill="rgba(220,208,255,0.3)" />
      <rect x="100" y="19" width="30" height="18" rx="5" fill="none" stroke="rgba(255,255,255,0.14)" strokeDasharray="3 3" />
    </svg>
  );
}

/**
 * What the canvas shows with nothing to show: a composer. With no plan open,
 * the person picks a project and an agent plans the work there; in an empty
 * plan, the message goes to that plan's chat, which adds the cards.
 */
export default function EmptyStart({
  connected,
  desktop,
  projects,
  defaultAgent,
  onStart,
  onChooseFolder,
  onNewPlan,
  onConnectAgent,
  onInstallAgent,
  plan,
  onAddCard,
  onShowChat,
}: {
  connected: boolean;
  desktop: boolean;
  projects: Project[];
  defaultAgent: CliTool;
  /** Starts the planning chat; `projectId` null asks for a folder first. */
  onStart: (projectId: string | null, tool: CliTool, message: string) => void;
  /** Asks for a folder and adds it as a project; resolves to its id. */
  onChooseFolder: () => Promise<string | null>;
  onNewPlan: (projectId: string | null) => void;
  /** Shows how to connect an agent the person already runs elsewhere. */
  onConnectAgent: () => void;
  /** Opens the agent settings, which show how to install one. */
  onInstallAgent: () => void;
  /** Set when an open plan has no cards: the composer fills that plan. */
  plan?: { id: string; title: string; projectName: string | null };
  onAddCard?: () => void;
  /** Brings the agent panel up on this session. */
  onShowChat: (sessionId: string) => void;
}) {
  const recent = [...projects].sort((a, b) => b.lastOpenedAt - a.lastOpenedAt);
  const [projectId, setProjectId] = useState<string | null>(null);
  const project = recent.find((candidate) => candidate.id === projectId) ?? recent[0] ?? null;
  const projectLabel = plan ? plan.projectName : project?.name;
  // The chat already working on this: the project's planning chat, or the plan's chat.
  useSyncExternalStore(terminals.subscribe, terminals.getVersion);
  const working = plan ? terminals.chatTarget(plan.id) : project ? terminals.projectChat(project.id) : null;
  const workingLabel = working ? (AGENTS.find((candidate) => candidate.tool === working.info.tool)?.label ?? "The agent") : null;
  // Mid-turn: the agent is busy, so the composer steps aside. Between turns
  // the composer is back, and what is sent goes to the same chat.
  const busy = !!working?.busy;
  const [tool, setTool] = useState<CliTool>(defaultAgent);
  const [installed, setInstalled] = useState<CliInfo[] | null>(null);
  const [text, setText] = useState("");
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!desktop) return;
    let alive = true;
    api
      .detectCliTools()
      .then((tools) => alive && setInstalled(tools))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [desktop]);

  useEffect(() => setTool(defaultAgent), [defaultAgent]);
  useEffect(() => {
    if (connected && desktop) inputRef.current?.focus({ preventScroll: true });
  }, [connected, desktop]);

  // Until detection answers, every agent counts as installed.
  const isInstalled = (candidate: CliTool) => installed?.find((info) => info.tool === candidate)?.installed ?? true;
  const available = AGENTS.filter((candidate) => isInstalled(candidate.tool));
  const agent = available.find((candidate) => candidate.tool === tool) ?? available[0] ?? null;
  const ready = text.trim().length > 0 && agent !== null;

  const send = () => {
    if (!ready) return;
    if (!agent) return;
    onStart(project?.id ?? null, agent.tool, text.trim());
    setText("");
  };

  const chooseFolder = async () => {
    const id = await onChooseFolder();
    if (id) setProjectId(id);
  };

  if (!connected) {
    return <div className="flex h-full items-center justify-center text-[13px] text-white/40">Waiting for the MCP server…</div>;
  }

  // No agent on this computer: plan by hand, connect one elsewhere, or install one.
  if (desktop && installed !== null && available.length === 0) {
    return (
      <div className="flex h-full items-center justify-center px-8 pb-[8vh]">
        <div className="pointer-events-auto w-full max-w-[440px] text-center">
          <PlanGlyph />
          <h2 className="m-0 text-[22px] font-semibold tracking-[-0.025em] text-white/92">
            {plan ? "Add the first card" : "Lay out a plan"}
          </h2>
          <p className="mx-auto mb-6 mt-1.5 max-w-[380px] text-[13px] leading-relaxed text-white/45">
            No coding agent is installed on this computer, so you plan by hand. Connect an agent you use elsewhere, or install
            one, to have it write the cards and run them.
          </p>
          <button
            type="button"
            onClick={() => (plan ? onAddCard?.() : onNewPlan(project?.id ?? null))}
            className="fp-empty-primary"
          >
            <Plus size={13} weight="bold" />
            {plan ? "Add a card" : "New plan"}
          </button>
          <div className="mt-4 flex items-center justify-center gap-5">
            <button type="button" onClick={onConnectAgent} className="fp-empty-link">
              <PlugsConnected size={13} /> Connect an agent with MCP
            </button>
            <button type="button" onClick={onInstallAgent} className="fp-empty-link">
              <DownloadSimple size={13} /> Install an agent
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!desktop) {
    return (
      <div className="pointer-events-auto flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
        <PlanGlyph />
        <h2 className="m-0 text-[19px] font-semibold tracking-[-0.02em] text-white/92">{plan ? "This plan has no cards yet" : "No plan open"}</h2>
        <p className="m-0 max-w-[360px] text-[13px] leading-relaxed text-white/45">
          {plan
            ? "Ask your coding agent to add cards to it, or add the first one yourself."
            : "Ask your coding agent to plan a change in FlowPlan, or pick a plan from the sidebar."}
        </p>
        <button type="button" onClick={() => (plan ? onAddCard?.() : onNewPlan(null))} className="fp-empty-link">
          <Plus size={11} weight="bold" /> {plan ? "Add a card" : "Make a plan by hand"}
        </button>
      </div>
    );
  }

  return (
    <div className="flex h-full items-center justify-center px-8 pb-[8vh]">
      <div className="pointer-events-auto w-full max-w-[600px]">
        <PlanGlyph />
        <h2 className="m-0 text-center text-[22px] font-semibold tracking-[-0.025em] text-white/92">
          {plan ? "What goes in this plan?" : "What should we plan?"}
        </h2>
        <p className="m-0 mb-6 mt-1.5 text-center text-[13px] text-white/42">
          {plan
            ? "Describe the work. The plan's chat reads the code and adds the cards here."
            : "An agent reads the code and lays the work out as cards. Nothing runs until you say so."}
        </p>

        {working && workingLabel && busy ? (
          <div className="fp-composer flex-row items-center gap-3.5 px-4 py-3.5" style={{ cursor: "default" }}>
            <span className="relative grid h-9 w-9 shrink-0 place-items-center rounded-[10px] bg-white/[0.06]">
              <ProviderLogo tool={working.info.tool as CliTool} size={17} />
              <span className="fp-busy-dot absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full bg-[#5ee38f] shadow-[0_0_0_2px_#26272d,0_0_8px_rgba(94,227,143,0.7)]" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="line-clamp-2 block text-[13.5px] font-semibold leading-snug text-white/90">
                {plan ? `${workingLabel} is working on this plan` : `${workingLabel} is planning in ${projectLabel}`}
              </span>
              <span className="block text-[12px] leading-snug text-white/45">
                {plan ? "Cards appear here as it adds them." : "The plan opens here as soon as it is created."} Reply to it in the chat.
              </span>
            </span>
            <button type="button" onClick={() => onShowChat(working.info.id)} className="fp-empty-secondary shrink-0">
              Show chat
            </button>
          </div>
        ) : (
        <>
        {working && workingLabel && (
          <div className="mb-2 flex items-center justify-center gap-2 text-[12px] text-white/45">
            <span className="h-1.5 w-1.5 rounded-full bg-white/35" />
            {workingLabel} is waiting for your reply.
            <button type="button" onClick={() => onShowChat(working.info.id)} className="fp-empty-link">
              Show chat
            </button>
          </div>
        )}
        <form
          className="fp-composer"
          onSubmit={(event) => {
            event.preventDefault();
            send();
          }}
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) {
              event.preventDefault();
              inputRef.current?.focus();
            }
          }}
        >
          <textarea
            ref={inputRef}
            value={text}
            rows={3}
            aria-label="Describe the change"
            placeholder={projectLabel ? `Describe a change in ${projectLabel}…` : "Describe a change…"}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                send();
              }
            }}
            className="fp-composer-input"
          />
          <div className="flex items-center gap-1 px-2 pb-2">
            {plan ? (
              plan.projectName && (
                <span className="fp-composer-chip pointer-events-none" title="The plan's project">
                  <Folder size={13} weight="fill" className="text-white/45" />
                  <span className="max-w-[180px] truncate">{plan.projectName}</span>
                </span>
              )
            ) : (
            <DropdownMenu
              className="w-[280px]"
              trigger={
                <button type="button" className="fp-composer-chip" aria-label="Project">
                  <Folder size={13} weight="fill" className="text-white/45" />
                  <span className="max-w-[180px] truncate">{project?.name ?? "Choose a folder"}</span>
                  <CaretDown size={9} weight="bold" className="text-white/35" />
                </button>
              }
            >
              {recent.length > 0 && <DropdownLabel>Project</DropdownLabel>}
              {recent.map((candidate) => (
                <DropdownItem
                  key={candidate.id}
                  label={candidate.name}
                  description={candidate.path}
                  checked={candidate.id === project?.id}
                  onClick={() => setProjectId(candidate.id)}
                />
              ))}
              {recent.length > 0 && <DropdownSeparator />}
              <DropdownItem icon={<FolderPlus size={14} />} label="Open folder…" onClick={() => void chooseFolder()} />
            </DropdownMenu>
            )}

            <DropdownMenu
              className="w-[220px]"
              trigger={
                <button type="button" className="fp-composer-chip" aria-label="Agent">
                  {agent && <ProviderLogo tool={agent.tool} size={13} />}
                  <span className={agent ? "" : "text-[#ffb86b]"}>{agent?.label ?? "No agent installed"}</span>
                  <CaretDown size={9} weight="bold" className="text-white/35" />
                </button>
              }
            >
              <DropdownLabel>Agent</DropdownLabel>
              {AGENTS.map((candidate) => (
                <DropdownItem
                  key={candidate.tool}
                  icon={<ProviderLogo tool={candidate.tool} size={14} />}
                  label={candidate.label}
                  description={isInstalled(candidate.tool) ? undefined : "Not installed"}
                  disabled={!isInstalled(candidate.tool)}
                  checked={candidate.tool === agent?.tool}
                  onClick={() => setTool(candidate.tool)}
                />
              ))}
              <DropdownSeparator />
              <DropdownItem icon={<PlugsConnected size={14} />} label="Use my own agent…" description="Connect it to FlowPlan's MCP" onClick={onConnectAgent} />
            </DropdownMenu>

            <button
              type="submit"
              disabled={!ready}
              aria-label={agent ? `Plan with ${agent.label}` : "Plan"}
              title={agent ? `Plan with ${agent.label} (↩)` : "Install an agent, or connect yours with MCP"}
              className="fp-composer-send ml-auto"
            >
              <ArrowUp size={15} weight="bold" />
            </button>
          </div>
        </form>
        </>
        )}

        <div className="mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 px-1.5">
          <span className="whitespace-nowrap text-[12px] text-white/38">
            {agent ? (plan ? "Using an agent elsewhere? " : "Already working in an agent? ") : "No agent is installed here. "}
            <button type="button" onClick={onConnectAgent} className="fp-empty-link !text-[#b9a4ff] hover:!text-[#d4c6ff]">
              Connect it with MCP
            </button>
          </span>
          <button type="button" onClick={() => (plan ? onAddCard?.() : onNewPlan(project?.id ?? null))} className="fp-empty-link shrink-0">
            <Plus size={11} weight="bold" /> {plan ? "Add a card by hand" : "Plan by hand"}
          </button>
        </div>
      </div>
    </div>
  );
}
