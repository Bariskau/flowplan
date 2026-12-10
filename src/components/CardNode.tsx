import React, { useState, useCallback } from "react";
import { Handle, Position, type NodeProps } from "@xyflow/react";
import { TC } from "../lib/theme";
import { Md } from "../lib/markdown";
import { formatCardRef } from "../lib/refs";
import type { Card, FileChange } from "../types";
import { Folders, File, Copy, MagnifyingGlass, Compass, Plus, PencilSimple, Flask, Play, TerminalWindow, Check, X as XIcon, Warning, ArrowBendDownRight } from "@phosphor-icons/react";
import CardTag from "./ui/CardTag";
import FileTag from "./ui/FileTag";
import { TYPE_TAG_VARIANT, TYPE_BG } from "../lib/cardTypes";
import { changeLevel, levelSummary, normalizeChangeType } from "../lib/fileChanges";

export const CW = 240;
export const CH = 150;

const TYPE_ICON: Record<string, React.ElementType> = {
  research: MagnifyingGlass,
  planning: Compass,
  create: Plus,
  edit: PencilSimple,
  test: Flask,
};

export interface CardNodeData extends Record<string, unknown> {
  card: Card;
  feedbackCount: number;
  feedbackTypes: string[];
  planTitle: string;
  planId: string;
  onFileClick: (path: string, change: FileChange) => void;
  onEdit?: (cardId: string) => void;
  onDelete?: (cardId: string) => void;
  highlight?: "added" | "modified" | null;
  /** Shown only for cards that run in a different project than their plan. */
  projectName?: string;
  /** Every card it depends on is done or skipped, and it has not run yet. */
  ready?: boolean;
  /** Starts the Run flow, or shows the card's terminal while it runs. */
  onRun?: (cardId: string) => void;
}

const STATUS_STYLE: Record<string, { label: string; className: string; icon: React.ReactNode }> = {
  running: {
    label: "Running",
    className: "bg-[rgba(96,165,250,0.14)] text-[#93c5fd] ring-[rgba(96,165,250,0.3)]",
    icon: <span className="h-1.5 w-1.5 rounded-full bg-[#60a5fa] animate-pulse" />,
  },
  done: {
    label: "Done",
    className: "bg-fp-success/12 text-fp-success ring-fp-success/30",
    icon: <Check size={9} weight="bold" />,
  },
  failed: {
    label: "Failed",
    className: "bg-fp-danger/12 text-fp-danger ring-fp-danger/30",
    icon: <XIcon size={9} weight="bold" />,
  },
  needs_review: {
    label: "Review",
    className: "bg-[rgba(247,201,92,0.12)] text-[#f7c95c] ring-[rgba(247,201,92,0.3)]",
    icon: <Warning size={9} weight="bold" />,
  },
  skipped: {
    label: "Skipped",
    className: "bg-white/[0.05] text-white/45 ring-white/10",
    icon: <ArrowBendDownRight size={9} weight="bold" />,
  },
};

function StatusPill({ status, ready, summary }: { status: string; ready?: boolean; summary?: string | null }) {
  const style = STATUS_STYLE[status];
  if (!style && !ready) return null;
  if (!style) {
    return (
      <span
        className="inline-flex h-[18px] items-center gap-1 rounded-full px-1.5 text-[9.5px] font-medium text-fp-success/85 ring-1 ring-inset ring-fp-success/25"
        title="All the cards it depends on are finished"
      >
        Ready
      </span>
    );
  }
  return (
    <span
      className={`inline-flex h-[18px] items-center gap-1 rounded-full px-1.5 text-[9.5px] font-medium ring-1 ring-inset ${style.className}`}
      title={summary ?? style.label}
    >
      {style.icon}
      {style.label}
    </span>
  );
}

/* ---- CopyRef button ---- */
function CopyRef({ card, planTitle }: { card: Card; planTitle: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      const ref = formatCardRef(planTitle, card);
      navigator.clipboard.writeText(ref).then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      });
    },
    [card, planTitle],
  );

  return (
    <button
      onClick={handleCopy}
      title="Copy reference"
      className={`bg-transparent border-none cursor-pointer w-5 h-5 rounded flex items-center justify-center transition-colors duration-150
        ${copied ? "text-fp-accent" : "text-white/25 hover:text-white/50"}`}
    >
      {copied ? <span className="text-[10px]">{"\u2713"}</span> : <Copy size={10} />}
    </button>
  );
}

/* ---- File change indicator dot ---- */
function ChangeDot({ changeType }: { changeType?: string }) {
  return (
    <span
      className={`inline-block w-1 h-1 rounded-full mr-[3px] shrink-0 ${
        changeType === "create" ? "bg-fp-success" : changeType === "delete" ? "bg-fp-danger" : changeType === "rename" ? "bg-fp-purple" : "bg-fp-orange"
      }`}
    />
  );
}

/* ---- Main node ---- */
function CardNode({ data, selected, isConnectable }: NodeProps & { data: CardNodeData }) {
  const { card, feedbackCount, planTitle, onFileClick, highlight, projectName, ready, onRun } = data;
  const runStatus = card.run?.status ?? "pending";
  const running = runStatus === "running";

  const tc = TC[card.type] || { l: card.type, c: "#10b981", bg: "rgba(16,185,129,0.10)" };
  const TypeIcon = TYPE_ICON[card.type];

  const highlightColor =
    highlight === "added" ? "var(--color-fp-success)" : highlight === "modified" ? "var(--color-fp-orange)" : null;

  const descTruncated =
    card.description && card.description.length > 900
      ? card.description.slice(0, 900) + "\u2026"
      : card.description || "";

  const changedCount = Object.keys(card.fileChanges ?? {}).length;
  const changeSummary = changedCount
    ? `${changedCount} file${changedCount === 1 ? "" : "s"} · ${levelSummary(card.fileChanges)}`
    : "";
  const visibleFiles = card.files.slice(0, 3);
  const extraCount = card.files.length - 3;

  return (
    <>
      <div
        className={`group/card card-node flex flex-col gap-1.5 p-3 cursor-grab relative rounded-2xl border transition-all duration-150 ease-out
          ${selected ? "border-white/15" : "border-white/8 hover:border-white/12"} ${running ? "fp-card-running" : ""}`}
        style={{
          width: CW,
          minHeight: CH,
          background: TYPE_BG[card.type] || TYPE_BG.create,
          ...(highlightColor
            ? {
                borderColor: highlightColor,
                boxShadow: `0 0 12px ${highlightColor}25, 0 2px 8px rgba(0,0,0,0.2), inset 0 1px 0 rgba(255,255,255,0.06)`,
              }
            : {}),
        }}
      >
        {/* ---- Top row: type tag + feedback + copy ---- */}
        <div className="flex items-center gap-1">
          <CardTag
            variant={TYPE_TAG_VARIANT[card.type] || "default"}
            icon={TypeIcon ? <TypeIcon size={9} weight="regular" /> : undefined}
          >
            {tc.l}
          </CardTag>

          {feedbackCount > 0 && <CardTag variant="orange">{feedbackCount}</CardTag>}

          <StatusPill status={runStatus} ready={ready && runStatus === "pending"} summary={card.run?.summary} />

          <span className="flex-1" />

          {onRun && (
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                onRun(card.id);
              }}
              title={running ? "Show terminal" : "Run this card"}
              aria-label={running ? "Show terminal" : "Run this card"}
              className={`nodrag flex h-5 w-5 items-center justify-center rounded border-none bg-transparent cursor-pointer transition-all duration-150 ${
                running
                  ? "text-[#93c5fd] hover:bg-white/[0.06]"
                  : "text-white/25 opacity-0 hover:bg-white/[0.06] hover:text-fp-success group-hover/card:opacity-100 focus-visible:opacity-100"
              }`}
            >
              {running ? <TerminalWindow size={11} /> : <Play size={10} weight="fill" />}
            </button>
          )}

          <CopyRef card={card} planTitle={planTitle} />
        </div>

        {/* ---- Title ---- */}
        <div className="text-[12px] font-semibold text-fp-text leading-[1.35] overflow-hidden text-ellipsis [-webkit-line-clamp:2] [-webkit-box-orient:vertical] [display:-webkit-box] tracking-[-0.01em]">
          {card.title}
        </div>

        {/* ---- Description (markdown, expanded, max 6 lines) ---- */}
        {descTruncated && (
          <div className="text-[11px] text-fp-muted leading-[1.45] overflow-hidden text-ellipsis [-webkit-line-clamp:6] [-webkit-box-orient:vertical] [display:-webkit-box] min-h-[94px]">
            <Md text={descTruncated} fontSize={11} color="#a1a1aa" compact />
          </div>
        )}

        {/* ---- Project (only when it differs from the plan's) ---- */}
        {projectName && (
          <div
            className="text-[10px] font-mono text-fp-dim flex items-center gap-1 mt-auto"
            title="This card runs in a different project than the plan"
          >
            <Folders size={10} weight="regular" className="shrink-0 opacity-50" />
            <span className="overflow-hidden text-ellipsis whitespace-nowrap">{projectName}</span>
          </div>
        )}

        {/* ---- File tags ---- */}
        {visibleFiles.length > 0 && (
          <div className="flex flex-wrap gap-1 mt-0.5">
            {visibleFiles.map((f) => {
              const change = card.fileChanges?.[f];
              const fileName = f.split("/").pop() || f;
              return (
                <FileTag
                  key={f}
                  dot={<ChangeDot changeType={change ? normalizeChangeType(change.changeType) : undefined} />}
                  icon={<File size={9} weight="regular" className="opacity-40" />}
                  onClick={change ? () => onFileClick(f, change) : undefined}
                  className={change && changeLevel(change) === "intent" ? "!border-dashed !border-white/15" : ""}
                >
                  {fileName}
                </FileTag>
              );
            })}
            {extraCount > 0 && <span className="text-[9px] text-white/25 px-1 self-center">+{extraCount}</span>}
          </div>
        )}
        {changeSummary && (
          <div className="text-[9.5px] text-white/30 tracking-[0.01em]" title="Proposed changes by detail level">
            {changeSummary}
          </div>
        )}

        {/* ---- Handles (only inside ReactFlow) ---- */}
        {isConnectable !== false && (
          <>
            <Handle
              type="target"
              position={Position.Left}
              className="!w-2 !h-2 !bg-white/20 !border !border-white/10 !rounded-full hover:!bg-fp-accent/50 hover:!border-fp-accent/30 !transition-colors"
            />
            <Handle
              type="source"
              position={Position.Right}
              className="!w-2 !h-2 !bg-white/20 !border !border-white/10 !rounded-full hover:!bg-fp-accent/50 hover:!border-fp-accent/30 !transition-colors"
            />
          </>
        )}
      </div>
    </>
  );
}

export default React.memo(CardNode);
