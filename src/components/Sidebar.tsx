import React, { useState, useMemo } from "react";
import type { CollabSession, CollabTransportState, Plan, Project, ProjectHealth } from "../types";
import IconButton from "./ui/IconButton";
import Button from "./ui/Button";
import DropdownMenu, { DropdownItem } from "./ui/DropdownMenu";
import {
  Check,
  Plus,
  PushPin,
  PushPinSimple,
  Power,
  Trash,
  Copy,
  DotsThreeVertical,
  DownloadSimple,
  MagnifyingGlass,
  CalendarBlank,
  PlugsConnected,
  GearSix,
  WifiHigh,
  Pulse,
  WarningCircle,
  ArrowsClockwise,
  CaretRight,
  Folder,
  FolderOpen,
  FolderDashed,
  ArrowSquareOut,
  LinkSimple,
  PencilSimple,
  SidebarSimple,
  ChatCircleText,
  CaretDown,
} from "@phosphor-icons/react";
import { IS_DESKTOP, OVERLAY_TITLEBAR } from "../lib/platform";
import { invoke } from "@tauri-apps/api/core";
import FlowPlanLogo from "./ui/FlowPlanLogo";

interface SidebarProps {
  plans: Plan[];
  projects: Project[];
  projectHealth: Record<string, ProjectHealth>;
  activeId: string | null;
  onSelect: (planId: string) => void;
  onOpenProject: () => void;
  onRenameProject: (projectId: string, name: string) => void;
  onRelinkProject: (projectId: string) => void;
  onRemoveProject: (projectId: string) => void;
  onRevealProject: (projectId: string) => void;
  onDelete: (planId: string) => void;
  onTogglePin: (planId: string) => void;
  onImport: () => void;
  /** `projectId` undefined = the active plan's project. */
  onNewPlan: (projectId?: string | null) => void;
  /** Starts an agent chat that plans the work; desktop only. */
  onPlanWithAgent?: () => void;
  onOpenSettings: () => void;
  connected: boolean;
  onConnectPlan: () => void;
  onDisconnectPlan?: () => void;
  collabSession: CollabSession | null;
  collabTransportState?: CollabTransportState | null;
  collabSessionCount?: number;
  collabStatusByPlan?: Record<string, CollabSession["status"]>;
  onToggleSidebar?: () => void;
}

/* ---- Logo ---- */
const Logo = ({ size = 20 }: { size?: number }) => <FlowPlanLogo size={size} />;

/* ---- Date formatting ---- */
function formatDate(ts: number): string {
  const d = new Date(ts);
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

const COLLAPSED_PROJECTS_KEY = "flowplan.sidebar.collapsedProjects";

function loadCollapsedProjects(): Set<string> {
  try {
    const raw = localStorage.getItem(COLLAPSED_PROJECTS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(parsed) ? parsed.filter((id) => typeof id === "string") : []);
  } catch {
    return new Set();
  }
}

type PlanGroup =
  | { kind: "pinned"; key: string; label: string; plans: Plan[] }
  | { kind: "project"; key: string; project: Project; plans: Plan[] }
  | { kind: "unassigned"; key: string; label: string; plans: Plan[] }
  | { kind: "results"; key: string; label: string; plans: Plan[] };

const byNewest = (a: Plan, b: Plan) => (b.createdAt || 0) - (a.createdAt || 0);

/* ---- Project section header ---- */
function ProjectHeader({
  project,
  planCount,
  collapsed,
  missing,
  onToggle,
  onNewPlan,
  onRename,
  onRelink,
  onRemove,
  onReveal,
}: {
  project: Project;
  planCount: number;
  collapsed: boolean;
  missing: boolean;
  onToggle: () => void;
  onNewPlan: () => void;
  onRename: (name: string) => void;
  onRelink: () => void;
  onRemove: () => void;
  onReveal: () => void;
}) {
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState(project.name);

  const commitRename = () => {
    setRenaming(false);
    const next = draft.trim();
    if (next && next !== project.name) onRename(next);
  };

  return (
    <div className="group/project flex items-center gap-1 pl-2 pr-1 pt-3 pb-1">
      <button
        type="button"
        onClick={onToggle}
        title={missing ? `Folder not found: ${project.path}` : project.path}
        aria-expanded={!collapsed}
        className="flex min-w-0 flex-1 items-center gap-1.5 rounded-xl border-none bg-transparent px-1.5 py-1 text-left cursor-pointer transition-colors hover:bg-[rgba(218,220,224,0.05)]"
      >
        <CaretRight
          size={10}
          weight="bold"
          className={`shrink-0 text-white/30 transition-transform duration-150 ${collapsed ? "" : "rotate-90"}`}
        />
        <span className="relative inline-flex shrink-0">
          {collapsed ? <Folder size={14} className="text-white/45" /> : <FolderOpen size={14} className="text-white/45" />}
          {missing && (
            <span className="absolute -right-0.5 -top-0.5 h-[6px] w-[6px] rounded-full bg-[#f5b544]" title="Folder not found" />
          )}
        </span>
        {renaming ? (
          <input
            autoFocus
            value={draft}
            onClick={(e) => e.stopPropagation()}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commitRename}
            onKeyDown={(e) => {
              if (e.key === "Enter") commitRename();
              if (e.key === "Escape") {
                setDraft(project.name);
                setRenaming(false);
              }
            }}
            className="min-w-0 flex-1 rounded-md border border-white/10 bg-white/5 px-1.5 py-0.5 text-[12px] text-white outline-none"
          />
        ) : (
          <span
            className={`min-w-0 overflow-hidden text-ellipsis whitespace-nowrap text-[12px] font-medium ${
              missing ? "text-[#bdc1c6]/50" : "text-[#bdc1c6]"
            }`}
          >
            {project.name}
          </span>
        )}
        {!renaming && <span className="shrink-0 text-[10px] text-white/22">{planCount}</span>}
      </button>

      <div className="flex shrink-0 items-center opacity-0 transition-opacity duration-150 group-hover/project:opacity-100 focus-within:opacity-100">
        <IconButton
          variant="ghost"
          size="sm"
          icon={<Plus size={12} />}
          label={`New plan in ${project.name}`}
          onClick={onNewPlan}
        />
        <DropdownMenu
          align="right"
          trigger={<IconButton variant="ghost" size="sm" icon={<DotsThreeVertical size={13} />} label="Project options" />}
        >
          {missing ? (
            <DropdownItem
              onClick={onRelink}
              icon={<LinkSimple size={14} />}
              label="Relink folder…"
              description={`Not found: ${project.path}`}
            />
          ) : (
            <DropdownItem
              onClick={onReveal}
              icon={<ArrowSquareOut size={14} />}
              label="Reveal in Finder"
              description={project.path}
            />
          )}
          <DropdownItem
            onClick={() => {
              setDraft(project.name);
              setRenaming(true);
            }}
            icon={<PencilSimple size={14} />}
            label="Rename"
          />
          {!missing && <DropdownItem onClick={onRelink} icon={<LinkSimple size={14} />} label="Change folder…" />}
          <DropdownItem
            onClick={onRemove}
            icon={<Trash size={14} />}
            label="Remove from FlowPlan"
            description="Plans stay, files are not touched"
            danger
          />
        </DropdownMenu>
      </div>
    </div>
  );
}

/* ---- How far a plan has run: a ring of its finished cards ---- */
function PlanProgress({ plan }: { plan: Plan }) {
  const total = plan.steps.length;
  const finished = plan.steps.filter((card) => card.run?.status === "done" || card.run?.status === "skipped").length;
  const failed = plan.steps.some((card) => card.run?.status === "failed" || card.run?.status === "needs_review");
  const running = plan.steps.some((card) => card.run?.status === "running");
  const r = 12;
  const length = 2 * Math.PI * r;
  const share = total ? finished / total : 0;
  const color = failed ? "#f7c95c" : finished === total && total > 0 ? "#0bd972" : running ? "#60a5fa" : "#bdc1c6";
  const label = total === 0 ? "No cards yet" : `${finished} of ${total} cards done`;
  return (
    <span className="relative grid h-9 w-9 shrink-0 place-items-center" title={label} aria-label={label}>
      <svg width="30" height="30" viewBox="0 0 30 30" className="-rotate-90" aria-hidden>
        <circle cx="15" cy="15" r={r} fill="none" stroke="rgba(218,220,224,0.12)" strokeWidth="2.5" strokeDasharray={total ? undefined : "2.5 3"} />
        {share > 0 && (
          <circle
            cx="15"
            cy="15"
            r={r}
            fill="none"
            stroke={color}
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeDasharray={`${share * length} ${length}`}
          />
        )}
      </svg>
      <span className="absolute text-[9.5px] font-semibold tabular-nums text-[#bdc1c6]">
        {total ? (finished === total ? "✓" : `${finished}/${total}`) : ""}
      </span>
    </span>
  );
}

/* ---- Sidebar Component ---- */
function Sidebar({
  plans,
  projects,
  projectHealth,
  activeId,
  onSelect,
  onOpenProject,
  onRenameProject,
  onRelinkProject,
  onRemoveProject,
  onRevealProject,
  onDelete,
  onTogglePin,
  onImport,
  onNewPlan,
  onPlanWithAgent,
  onOpenSettings,
  connected,
  onConnectPlan,
  onDisconnectPlan,
  collabSession,
  collabTransportState,
  collabSessionCount = 0,
  collabStatusByPlan = {},
  onToggleSidebar,
}: SidebarProps) {
  const [search, setSearch] = useState("");
  const [collapsedProjects, setCollapsedProjects] = useState<Set<string>>(loadCollapsedProjects);

  const toggleProject = (projectId: string) => {
    setCollapsedProjects((prev) => {
      const next = new Set(prev);
      if (next.has(projectId)) next.delete(projectId);
      else next.add(projectId);
      try {
        localStorage.setItem(COLLAPSED_PROJECTS_KEY, JSON.stringify([...next]));
      } catch {}
      return next;
    });
  };
  const [copiedInvite, setCopiedInvite] = useState(false);

  const copyInvite = async () => {
    if (!collabSession?.roomId || !collabSession.joinSecret) return;
    try {
      await navigator.clipboard.writeText(`Room ID: ${collabSession.roomId}\nSecret: ${collabSession.joinSecret}`);
      setCopiedInvite(true);
      setTimeout(() => setCopiedInvite(false), 1400);
    } catch {}
  };

  /* Group plans: pinned, then one section per project, then unassigned. */
  const grouped = useMemo<PlanGroup[]>(() => {
    const q = search.toLowerCase().trim();
    const projectById = new Map(projects.map((project) => [project.id, project]));
    if (q) {
      const results = plans
        .filter((p) => {
          const projectName = p.projectId ? projectById.get(p.projectId)?.name ?? "" : "";
          return p.title.toLowerCase().includes(q) || projectName.toLowerCase().includes(q);
        })
        .sort(byNewest);
      return [{ kind: "results", key: "results", label: results.length ? "Results" : "No matching plans", plans: results }];
    }

    const groups: PlanGroup[] = [];
    const pinned = plans.filter((p) => p.pinned).sort(byNewest);
    if (pinned.length) groups.push({ kind: "pinned", key: "pinned", label: "Pinned", plans: pinned });

    const rest = plans.filter((p) => !p.pinned);
    const byProject = new Map<string, Plan[]>();
    const unassigned: Plan[] = [];
    for (const p of rest) {
      if (p.projectId && projectById.has(p.projectId)) {
        const list = byProject.get(p.projectId) ?? [];
        list.push(p);
        byProject.set(p.projectId, list);
      } else {
        unassigned.push(p);
      }
    }
    // Most recently used project first: opened, or got a new plan.
    const activity = (project: Project) =>
      Math.max(project.lastOpenedAt || 0, ...plans.filter((p) => p.projectId === project.id).map((p) => p.createdAt || 0), project.createdAt || 0);
    for (const project of [...projects].sort((a, b) => activity(b) - activity(a))) {
      groups.push({
        kind: "project",
        key: project.id,
        project,
        plans: (byProject.get(project.id) ?? []).sort(byNewest),
      });
    }
    if (unassigned.length) {
      groups.push({ kind: "unassigned", key: "unassigned", label: "No project", plans: unassigned.sort(byNewest) });
    }
    return groups;
  }, [plans, projects, search]);

  const signalMeta = useMemo(() => {
    switch (collabTransportState?.signal) {
      case "connected":
        return {
          icon: <WifiHigh size={11} weight="fill" />,
          className: "text-fp-info bg-fp-info/[0.10] border-fp-info/12",
          label: "Signal connected",
        };
      case "reconnecting":
        return {
          icon: <ArrowsClockwise size={11} weight="bold" className="animate-spin" />,
          className: "text-fp-warning bg-fp-warning/[0.10] border-fp-warning/12",
          label: "Signal reconnecting",
        };
      case "disconnected":
        return {
          icon: <WarningCircle size={11} weight="fill" />,
          className: "text-fp-danger bg-fp-danger/[0.10] border-fp-danger/12",
          label: "Signal disconnected",
        };
      default:
        return {
          icon: <ArrowsClockwise size={11} weight="bold" className="animate-spin" />,
          className: "text-white/56 bg-white/[0.05] border-white/[0.08]",
          label: "Signal connecting",
        };
    }
  }, [collabTransportState?.signal]);

  const p2pMeta = useMemo(() => {
    switch (collabTransportState?.peer) {
      case "connected":
        return {
          icon: <Pulse size={11} weight="fill" />,
          className: "text-fp-accent bg-fp-accent/[0.10] border-fp-accent/12",
          label: "P2P connected",
        };
      case "connecting":
        return {
          icon: <ArrowsClockwise size={11} weight="bold" className="animate-spin" />,
          className: "text-fp-warning bg-fp-warning/[0.10] border-fp-warning/12",
          label: "P2P connecting",
        };
      case "failed":
        return {
          icon: <WarningCircle size={11} weight="fill" />,
          className: "text-fp-danger bg-fp-danger/[0.10] border-fp-danger/12",
          label: "P2P failed",
        };
      default:
        return {
          icon: <Pulse size={11} weight="duotone" />,
          className: "text-white/56 bg-white/[0.05] border-white/[0.08]",
          label: "P2P idle",
        };
    }
  }, [collabTransportState?.peer]);

  /* Render a single plan row */
  const PlanItem = ({ p }: { p: Plan }) => {
    const act = p.id === activeId;
    const collabStatus = collabStatusByPlan[p.id] ?? null;
    const hasLiveRoom = Boolean(collabStatus);

    return (
      <div
        onClick={() => onSelect(p.id)}
        className={`plan-row group flex items-center gap-3 rounded-2xl p-1.5 pr-1 cursor-pointer transition-colors duration-150 ease-[cubic-bezier(0.2,0,0,1)] ${
          act ? "bg-[rgba(218,220,224,0.1)]" : "hover:bg-[rgba(218,220,224,0.05)] active:bg-[rgba(218,220,224,0.15)]"
        }`}
      >
        <PlanProgress plan={p} />
        {/* Info */}
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            {hasLiveRoom && (
              <span
                className="mt-px h-2 w-2 shrink-0 rounded-full bg-[#62f58c] shadow-[0_0_0_2px_rgba(98,245,140,0.12),0_0_12px_rgba(98,245,140,0.65)]"
                title={collabStatus === "hosting" ? "Hosting room" : "Joined room"}
              />
            )}
            <div className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap text-[13.5px] font-medium leading-snug text-[#f1f3f4]">
              {p.title}
            </div>
          </div>
          <div className="mt-0.5 flex items-center gap-1 text-[11px] font-medium text-[#bdc1c6]/80">
            <span>
              {p.steps.length} card{p.steps.length === 1 ? "" : "s"}
            </span>
            <span className="text-[#bdc1c6]/40">·</span>
            <CalendarBlank size={11} className="shrink-0" />
            <span>{formatDate(p.createdAt)}</span>
          </div>
        </div>

        {/* Three dots menu */}
        <DropdownMenu
          align="right"
          trigger={
            <IconButton
              variant="ghost"
              size="sm"
              icon={<DotsThreeVertical size={14} />}
              label="Plan options"
              className="opacity-0 group-hover:opacity-100 transition-opacity duration-150"
            />
          }
        >
          <DropdownItem
            onClick={() => onTogglePin(p.id)}
            icon={p.pinned ? <PushPinSimple size={14} weight="fill" /> : <PushPin size={14} />}
            label={p.pinned ? "Unpin" : "Pin to top"}
          />
          <DropdownItem onClick={() => onDelete(p.id)} icon={<Trash size={14} />} label="Delete plan" danger />
        </DropdownMenu>
      </div>
    );
  };

  return (
    <div className="w-full h-full flex flex-col font-sans overflow-hidden">
      {/* ---- Header: shares its row with the window controls, centred on them ---- */}
      <div
        data-tauri-drag-region="deep"
        className="flex h-[52px] shrink-0 items-center gap-1 pr-2"
        style={{ paddingLeft: OVERLAY_TITLEBAR ? 84 : 12 }}
      >
        {OVERLAY_TITLEBAR ? (
          <span className="ml-1.5 inline-flex" title="FlowPlan" data-tauri-drag-region>
            <Logo size={20} />
          </span>
        ) : IS_DESKTOP ? (
          // No native menu bar here: the app menu sits on the logo, like IntelliJ's.
          <DropdownMenu
            trigger={
              <button
                type="button"
                className="mr-1 inline-flex h-8 items-center gap-2 rounded-[9px] border-none bg-transparent pl-1.5 pr-2 transition-colors hover:bg-white/[0.07]"
                title="FlowPlan menu"
              >
                <Logo size={18} />
                <span className="text-[13px] font-semibold tracking-[-0.01em] text-white">FlowPlan</span>
                <CaretDown size={10} weight="bold" className="text-white/45" />
              </button>
            }
          >
            <DropdownItem label="About FlowPlan" onClick={() => void invoke("app_menu_action", { id: "about" })} />
            <DropdownItem label="Check for Updates…" onClick={() => void invoke("app_menu_action", { id: "check_for_updates" })} />
            <DropdownItem label="Quit" onClick={() => void invoke("app_menu_action", { id: "quit" })} />
          </DropdownMenu>
        ) : (
          <div className="mr-1 flex items-center gap-2">
            <Logo size={18} />
            <span className="text-[13px] font-semibold tracking-[-0.01em] text-white">FlowPlan</span>
          </div>
        )}
        <span className="mr-auto" />
        <DropdownMenu
          align="right"
          trigger={
            <button type="button" className="fp-icon-btn" aria-label="Add plan" title="Add plan">
              <Plus size={16} />
            </button>
          }
        >
          {onPlanWithAgent && (
            <DropdownItem onClick={onPlanWithAgent} icon={<ChatCircleText size={14} />} label="Plan with an agent" description="An agent writes the cards" />
          )}
          <DropdownItem onClick={() => onNewPlan()} icon={<Plus size={14} />} label="New plan by hand" />
          <DropdownItem onClick={onOpenProject} icon={<FolderOpen size={14} />} label="Open Project…" />
          <DropdownItem onClick={() => onImport()} icon={<DownloadSimple size={14} />} label="Import JSON" />
        </DropdownMenu>
        {onToggleSidebar && (
          <button type="button" className="fp-icon-btn" onClick={onToggleSidebar} aria-label="Hide sidebar" title="Hide sidebar (⌘B)">
            <SidebarSimple size={17} />
          </button>
        )}
      </div>

      {/* ---- Search bar ---- */}
      <label className="mx-3 mb-2 mt-1 flex h-10 cursor-text items-center gap-2.5 rounded-2xl bg-[rgba(39,41,42,0.575)] px-3 text-[#bdc1c6] shadow-[inset_0_0_0_1px_transparent] transition-[background,box-shadow] duration-150 hover:bg-[rgba(66,69,71,0.5)] focus-within:shadow-[inset_0_0_0_2px_#f1f3f4]">
        <MagnifyingGlass size={16} className="shrink-0" />
        <input
          type="text"
          placeholder="Search plans"
          aria-label="Search plans"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="min-w-0 flex-1 border-none bg-transparent font-sans text-[13.5px] text-[#f1f3f4] outline-none placeholder:text-[#bdc1c6]"
        />
      </label>

      {/* ---- Plan list ---- */}
      <div className="flex-1 min-h-0 overflow-y-auto px-2" style={{ scrollbarWidth: "none" }}>
        {/* With nothing at all, the canvas explains how to start; the list only says it is empty. */}
        {plans.length === 0 && projects.length === 0 && (
          <div className="px-3 py-8 text-center text-[12px] leading-relaxed text-white/35">
            {connected ? "No projects yet" : "Connecting to the MCP server…"}
            {connected && (
              <div className="mt-3">
                <Button variant="ghost" size="sm" icon={<FolderOpen size={13} />} onClick={onOpenProject} className="w-full">
                  Open project folder
                </Button>
              </div>
            )}
          </div>
        )}

        {grouped.map((group) => {
          if (group.kind === "project") {
            const collapsed = collapsedProjects.has(group.project.id);
            return (
              <div key={group.key}>
                <ProjectHeader
                  project={group.project}
                  planCount={group.plans.length}
                  collapsed={collapsed}
                  missing={projectHealth[group.project.id]?.exists === false}
                  onToggle={() => toggleProject(group.project.id)}
                  onNewPlan={() => onNewPlan(group.project.id)}
                  onRename={(name) => onRenameProject(group.project.id, name)}
                  onRelink={() => onRelinkProject(group.project.id)}
                  onRemove={() => onRemoveProject(group.project.id)}
                  onReveal={() => onRevealProject(group.project.id)}
                />
                {!collapsed && (
                  <div className="flex flex-col gap-0.5">
                    {group.plans.length === 0 ? (
                      <button
                        type="button"
                        onClick={() => onNewPlan(group.project.id)}
                        className="mx-2 rounded-lg border border-dashed border-white/[0.08] bg-transparent px-3 py-2 text-left text-[11px] text-white/30 cursor-pointer hover:text-white/55 hover:border-white/15"
                      >
                        No plans yet · New plan
                      </button>
                    ) : (
                      group.plans.map((p) => <PlanItem key={p.id} p={p} />)
                    )}
                  </div>
                )}
              </div>
            );
          }
          return (
            <div key={group.key}>
              <div className="flex items-center gap-1.5 px-3 pt-4 pb-1 text-[11px] font-medium text-white/25 tracking-wide">
                {group.kind === "unassigned" && <FolderDashed size={12} className="shrink-0" />}
                {group.label}
              </div>
              <div className="flex flex-col gap-1">
                {group.plans.map((p) => (
                  <PlanItem key={p.id} p={p} />
                ))}
              </div>
            </div>
          );
        })}
      </div>

      {/* ---- Footer: collaboration, the MCP server and settings, in one strip ---- */}
      <div className="shrink-0 border-t border-[rgba(218,220,224,0.1)] px-2.5 pb-2.5 pt-2">
        {collabSession && (
          <div
            className="mb-1.5 flex items-center gap-2 rounded-[10px] bg-white/[0.04] py-1.5 pl-2.5 pr-1 shadow-[inset_0_0_0_1px_rgba(255,255,255,0.05)]"
            title={collabTransportState ? `${signalMeta.label} · ${p2pMeta.label}` : undefined}
          >
            <span className={`h-[7px] w-[7px] shrink-0 rounded-full ${collabSession.status === "hosting" ? "bg-[#ff4d94]" : "bg-[#0a84ff]"}`} />
            <div className="min-w-0 flex-1 leading-tight">
              <div className="text-[12px] font-medium text-white/85">
                {collabSession.status === "hosting" ? "Hosting" : "Joined"}
                {collabSessionCount > 1 && <span className="font-normal text-white/40"> · {collabSessionCount} rooms</span>}
              </div>
              <div className="truncate font-mono text-[10.5px] text-white/38">{collabSession.roomId}</div>
            </div>
            {collabSession.joinSecret && (
              <button type="button" className="fp-icon-btn !h-7 !w-7" onClick={copyInvite} aria-label="Copy invite" title={copiedInvite ? "Copied" : "Copy invite"}>
                {copiedInvite ? <Check size={14} weight="bold" className="text-[#30d158]" /> : <Copy size={14} />}
              </button>
            )}
            <button
              type="button"
              className="fp-icon-btn !h-7 !w-7 hover:!text-[#ff6b61]"
              onClick={onDisconnectPlan}
              aria-label="Disconnect"
              title="Disconnect"
            >
              <Power size={14} weight="bold" />
            </button>
          </div>
        )}
        <div className="flex h-8 items-center gap-1">
          <span
            className="inline-flex h-7 items-center gap-1.5 rounded-full px-2 text-[11.5px] font-medium text-white/55"
            title={connected ? "FlowPlan's MCP server is running on port 3100" : "The MCP server is not reachable"}
          >
            <span
              className={`h-[7px] w-[7px] rounded-full ${
                connected ? "bg-[#34d399] shadow-[0_0_8px_rgba(52,211,153,0.7)]" : "bg-[#f87171] shadow-[0_0_8px_rgba(248,113,113,0.6)]"
              }`}
            />
            MCP
            <span className="font-normal text-white/30">{connected ? ":3100" : "offline"}</span>
          </span>
          <span className="flex-1" />
          {!collabSession && (
            <button
              type="button"
              onClick={onConnectPlan}
              title={collabSessionCount > 0 ? `${collabSessionCount} live sessions open in this app` : "Host this plan or join a shared room"}
              className="inline-flex h-7 items-center gap-1.5 rounded-full border-none bg-transparent px-2.5 text-[12px] font-medium text-white/60 transition-colors hover:bg-white/[0.07] hover:text-white"
            >
              <PlugsConnected size={13} weight="bold" />
              Connect
            </button>
          )}
          <button type="button" className="fp-icon-btn" onClick={onOpenSettings} aria-label="Settings" title="Settings">
            <GearSix size={16} />
          </button>
        </div>
      </div>
    </div>
  );
}

export default React.memo(Sidebar);
