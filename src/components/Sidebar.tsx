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
  Cards,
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
} from "@phosphor-icons/react";
import { OVERLAY_TITLEBAR } from "../lib/platform";
import logoUrl from "../assets/logo.png";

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
const Logo = ({ size = 20 }: { size?: number }) => (
  <img src={logoUrl} width={size} height={size} alt="" draggable={false} className="shrink-0 select-none" style={{ margin: -size * 0.1 }} />
);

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
        className="flex min-w-0 flex-1 items-center gap-1.5 rounded-lg bg-transparent border-none px-1 py-1 text-left cursor-pointer hover:bg-white/[0.03]"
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
              missing ? "text-white/45" : "text-white/70"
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
        className={`plan-row group flex items-center gap-2 px-3 py-2.5 rounded-[10px] cursor-pointer transition-all duration-150 ${
          act ? "bg-white/8" : "hover:bg-white/[0.04] active:bg-white/8"
        }`}
      >
        {/* Info */}
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            {hasLiveRoom && (
              <span
                className="mt-px h-2 w-2 shrink-0 rounded-full bg-[#62f58c] shadow-[0_0_0_2px_rgba(98,245,140,0.12),0_0_12px_rgba(98,245,140,0.65)]"
                title={collabStatus === "hosting" ? "Hosting room" : "Joined room"}
              />
            )}
            <div
              className={`min-w-0 text-sm leading-snug whitespace-nowrap overflow-hidden text-ellipsis ${act ? "text-white" : "text-white/80"}`}
            >
              {p.title}
            </div>
          </div>
          <div className="flex items-center gap-1 mt-1 text-[11px] text-white/30">
            <Cards size={12} weight="regular" className="shrink-0 -mt-px" />
            <span>{p.steps.length}</span>
            <span>·</span>
            <CalendarBlank size={11} weight="regular" className="shrink-0 -mt-px" />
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
        {!OVERLAY_TITLEBAR && (
          <div className="mr-1 flex items-center gap-2">
            <Logo size={18} />
            <span className="text-[13px] font-semibold tracking-[-0.01em] text-white">FlowPlan</span>
          </div>
        )}
        <span
          className="mr-auto inline-flex h-6 items-center gap-1.5 text-[11px] font-medium leading-none text-white/50"
          title={connected ? "MCP server is running on port 3100" : "MCP server is not reachable"}
        >
          <span
            className={`h-[7px] w-[7px] rounded-full ${
              connected ? "bg-[#34d399] shadow-[0_0_8px_rgba(52,211,153,0.8)]" : "bg-[#f87171] shadow-[0_0_8px_rgba(248,113,113,0.7)]"
            }`}
          />
          MCP
        </span>
        <DropdownMenu
          align="right"
          trigger={
            <button type="button" className="fp-icon-btn" aria-label="Add plan" title="Add plan">
              <Plus size={16} />
            </button>
          }
        >
          <DropdownItem onClick={() => onNewPlan()} icon={<Plus size={14} />} label="New Plan" />
          <DropdownItem onClick={onOpenProject} icon={<FolderOpen size={14} />} label="Open Project…" />
          <DropdownItem onClick={() => onImport()} icon={<DownloadSimple size={14} />} label="Import JSON" />
        </DropdownMenu>
        <button type="button" className="fp-icon-btn" onClick={onOpenSettings} aria-label="Settings" title="Settings">
          <GearSix size={16} />
        </button>
        {onToggleSidebar && (
          <button type="button" className="fp-icon-btn" onClick={onToggleSidebar} aria-label="Hide sidebar" title="Hide sidebar (⌘B)">
            <SidebarSimple size={17} />
          </button>
        )}
      </div>

      {/* ---- Search bar ---- */}
      <div className="mx-2.5 mb-1.5 mt-1 flex h-8 items-center rounded-full bg-white/[0.07] px-3 shadow-[inset_0_0_0_1px_rgba(255,255,255,0.05)] transition-colors duration-200 focus-within:bg-white/[0.11]">
        <MagnifyingGlass size={14} className="text-white/30 mr-2 shrink-0" />
        <input
          type="text"
          placeholder="Search plans"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="flex-1 bg-transparent border-none outline-none text-white text-sm font-sans placeholder:text-white/25"
        />
      </div>

      {/* ---- Plan list ---- */}
      <div className="flex-1 min-h-0 overflow-y-auto px-1.5" style={{ scrollbarWidth: "none" }}>
        {plans.length === 0 && (
          <div className="py-10 px-3 text-center flex flex-col items-center gap-3">
            <div className="opacity-[0.15]">
              <Logo size={36} />
            </div>
            <div className="text-[12px] text-white/35 leading-[1.6] max-w-[160px]">
              {connected
                ? 'Ask your coding agent to "create a plan and show in FlowPlan"'
                : "Connecting to MCP server..."}
            </div>
          </div>
        )}

        {plans.length === 0 && projects.length === 0 && connected && (
          <div className="px-3">
            <Button variant="ghost" size="sm" icon={<FolderOpen size={13} />} onClick={onOpenProject} className="w-full">
              Open project folder
            </Button>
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
                  <div className="flex flex-col gap-1 pl-3">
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

      <div className="shrink-0 border-t border-white/[0.06] px-3 pb-3 pt-3">
        <div className="rounded-[18px] border border-white/[0.06] bg-white/[0.025] px-3.5 py-3">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="text-[11px] uppercase tracking-[0.12em] text-white/26 font-mono">Collaboration</div>
              <div className="mt-1 text-[13px] font-medium text-white/78">
                {collabSession ? (collabSession.status === "hosting" ? "Hosting room" : "Connected to room") : "Connect plan"}
              </div>
              <div className="mt-1 min-w-0 text-[11px] text-white/34 leading-relaxed">
                {collabSession
                  ? collabSessionCount > 1
                    ? `${collabSession.roomId} · ${collabSessionCount} live sessions`
                    : collabSession.roomId
                  : collabSessionCount > 0
                    ? `${collabSessionCount} live sessions open in this app`
                    : "Start a host session or join a shared plan room."}
              </div>
            </div>

            <div className="shrink-0">
              <div className="group relative">
                <div
                  className={`rounded-full px-2 py-1 text-[10px] font-medium ${
                    collabSession
                      ? collabSession.status === "hosting"
                        ? "bg-fp-accent-dim text-fp-accent"
                        : "bg-fp-info-dim text-fp-info"
                      : "bg-white/[0.04] text-white/34"
                  } cursor-help`}
                  aria-label={
                    collabSession && collabTransportState
                      ? `${signalMeta.label}. ${p2pMeta.label}.`
                      : collabSession
                        ? "Collaboration active"
                        : "No active collaboration session"
                  }
                >
                  {collabSession ? (collabSession.status === "hosting" ? "Host" : "Live") : "Idle"}
                </div>
                {collabSession && collabTransportState && (
                  <div className="pointer-events-none absolute right-0 top-full z-20 mt-2 min-w-[168px] rounded-2xl border border-white/8 bg-[rgba(24,25,28,0.94)] px-2.5 py-2 text-[10px] text-white/72 opacity-0 shadow-[0_8px_24px_rgba(0,0,0,0.24)] transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100">
                    <div className="flex items-center gap-2">
                      <span
                        className={`inline-flex h-5 w-5 items-center justify-center rounded-full border backdrop-blur-[18px] supports-[backdrop-filter]:backdrop-saturate-150 ${signalMeta.className}`}
                      >
                        {signalMeta.icon}
                      </span>
                      <span className="font-medium text-white/48">Signal</span>
                      <span className="ml-auto font-medium text-white/82">{signalMeta.label.replace(/^Signal\s+/i, "")}</span>
                    </div>
                    <div className="mt-1 flex items-center gap-2">
                      <span
                        className={`inline-flex h-5 w-5 items-center justify-center rounded-full border backdrop-blur-[18px] supports-[backdrop-filter]:backdrop-saturate-150 ${p2pMeta.className}`}
                      >
                        {p2pMeta.icon}
                      </span>
                      <span className="font-medium text-white/48">P2P</span>
                      <span className="ml-auto font-medium text-white/82">{p2pMeta.label.replace(/^P2P\s+/i, "")}</span>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>

          {collabSession && (
            <div className="mt-2 flex flex-wrap gap-2">
              {collabSession.joinSecret && (
                <Button
                  variant="ghost"
                  size="sm"
                  icon={copiedInvite ? <Check size={12} weight="bold" /> : <Copy size={12} />}
                  onClick={copyInvite}
                  className="text-white/60 hover:text-white"
                >
                  {copiedInvite ? "Copied" : "Copy invite"}
                </Button>
              )}
            </div>
          )}

          <Button
            variant={collabSession ? "danger" : "secondary"}
            size="md"
            icon={collabSession ? <Power size={13} weight="bold" /> : <PlugsConnected size={13} weight="bold" />}
            onClick={collabSession ? onDisconnectPlan : onConnectPlan}
            className="w-full mt-2"
          >
            {collabSession ? "Disconnect" : "Connect plan"}
          </Button>
        </div>
      </div>
    </div>
  );
}

export default React.memo(Sidebar);
