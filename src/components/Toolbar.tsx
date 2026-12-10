import React, { useState, useCallback } from "react";
import {
  ClockCounterClockwise,
  Export,
  Copy,
  Check,
  FileImage,
  BracketsAngle,
  Plus,
  ArrowCounterClockwise,
  ArrowClockwise,
  Folder,
  FolderOpen,
  FolderDashed,
  ArrowSquareOut,
  LinkSimple,
  TerminalWindow,
  Play,
  Stop,
} from "@phosphor-icons/react";
import type { CliTool, Plan, Project, ProjectHealth } from "../types";
import { DropdownItem } from "./ui/DropdownMenu";
import { GlassButton } from "./liquid-glass/glass-button";
import { toolIcon } from "./TerminalPanel";
import { GlassButtonGroup, GlassButtonGroupItem, GlassButtonGroupSeparator } from "./liquid-glass/glass-button-group";
import { GlassDropdownMenu, GlassDropdownMenuContent, GlassDropdownMenuTrigger } from "./liquid-glass/glass-dropdown-menu";

interface ToolbarProps {
  plan: Plan;
  onToggleHistory: () => void;
  historyOpen: boolean;
  /** Absent outside the desktop app. */
  onToggleTerminal?: () => void;
  /** Running the whole plan, card after card (desktop only). */
  planRun?: {
    running: boolean;
    settled: number;
    total: number;
    onStart: (tool: CliTool) => void;
    onStop: () => void;
  };
  terminalOpen?: boolean;
  onExportSvg: () => void;
  onExportJson: () => void;
  onAddCard: () => void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  undoDisabledReason?: string;
  redoDisabledReason?: string;
  planTitle: string;
  planId: string;
  projects: Project[];
  projectHealth: Record<string, ProjectHealth>;
  onMoveToProject: (projectId: string | null) => void;
  onMoveToNewFolder: () => void;
  onRelinkProject: (projectId: string) => void;
  onRevealProject: (projectId: string) => void;
  /** Collaboration status and avatars, shown at the trailing end. */
  presence?: React.ReactNode;
}

/* ---- Project chip: where this plan's agents run ---- */
function ProjectChip({
  plan,
  projects,
  projectHealth,
  onMoveToProject,
  onMoveToNewFolder,
  onRelinkProject,
  onRevealProject,
}: Pick<
  ToolbarProps,
  "plan" | "projects" | "projectHealth" | "onMoveToProject" | "onMoveToNewFolder" | "onRelinkProject" | "onRevealProject"
>) {
  const project = projects.find((candidate) => candidate.id === plan.projectId) ?? null;
  const missing = project ? projectHealth[project.id]?.exists === false : false;

  return (
    <GlassDropdownMenu>
      <GlassDropdownMenuTrigger
        className="!h-10 max-w-[220px] !gap-2 !px-3.5 !text-[13px]"
        title={!project ? "This plan has no project folder yet" : missing ? `Folder not found: ${project.path}` : project.path}
      >
        <span className="relative inline-flex">
          {project ? <Folder size={15} /> : <FolderDashed size={15} />}
          {(missing || !project) && (
            <span className="absolute -right-0.5 -top-0.5 h-[7px] w-[7px] rounded-full bg-[#f5b544] shadow-[0_0_0_2px_rgba(28,29,34,0.9)]" />
          )}
        </span>
        <span className="truncate">{project ? project.name : "Choose folder"}</span>
      </GlassDropdownMenuTrigger>
      <GlassDropdownMenuContent align="start" className="z-[1300] max-w-[320px] overflow-hidden">
        {project && missing && (
          <DropdownItem
            onClick={() => onRelinkProject(project.id)}
            icon={<LinkSimple size={14} />}
            label="Relink folder…"
            description={`Not found: ${project.path}`}
          />
        )}
        {project && !missing && (
          <DropdownItem onClick={() => onRevealProject(project.id)} icon={<ArrowSquareOut size={14} />} label="Reveal in Finder" description={project.path} />
        )}
        {projects.map((candidate) => (
          <DropdownItem
            key={candidate.id}
            onClick={() => onMoveToProject(candidate.id)}
            icon={<Folder size={14} />}
            label={candidate.id === plan.projectId ? candidate.name : `Move to ${candidate.name}`}
            checked={candidate.id === plan.projectId}
          />
        ))}
        <DropdownItem onClick={onMoveToNewFolder} icon={<FolderOpen size={14} />} label="Choose another folder…" />
        {project && <DropdownItem onClick={() => onMoveToProject(null)} icon={<FolderDashed size={14} />} label="Remove from project" />}
      </GlassDropdownMenuContent>
    </GlassDropdownMenu>
  );
}

/* ---- CopyRef inline ---- */
function CopyRef({ planId }: { planId: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = useCallback(() => {
    navigator.clipboard.writeText(`flowplan://${planId}`).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  }, [planId]);

  return (
    <button
      type="button"
      onClick={handleCopy}
      aria-label="Copy plan reference"
      title="Copy plan reference"
      className={`grid h-7 w-7 shrink-0 place-items-center rounded-full border-none bg-transparent transition-colors ${
        copied ? "text-fp-accent" : "text-white/35 hover:bg-white/10 hover:text-white/80"
      }`}
    >
      {copied ? <Check size={13} weight="bold" /> : <Copy size={13} />}
    </button>
  );
}

/* ---- Toolbar: lives in the window's title bar ---- */
function Toolbar({
  plan,
  onToggleHistory,
  historyOpen,
  onToggleTerminal,
  planRun,
  terminalOpen,
  onExportSvg,
  onExportJson,
  onAddCard,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  undoDisabledReason,
  redoDisabledReason,
  planTitle,
  planId,
  projects,
  projectHealth,
  onMoveToProject,
  onMoveToNewFolder,
  onRelinkProject,
  onRevealProject,
  presence,
}: ToolbarProps) {
  const lit = (on: boolean | undefined, icon: React.ReactNode) => (
    <span className={`grid h-7 w-7 place-items-center rounded-full transition-colors ${on ? "bg-white/[0.18] text-white" : ""}`}>{icon}</span>
  );
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2.5" data-tauri-drag-region="deep">
      {/* Leading: where the plan lives, and its name */}
      <ProjectChip
        plan={plan}
        projects={projects}
        projectHealth={projectHealth}
        onMoveToProject={onMoveToProject}
        onMoveToNewFolder={onMoveToNewFolder}
        onRelinkProject={onRelinkProject}
        onRevealProject={onRevealProject}
      />
      <div className="flex min-w-0 items-center gap-1.5 pl-1" data-tauri-drag-region="deep">
        <h1 className="m-0 min-w-0 truncate text-[14px] font-semibold tracking-[-0.015em] text-white/95 [text-shadow:0_1px_8px_rgba(0,0,0,0.6)]">
          {planTitle}
        </h1>
        <span className="shrink-0 rounded-full bg-white/[0.09] px-2 py-[3px] text-[11px] font-semibold tabular-nums leading-none text-white/60" title={`${plan.steps.length} cards`}>
          {plan.steps.length}
        </span>
        <CopyRef planId={planId} />
      </div>

      <div className="min-w-4 flex-1 self-stretch" data-tauri-drag-region />

      <GlassButtonGroup aria-label="Edit" material="clear">
        <GlassButtonGroupItem aria-label="Add card" title="Add card" onClick={onAddCard}>
          <Plus size={17} weight="bold" />
        </GlassButtonGroupItem>
        <GlassButtonGroupSeparator />
        <GlassButtonGroupItem aria-label="Undo" title={canUndo ? "Undo (⌘Z)" : undoDisabledReason || "Nothing to undo"} onClick={onUndo} disabled={!canUndo}>
          <ArrowCounterClockwise size={16} weight="bold" />
        </GlassButtonGroupItem>
        <GlassButtonGroupItem aria-label="Redo" title={canRedo ? "Redo (⇧⌘Z)" : redoDisabledReason || "Nothing to redo"} onClick={onRedo} disabled={!canRedo}>
          <ArrowClockwise size={16} weight="bold" />
        </GlassButtonGroupItem>
      </GlassButtonGroup>

      {planRun &&
        (planRun.running ? (
          <GlassButton onClick={planRun.onStop} className="!h-10 !gap-2 !px-4 !text-[13px]" title="Stop after the card that is running">
            <span className="relative grid h-4 w-4 place-items-center">
              <span className="absolute inset-0 animate-ping rounded-full bg-[#60a5fa]/40" />
              <span className="h-2 w-2 rounded-full bg-[#60a5fa]" />
            </span>
            Running plan · {planRun.settled}/{planRun.total}
            <Stop size={12} weight="fill" className="text-[#ff6b61]" />
          </GlassButton>
        ) : (
          <GlassDropdownMenu>
            <GlassDropdownMenuTrigger className="!h-10 !gap-2 !px-4 !text-[13px]" title="Run every card in dependency order">
              <Play size={13} weight="fill" className="text-[#4ade80]" />
              Run plan
            </GlassDropdownMenuTrigger>
            <GlassDropdownMenuContent align="end" className="z-[1300] max-w-[320px] overflow-hidden">
              <DropdownItem icon={toolIcon("claude", 14)} label="Run with Claude Code" onClick={() => planRun.onStart("claude")} />
              <DropdownItem icon={toolIcon("codex", 14)} label="Run with Codex" onClick={() => planRun.onStart("codex")} />
              <DropdownItem icon={toolIcon("agy", 14)} label="Run with Antigravity" onClick={() => planRun.onStart("agy")} />
            </GlassDropdownMenuContent>
          </GlassDropdownMenu>
        ))}

      {presence}

      <GlassButtonGroup aria-label="Views" material="clear">
        {onToggleTerminal && (
          <GlassButtonGroupItem
            aria-label="Agent panel"
            aria-pressed={!!terminalOpen}
            title="Agent panel (⌘J)"
            onClick={onToggleTerminal}
          >
            {lit(terminalOpen, <TerminalWindow size={17} />)}
          </GlassButtonGroupItem>
        )}
        <GlassButtonGroupItem aria-label="History" aria-pressed={historyOpen} title="History" onClick={onToggleHistory}>
          {lit(historyOpen, <ClockCounterClockwise size={17} />)}
        </GlassButtonGroupItem>
        <GlassDropdownMenu>
          <GlassDropdownMenuTrigger asChild>
            <GlassButtonGroupItem aria-label="Export" title="Export">
              <Export size={17} />
            </GlassButtonGroupItem>
          </GlassDropdownMenuTrigger>
          <GlassDropdownMenuContent align="end" className="z-[1300] max-w-[320px] overflow-hidden">
            <DropdownItem icon={<FileImage size={15} />} label="Export SVG" onClick={onExportSvg} />
            <DropdownItem icon={<BracketsAngle size={15} />} label="Export JSON" onClick={onExportJson} />
          </GlassDropdownMenuContent>
        </GlassDropdownMenu>
      </GlassButtonGroup>
    </div>
  );
}

export default React.memo(Toolbar);
