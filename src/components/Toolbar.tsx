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
  WarningCircle,
  ArrowSquareOut,
  LinkSimple,
  TerminalWindow,
} from "@phosphor-icons/react";
import type { Plan, Project, ProjectHealth } from "../types";
import IconButton from "./ui/IconButton";
import DropdownMenu, { DropdownItem } from "./ui/DropdownMenu";

interface ToolbarProps {
  plan: Plan;
  onToggleHistory: () => void;
  historyOpen: boolean;
  /** Absent outside the desktop app. */
  onToggleTerminal?: () => void;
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

  const trigger = !project ? (
    <button
      type="button"
      title="This plan has no project folder yet"
      className="inline-flex items-center gap-1.5 rounded-full border border-dashed border-fp-warning/30 bg-fp-warning/[0.06] px-2.5 py-1 text-[11px] font-medium text-fp-warning cursor-pointer"
    >
      <FolderDashed size={12} />
      Choose folder
    </button>
  ) : (
    <button
      type="button"
      title={missing ? `Folder not found: ${project.path}` : project.path}
      className={`inline-flex max-w-[180px] items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium cursor-pointer transition-colors ${
        missing
          ? "border-fp-danger/30 bg-fp-danger/[0.08] text-fp-danger"
          : "border-white/[0.06] bg-white/[0.03] text-white/62 hover:text-white/85 hover:bg-white/[0.06]"
      }`}
    >
      {missing ? <WarningCircle size={12} weight="fill" /> : <Folder size={12} />}
      <span className="overflow-hidden text-ellipsis whitespace-nowrap">{project.name}</span>
    </button>
  );

  return (
    <DropdownMenu trigger={trigger}>
      {project && missing && (
        <DropdownItem
          onClick={() => onRelinkProject(project.id)}
          icon={<LinkSimple size={14} />}
          label="Relink folder…"
          description={`Not found: ${project.path}`}
          danger
        />
      )}
      {project && !missing && (
        <DropdownItem
          onClick={() => onRevealProject(project.id)}
          icon={<ArrowSquareOut size={14} />}
          label="Reveal in Finder"
          description={project.path}
        />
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
      {project && (
        <DropdownItem onClick={() => onMoveToProject(null)} icon={<FolderDashed size={14} />} label="Remove from project" />
      )}
    </DropdownMenu>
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
    <IconButton
      variant="ghost"
      size="sm"
      onClick={handleCopy}
      label="Copy plan reference"
      icon={copied ? <Check size={10} weight="bold" className="text-fp-accent" /> : <Copy size={10} weight="bold" />}
      className={copied ? "text-fp-accent bg-fp-accent-dim" : ""}
    />
  );
}

/* ---- Toolbar ---- */
function Toolbar({
  plan,
  onToggleHistory,
  historyOpen,
  onToggleTerminal,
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
}: ToolbarProps) {
  return (
    <div className="h-[var(--spacing-fp-toolbar)] border border-white/8 bg-[rgba(32,33,36,0.58)] backdrop-blur-[28px] supports-[backdrop-filter]:backdrop-saturate-150 rounded-full inline-flex items-center gap-2 px-4 shrink-0 z-10 animate-toolbar-in">
      {/* ---- Left: Title, count, CopyRef, Add ---- */}
      <div className="flex items-center gap-2 min-w-0">
        <ProjectChip
          plan={plan}
          projects={projects}
          projectHealth={projectHealth}
          onMoveToProject={onMoveToProject}
          onMoveToNewFolder={onMoveToNewFolder}
          onRelinkProject={onRelinkProject}
          onRevealProject={onRevealProject}
        />

        <span className="text-[13px] font-semibold text-fp-text overflow-hidden text-ellipsis whitespace-nowrap leading-none tracking-tight min-w-0 flex-shrink">
          {planTitle}
        </span>

        <span className="text-[10px] text-fp-dim font-mono font-medium bg-fp-glass-hover px-1.5 py-0.5 rounded-fp-sm leading-none shrink-0 pt-1">
          {plan.steps.length}
        </span>

        <CopyRef planId={planId} />

        <div className="w-px h-4 bg-fp-border" />

        <IconButton
          variant="ghost"
          size="sm"
          onClick={onAddCard}
          label="Add card"
          icon={<Plus size={13} weight="bold" className="text-fp-accent" />}
        />
      </div>

      {/* ---- Right: History, Export ---- */}
      <div className="flex items-center gap-1 shrink-0 ml-2">
        <div className="inline-flex items-center gap-0.5 p-0.5 rounded-full border border-white/[0.06] bg-white/[0.025]">
          <span
            title={!canUndo ? undoDisabledReason : undefined}
            className={!canUndo && undoDisabledReason ? "inline-flex cursor-help" : "inline-flex"}
          >
            <IconButton
              variant="ghost"
              size="sm"
              onClick={onUndo}
              disabled={!canUndo}
              label="Undo"
              icon={<ArrowCounterClockwise size={12} weight="bold" />}
              className={canUndo ? "" : "!text-white/15 hover:!bg-transparent"}
            />
          </span>
          <span
            title={!canRedo ? redoDisabledReason : undefined}
            className={!canRedo && redoDisabledReason ? "inline-flex cursor-help" : "inline-flex"}
          >
            <IconButton
              variant="ghost"
              size="sm"
              onClick={onRedo}
              disabled={!canRedo}
              label="Redo"
              icon={<ArrowClockwise size={12} weight="bold" />}
              className={canRedo ? "" : "!text-white/15 hover:!bg-transparent"}
            />
          </span>
        </div>

        {onToggleTerminal && (
          <IconButton
            variant={terminalOpen ? "glassy" : "ghost"}
            size="sm"
            onClick={onToggleTerminal}
            label="Terminal (⌘J)"
            icon={<TerminalWindow size={13} weight="bold" />}
            className={terminalOpen ? "bg-fp-glass-active border-fp-border-hover text-fp-text" : ""}
          />
        )}

        <IconButton
          variant={historyOpen ? "glassy" : "ghost"}
          size="sm"
          onClick={onToggleHistory}
          label="History"
          icon={<ClockCounterClockwise size={13} weight="bold" />}
          className={historyOpen ? "bg-fp-glass-active border-fp-border-hover text-fp-text" : ""}
        />

        <DropdownMenu
          align="right"
          trigger={<IconButton variant="ghost" size="sm" label="Export" icon={<Export size={12} weight="bold" />} />}
        >
          <DropdownItem
            icon={<FileImage size={15} className="text-fp-purple" />}
            label="Export SVG"
            onClick={onExportSvg}
          />
          <DropdownItem
            icon={<BracketsAngle size={15} className="text-fp-orange" />}
            label="Export JSON"
            onClick={onExportJson}
          />
        </DropdownMenu>
      </div>
    </div>
  );
}

export default React.memo(Toolbar);
