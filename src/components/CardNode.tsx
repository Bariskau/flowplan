import React, { useState, useCallback } from "react";
import { Handle, Position, type NodeProps } from "@xyflow/react";
import { TC } from "../lib/theme";
import { Md } from "../lib/markdown";
import { formatCardRef } from "../lib/refs";
import type { Card, FileChange } from "../types";
import { Folders, Copy, MagnifyingGlass, Compass, Plus, PencilSimple, Flask, Play, TerminalWindow, ChatCircle } from "@phosphor-icons/react";
import { changeLevel, levelSummary, normalizeChangeType } from "../lib/fileChanges";

export const CW = 272;
export const CH = 164;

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

const STATUS_STYLE: Record<string, { label: string; dot: string; text: string }> = {
  running: { label: "Running", dot: "bg-[#60a5fa] fp-busy-dot", text: "text-[#93c5fd]" },
  done: { label: "Done", dot: "bg-[#0bd972]", text: "text-[#bdc1c6]" },
  failed: { label: "Failed", dot: "bg-[#f84563]", text: "text-[#ff8a9b]" },
  needs_review: { label: "Review", dot: "bg-[#f7c95c]", text: "text-[#f7c95c]" },
  skipped: { label: "Skipped", dot: "bg-white/30", text: "text-[#9aa0a6]" },
};

function StatusPill({ status, ready, summary }: { status: string; ready?: boolean; summary?: string | null }) {
  const style = STATUS_STYLE[status] ?? (ready ? { label: "Ready", dot: "bg-[#0bd972]/60", text: "text-[#0bd972]/85" } : null);
  if (!style) return null;
  return (
    <span className={`inline-flex items-center gap-1.5 text-[11.5px] font-medium ${style.text}`} title={summary ?? style.label}>
      <span className={`h-[6px] w-[6px] rounded-full ${style.dot}`} />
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
    <>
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
      <div className="flex h-[22px] items-center gap-2.5 px-3.5 pt-[15px] box-content">
        <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-[#bdc1c6]">
          {TypeIcon ? <TypeIcon size={11} weight="bold" style={{ color: `rgb(${rgbOf(tc.c)})` }} /> : null}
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
              className={`nodrag inline-flex h-[22px] items-center gap-1 rounded-full border-none px-2 text-[11px] font-medium cursor-pointer transition-[background,opacity] duration-150 ${
                running
                  ? "bg-[rgba(96,165,250,0.16)] text-[#93c5fd] hover:bg-[rgba(96,165,250,0.26)]"
                  : "bg-white/[0.08] text-[#f1f3f4] opacity-0 hover:bg-white/[0.14] group-hover/card:opacity-100 focus-visible:opacity-100"
              }`}
            >
              {running ? <TerminalWindow size={11} /> : <Play size={8} weight="fill" />}
              {running ? "Watch" : "Run"}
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
      <div className="fp-card-body flex flex-1 flex-col gap-1.5 px-3.5 pb-3 pt-2.5">
        <div className="text-[14.5px] font-semibold leading-[1.35] tracking-[-0.01em] text-[#f1f3f4] [-webkit-line-clamp:2] [-webkit-box-orient:vertical] [display:-webkit-box] overflow-hidden">
          {card.title}
        </div>

        {descTruncated && (
          <div className="overflow-hidden text-[12.5px] leading-[1.55] [-webkit-line-clamp:3] [-webkit-box-orient:vertical] [display:-webkit-box]">
            <Md text={descTruncated} fontSize={12.5} color="rgba(189,193,198,0.9)" compact />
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
          <div className="mt-1 flex min-w-0 items-center gap-2.5 overflow-hidden border-t border-[rgba(218,220,224,0.08)] pt-2">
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
          <div className="text-[10.5px] text-[#9aa0a6]/80" title="Proposed changes by detail level">
            {changedCount} file{changedCount === 1 ? "" : "s"} · {changeSummary}
          </div>
        )}
      </div>

    </div>
    {/* Outside the card: its overflow: hidden would cut the dots in half. */}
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
    </>
  );
}

export default React.memo(CardNode);
