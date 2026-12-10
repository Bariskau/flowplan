import React, { useState, useCallback } from "react";
import { Handle, Position, type NodeProps } from "@xyflow/react";
import { TC } from "../lib/theme";
import { Md } from "../lib/markdown";
import { formatCardRef } from "../lib/refs";
import type { Card, FileChange } from "../types";
import { Folders, Copy, MagnifyingGlass, Compass, Plus, PencilSimple, Flask, Play, TerminalWindow, Check, X as XIcon, Warning, ArrowBendDownRight, ChatCircle } from "@phosphor-icons/react";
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
  /** Set while the plan has an agent chat open. */
  onSendToChat?: (cardId: string) => void;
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
      className={`inline-block h-[5px] w-[5px] shrink-0 rounded-full ${
        changeType === "create"
          ? "bg-fp-success"
          : changeType === "delete"
            ? "bg-fp-danger"
            : changeType === "rename"
              ? "bg-fp-purple"
              : changeType
                ? "bg-fp-orange"
                : "bg-white/25"
      }`}
    />
  );
}

/** "#4285f4" -> "66, 133, 244", for rgba(var(--tc), a). */
function rgbOf(hex: string): string {
  const value = hex.replace("#", "");
  const full = value.length === 3 ? value.split("").map((c) => c + c).join("") : value;
  const n = parseInt(full, 16);
  return Number.isFinite(n) ? `${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}` : "16, 185, 129";
}

/* ---- Main node ---- */
function CardNode({ data, isConnectable }: NodeProps & { data: CardNodeData }) {
  const { card, feedbackCount, planTitle, onFileClick, highlight, projectName, ready, onRun, onSendToChat } = data;
  const runStatus = card.run?.status ?? "pending";
  const running = runStatus === "running";

  const tc = TC[card.type] || { l: card.type, c: "#10b981", bg: "rgba(16,185,129,0.10)" };
  const TypeIcon = TYPE_ICON[card.type];

  const highlightColor =
    highlight === "added" ? "var(--color-fp-success)" : highlight === "modified" ? "var(--color-fp-orange)" : null;

  const descTruncated =
    card.description && card.description.length > 600 ? card.description.slice(0, 600) + "\u2026" : card.description || "";

  const changedCount = Object.keys(card.fileChanges ?? {}).length;
  const changeSummary = changedCount ? levelSummary(card.fileChanges) : "";
  const visibleFiles = card.files.slice(0, 2);
  const extraCount = card.files.length - visibleFiles.length;

  return (
    <div
      className="group/card fp-card card-node flex cursor-grab flex-col"
      data-running={running}
      data-status={runStatus}
      style={
        {
          width: CW,
          minHeight: CH,
          "--tc": rgbOf(tc.c),
          ...(highlightColor ? { outline: `1.5px solid ${highlightColor}`, outlineOffset: 2 } : {}),
        } as React.CSSProperties
      }
    >
      {/* ---- Header: type, status, actions ---- */}
      <div className="flex items-center gap-2 px-3 pt-3">
        <span className="fp-card-icon shrink-0">{TypeIcon ? <TypeIcon size={12} weight="bold" /> : null}</span>
        <span className="text-[10px] font-semibold uppercase tracking-[0.06em]" style={{ color: `rgba(${rgbOf(tc.c)}, 0.95)` }}>
          {tc.l}
        </span>
        <StatusPill status={runStatus} ready={ready && runStatus === "pending"} summary={card.run?.summary} />
        <span className="flex-1" />
        <div className="flex items-center gap-0.5">
          {onRun && (
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                onRun(card.id);
              }}
              title={running ? "Show terminal" : "Run this card"}
              aria-label={running ? "Show terminal" : "Run this card"}
              className={`nodrag flex h-[22px] w-[22px] items-center justify-center rounded-full border-none cursor-pointer transition-all duration-150 ${
                running
                  ? "bg-[rgba(96,165,250,0.16)] text-[#93c5fd] hover:bg-[rgba(96,165,250,0.26)]"
                  : "bg-white/[0.06] text-white/60 opacity-0 hover:bg-fp-success/20 hover:text-fp-success group-hover/card:opacity-100 focus-visible:opacity-100"
              }`}
            >
              {running ? <TerminalWindow size={11} /> : <Play size={9} weight="fill" />}
            </button>
          )}
          <span className="flex items-center gap-0.5 opacity-0 transition-opacity group-hover/card:opacity-100 focus-within:opacity-100">
            <CopyRef card={card} planTitle={planTitle} />
            {onSendToChat && (
              <button
                type="button"
                onClick={(event) => {
                  event.stopPropagation();
                  onSendToChat(card.id);
                }}
                title="Send to chat"
                aria-label="Send to chat"
                className="nodrag flex h-5 w-5 cursor-pointer items-center justify-center rounded border-none bg-transparent text-white/25 transition-colors duration-150 hover:text-[#b69cff]"
              >
                <ChatCircle size={11} />
              </button>
            )}
          </span>
        </div>
      </div>

      {/* ---- Body ---- */}
      <div className="fp-card-body flex flex-1 flex-col gap-1.5 px-3 pb-3 pt-2.5">
        <div className="text-[13px] font-semibold leading-[1.3] tracking-[-0.015em] text-white/95 [-webkit-line-clamp:2] [-webkit-box-orient:vertical] [display:-webkit-box] overflow-hidden">
          {card.title}
        </div>

        {descTruncated && (
          <div className="overflow-hidden text-[11px] leading-[1.5] text-white/55 [-webkit-line-clamp:3] [-webkit-box-orient:vertical] [display:-webkit-box]">
            <Md text={descTruncated} fontSize={11} color="rgba(255,255,255,0.55)" compact />
          </div>
        )}

        {projectName && (
          <div className="flex items-center gap-1 text-[10px] text-white/40" title="This card runs in a different project than the plan">
            <Folders size={11} className="shrink-0" />
            <span className="truncate">{projectName}</span>
          </div>
        )}

        <span className="flex-1" />

        {/* ---- Footer: files and feedback ---- */}
        {(visibleFiles.length > 0 || feedbackCount > 0) && (
          <div className="mt-1 flex min-w-0 items-center gap-1 overflow-hidden border-t border-white/[0.06] pt-2">
            {visibleFiles.map((f) => {
              const change = card.fileChanges?.[f];
              const fileName = f.split("/").pop() || f;
              const intent = !!change && changeLevel(change) === "intent";
              const Tag = change ? "button" : "span";
              return (
                <Tag
                  key={f}
                  type={change ? "button" : undefined}
                  className="fp-card-file nodrag"
                  data-intent={intent}
                  title={change?.summary ? `${f}\n${change.summary}` : f}
                  onPointerDown={change ? (event: React.PointerEvent) => event.stopPropagation() : undefined}
                  onClick={
                    change
                      ? (event: React.MouseEvent) => {
                          event.stopPropagation();
                          onFileClick(f, change);
                        }
                      : undefined
                  }
                >
                  <ChangeDot changeType={change ? normalizeChangeType(change.changeType) : undefined} />
                  <span className="truncate">{fileName}</span>
                </Tag>
              );
            })}
            {extraCount > 0 && <span className="shrink-0 px-0.5 text-[10px] font-medium text-white/35">+{extraCount}</span>}
            <span className="min-w-1 flex-1" />
            {feedbackCount > 0 && (
              <span
                className="inline-flex h-5 shrink-0 items-center gap-1 rounded-full bg-white/[0.08] px-1.5 text-[10px] font-semibold text-white/70"
                title={`${feedbackCount} feedback`}
              >
                <ChatCircle size={11} weight="fill" />
                {feedbackCount}
              </span>
            )}
          </div>
        )}
        {changeSummary && (
          <div className="text-[9.5px] text-white/30" title="Proposed changes by detail level">
            {changedCount} file{changedCount === 1 ? "" : "s"} · {changeSummary}
          </div>
        )}
      </div>

      {isConnectable !== false && (
        <>
          <Handle
            type="target"
            position={Position.Left}
            className="!h-2.5 !w-2.5 !rounded-full !border-2 !border-[#1c1d22] !bg-white/30 !transition-colors hover:!bg-fp-accent"
          />
          <Handle
            type="source"
            position={Position.Right}
            className="!h-2.5 !w-2.5 !rounded-full !border-2 !border-[#1c1d22] !bg-white/30 !transition-colors hover:!bg-fp-accent"
          />
        </>
      )}
    </div>
  );
}

export default React.memo(CardNode);
