import React, { useState, useCallback, useRef } from "react";
import { changeLevel, changeStats, levelSummary, LEVEL_HINT, LEVEL_LABEL, normalizeChangeType } from "../lib/fileChanges";
import {
  Folders,
  X,
  PencilSimple,
  Trash,
  PaperPlaneTilt,
  ChatCircleDots,
  Lightning,
  Warning,
  CheckCircle,
  Copy,
  ChatCircleText,
} from "@phosphor-icons/react";
import { TC, FB } from "../lib/theme";
import { Md } from "../lib/markdown";
import type { Card, Feedback, FileChange, Project } from "../types";
import Button from "./ui/Button";
import IconButton from "./ui/IconButton";
import Chip, { type ChipVariant } from "./ui/Chip";
import SegmentedControl from "./ui/SegmentedControl";
import { TYPE_CHIP, TYPE_GRADIENT } from "../lib/cardTypes";
import Avatar from "./ui/Avatar";
import Select from "./ui/Select";

/* ---- Props ---- */
interface DetailDrawerProps {
  card: Card;
  feedbacks: Feedback[];
  planTitle: string;
  planId: string;
  allCards: Card[];
  readOnly?: boolean;
  onClose: () => void;
  onAddFeedback: (cardId: string, type: string, text: string) => void;
  onDeleteFeedback: (id: string) => void;
  onFileClick: (path: string, change: FileChange) => void;
  onSelectCard: (id: string) => void;
  onEditCard?: (planId: string, cardId: string, updates: Record<string, any>) => void;
  /** Known projects, to show and pick where the card runs. */
  projects?: Project[];
  /** The plan's project; a card without its own project runs there. */
  planProjectId?: string | null;
  /** Run status and actions, shown above the card's content. */
  runSection?: React.ReactNode;
  /** Sends the feedback text to the plan's agent chat instead of saving it. */
  onAskChat?: (cardId: string, type: "question" | "directive" | "issue", text: string) => void;
  /** Who answers there, e.g. "Claude Code". */
  chatAgentLabel?: string;
}

/* ---- Changes list ---- */
const CHANGE_MARK: Record<string, { letter: string; className: string; label: string }> = {
  create: { letter: "A", className: "text-fp-success bg-fp-success/10", label: "New file" },
  edit: { letter: "M", className: "text-fp-warning bg-fp-warning/10", label: "Edited" },
  delete: { letter: "D", className: "text-fp-danger bg-fp-danger/10", label: "Deleted" },
  rename: { letter: "R", className: "text-fp-purple bg-fp-purple/10", label: "Renamed" },
};

const LEVEL_PILL: Record<string, string> = {
  intent: "text-white/45 ring-white/12",
  snippet: "text-[#93c5fd] ring-[#60a5fa]/25",
  diff: "text-fp-accent ring-fp-accent/25",
  full: "text-fp-success ring-fp-success/25",
};

function ChangesSection({ card, onFileClick }: { card: Card; onFileClick: (path: string, change: FileChange) => void }) {
  const changes = card.fileChanges ?? {};
  const changed = Object.keys(changes).sort();
  const referenced = card.files.filter((path) => !changes[path]);
  return (
    <div className="p-3 border-b border-fp-border">
      <div className="mb-2 flex items-baseline gap-2">
        <span className="text-[10px] font-mono uppercase tracking-wider text-fp-dim">Changes</span>
        {changed.length > 0 && <span className="text-[10.5px] text-white/30">{levelSummary(changes)}</span>}
      </div>
      {changed.length > 0 ? (
        <div className="flex flex-col gap-1">
          {changed.map((path) => {
            const change = changes[path];
            const type = normalizeChangeType(change.changeType);
            const mark = CHANGE_MARK[type];
            const level = changeLevel(change);
            const stats = changeStats(change);
            const slash = path.lastIndexOf("/");
            return (
              <button
                key={path}
                type="button"
                onClick={() => onFileClick(path, change)}
                className="group flex w-full flex-col gap-0.5 rounded-xl border border-transparent bg-transparent px-2 py-1.5 text-left transition-colors hover:border-white/[0.06] hover:bg-white/[0.03]"
              >
                <span className="flex w-full items-center gap-2">
                  <span
                    className={`flex h-[16px] w-[16px] shrink-0 items-center justify-center rounded-[5px] font-mono text-[9.5px] font-bold ${mark.className}`}
                    title={mark.label}
                  >
                    {mark.letter}
                  </span>
                  <span className="min-w-0 flex-1 truncate font-mono text-[11.5px]" title={path}>
                    <span className="text-white/35">{slash >= 0 ? path.slice(0, slash + 1) : ""}</span>
                    <span className="text-white/85">{slash >= 0 ? path.slice(slash + 1) : path}</span>
                  </span>
                  {stats && (stats.added > 0 || stats.removed > 0) && (
                    <span className="shrink-0 font-mono text-[10px]">
                      <span className="text-fp-success">+{stats.added}</span>{" "}
                      <span className="text-fp-danger">−{stats.removed}</span>
                    </span>
                  )}
                  <span
                    className={`shrink-0 rounded-full px-1.5 py-[1px] text-[9.5px] font-medium ring-1 ring-inset ${LEVEL_PILL[level]} ${level === "intent" ? "ring-dashed" : ""}`}
                    title={LEVEL_HINT[level]}
                  >
                    {LEVEL_LABEL[level]}
                  </span>
                </span>
                {change.summary && (
                  <span className="pl-6 text-[11.5px] leading-snug text-white/50 line-clamp-2">{change.summary}</span>
                )}
              </button>
            );
          })}
        </div>
      ) : (
        referenced.length === 0 && <div className="text-xs text-fp-dim italic">No files</div>
      )}
      {referenced.length > 0 && (
        <div className={changed.length ? "mt-2.5" : ""}>
          <div className="mb-1 text-[10.5px] text-white/30">Reads</div>
          <div className="flex flex-wrap gap-1">
            {referenced.map((path) => (
              <span
                key={path}
                title={path}
                className="max-w-[220px] truncate rounded-md bg-white/[0.035] px-1.5 py-0.5 font-mono text-[10.5px] text-white/50"
              >
                {path.split("/").pop() || path}
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/* ---- Type icon helper ---- */
export function typeIcon(type: string) {
  const props = { size: 12, weight: "regular" as const };
  switch (type) {
    case "research":
      return <ChatCircleDots {...props} />;
    case "planning":
      return <Folders {...props} />;
    case "create":
      return <Lightning {...props} />;
    case "edit":
      return <PencilSimple {...props} />;
    case "test":
      return <CheckCircle {...props} />;
    default:
      return null;
  }
}

/* ---- Change type → Chip variant ---- */
/* ---- Feedback Protocol card colors ---- */
const FB_CARD: Record<string, { gradientFrom: string; gradientTo: string; color: string }> = {
  question: { gradientFrom: "rgba(66,133,244,0.03)", gradientTo: "rgba(66,133,244,0.015)", color: "#4285f4" },
  directive: { gradientFrom: "rgba(251,188,4,0.03)", gradientTo: "rgba(251,188,4,0.015)", color: "#fbbc04" },
  issue: { gradientFrom: "rgba(234,67,53,0.03)", gradientTo: "rgba(234,67,53,0.015)", color: "#ea4335" },
};

/* ---- Feedback type → Chip variant ---- */
const FB_CHIP: Record<string, ChipVariant> = {
  question: "info",
  directive: "warning",
  issue: "danger",
};

/* ---- FeedbackItem sub-component (Protocol-style card) ---- */
function FeedbackItem({
  fb,
  onDelete,
  readOnly,
}: {
  fb: Feedback;
  onDelete: (id: string) => void;
  readOnly?: boolean;
}) {
  const [hovered, setHovered] = useState(false);
  const glowRef = useRef<HTMLDivElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);

  const style = FB[fb.type] || FB.question;
  const fc = FB_CARD[fb.type] || FB_CARD.question;
  const isAnswered = fb.type === "question" && fb.answer;
  const isAcknowledged = fb.type !== "question" && fb.read;

  const handleMouseMove = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const mask = `radial-gradient(180px at ${x}px ${y}px, white, transparent)`;
    if (glowRef.current) glowRef.current.style.maskImage = mask;
    if (overlayRef.current) overlayRef.current.style.maskImage = mask;
  }, []);

  const fbIcon =
    fb.type === "question" ? (
      <ChatCircleDots size={11} weight="bold" />
    ) : fb.type === "directive" ? (
      <Lightning size={11} weight="bold" />
    ) : (
      <Warning size={11} weight="bold" />
    );

  return (
    <div
      className="group relative flex rounded-2xl mb-2.5"
      onMouseMove={handleMouseMove}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      {/* ── Effects layer ── */}
      <div className="pointer-events-none">
        <div
          ref={glowRef}
          className="absolute inset-0 rounded-2xl opacity-0 transition duration-300 group-hover:opacity-100"
          style={{
            background: `linear-gradient(to right, ${fc.gradientFrom}, ${fc.gradientTo})`,
            maskImage: "radial-gradient(180px at 0px 0px, white, transparent)",
          }}
        />
      </div>

      {/* Ring border — type-colored on hover */}
      <div
        className="absolute inset-0 rounded-2xl transition duration-300 pointer-events-none"
        style={{ boxShadow: `inset 0 0 0 1px ${hovered ? fc.color + "22" : "rgba(255,255,255,0.1)"}` }}
      />

      {/* ── Content ── */}
      <div className="relative rounded-2xl px-3.5 py-3 w-full">
        {/* Header */}
        <div className="flex items-center gap-2 mb-1.5">
          {/* Type chip */}
          <Chip variant={FB_CHIP[fb.type] || "default"} size="xs" icon={fbIcon}>
            {style.label}
          </Chip>

          {/* Status */}
          <span
            className={`text-[9px] font-medium inline-flex items-center gap-1 ${isAnswered || isAcknowledged ? "text-fp-success" : "text-fp-dim"}`}
          >
            <span
              className={`w-1 h-1 rounded-full inline-block ${isAnswered || isAcknowledged ? "bg-fp-success" : "bg-fp-dim/40"}`}
            />
            {fb.type === "question" ? (isAnswered ? "Answered" : "Pending") : isAcknowledged ? "Ack" : "Pending"}
          </span>

          <span className="flex-1" />

          {!readOnly && (
            <IconButton
              variant="danger"
              size="sm"
              icon={<Trash size={11} weight="bold" />}
              label="Delete feedback"
              onClick={() => onDelete(fb.id)}
              className={`transition-opacity duration-150 ${hovered ? "opacity-100" : "opacity-0"}`}
            />
          )}
        </div>

        <div className="mb-2 flex items-center gap-2 text-[10px] text-white/40">
          <Avatar
            user={{
              username: fb.ownerUsername || "FlowPlan",
              avatarSeed: fb.ownerAvatarSeed || `feedback-${fb.id}`,
            }}
            size="sm"
          />
          <span className="font-medium text-white/56">{fb.ownerUsername || "Unknown user"}</span>
        </div>

        {/* Text */}
        <p className="text-[12px] text-zinc-400 leading-relaxed">{fb.text}</p>

        {/* Answer section */}
        {isAnswered && (
          <div className="mt-2 pt-2 border-t border-white/[0.06]">
            <div className="text-[9px] font-semibold mb-1 uppercase tracking-wider text-fp-success inline-flex items-center gap-1">
              <CheckCircle size={9} weight="bold" />
              Answer
            </div>
            <p className="text-[11px] text-fp-dim leading-relaxed">{fb.answer}</p>
          </div>
        )}
      </div>
    </div>
  );
}

/* ---- Main DetailDrawer ---- */
function DetailDrawer({
  card,
  feedbacks,
  planTitle,
  planId,
  readOnly,
  onClose,
  onAddFeedback,
  onDeleteFeedback,
  onFileClick,
  onEditCard,
  projects = [],
  planProjectId = null,
  runSection,
  onAskChat,
  chatAgentLabel,
}: DetailDrawerProps) {
  const [editing, setEditing] = useState(false);
  const [editTitle, setEditTitle] = useState(card.title);
  const [editDesc, setEditDesc] = useState(card.description);
  const [editType, setEditType] = useState(card.type);
  const [editProjectId, setEditProjectId] = useState(card.projectId ?? "");
  const [editFiles, setEditFiles] = useState(card.files.join("\n"));
  const [editDeps, setEditDeps] = useState<string[]>(card.dependencies);

  const [descPreview, setDescPreview] = useState(false);
  const [fbTab, setFbTab] = useState<"question" | "directive" | "issue">("question");
  const [fbText, setFbText] = useState("");

  const planProject = projects.find((project) => project.id === planProjectId) ?? null;
  const cardProject = card.projectId
    ? projects.find((project) => project.id === card.projectId) ?? null
    : planProject;

  const tc = TC[card.type] || { l: card.type, c: "#10b981", bg: "rgba(16,185,129,0.10)" };

  /* Start editing */
  const startEdit = useCallback(() => {
    setEditTitle(card.title);
    setEditDesc(card.description);
    setEditType(card.type);
    setEditProjectId(card.projectId ?? "");
    setEditFiles(card.files.join("\n"));
    setEditDeps([...card.dependencies]);
    setEditing(true);
  }, [card]);

  /* Save edits */
  const saveEdit = useCallback(() => {
    if (!onEditCard) return;
    const files = editFiles
      .split("\n")
      .map((f) => f.trim())
      .filter(Boolean);
    onEditCard(planId, card.id, {
      title: editTitle,
      description: editDesc,
      type: editType,
      projectId: editProjectId,
      files,
      dependencies: editDeps,
    });
    setEditing(false);
  }, [onEditCard, planId, card.id, editTitle, editDesc, editType, editProjectId, editFiles, editDeps]);

  /* Cancel editing */
  const cancelEdit = useCallback(() => setEditing(false), []);

  /* Add feedback */
  const handleAddFeedback = useCallback(() => {
    if (!fbText.trim()) return;
    onAddFeedback(card.id, fbTab, fbText.trim());
    setFbText("");
  }, [onAddFeedback, card.id, fbTab, fbText]);

  const handleAskChat = useCallback(() => {
    if (!fbText.trim() || !onAskChat) return;
    onAskChat(card.id, fbTab, fbText.trim());
    setFbText("");
  }, [onAskChat, card.id, fbTab, fbText]);

  const activeType = editing ? editType : card.type;

  return (
    <div className="h-full w-full flex flex-col bg-transparent overflow-hidden relative">
      {/* Type gradient tint */}
      <div
        className="absolute inset-0 pointer-events-none transition-all duration-500 ease-out blur-2xl"
        style={{ background: TYPE_GRADIENT[activeType] || TYPE_GRADIENT.edit }}
      />
      {/* ---- Header ---- */}
      <div className="p-3 flex items-center gap-2 border-b border-fp-border shrink-0">
        <Chip variant={TYPE_CHIP[card.type] || "default"} size="sm" icon={typeIcon(card.type)}>
          {tc.l}
        </Chip>

        <div className="min-w-0 flex-1">
          {planTitle && (
            <div className="text-[9px] uppercase tracking-[0.14em] text-white/28 font-medium mb-0.5 truncate">
              {planTitle}
            </div>
          )}
          <div className="text-[13px] font-semibold text-fp-text truncate">{card.title}</div>
        </div>

        {/* Edit button */}
        {!readOnly && onEditCard && !editing && (
          <IconButton
            variant="secondary"
            size="sm"
            icon={<PencilSimple size={12} weight="bold" />}
            label="Edit card"
            onClick={startEdit}
          />
        )}

        {/* Close button */}
        <IconButton variant="ghost" size="sm" icon={<X size={12} weight="bold" />} label="Close" onClick={onClose} />
      </div>

      {/* ---- Scrollable content ---- */}
      <div className="flex-1 overflow-y-auto" style={{ scrollbarWidth: "none" }}>
        {!editing && runSection}
        {editing ? (
          /* ======== EDIT MODE — modal-style form ======== */
          <div className="p-4 flex flex-col gap-4">
            {/* Title */}
            <div>
              <label className="fp-label">Title</label>
              <input value={editTitle} onChange={(e) => setEditTitle(e.target.value)} className="fp-input" />
            </div>

            {/* Type — Chip selector */}
            <div>
              <label className="fp-label">Type</label>
              <div className="flex flex-wrap gap-1.5">
                {Object.entries(TC).map(([k, v]) => (
                  <Chip
                    key={k}
                    variant={TYPE_CHIP[k] || "default"}
                    size="sm"
                    icon={typeIcon(k)}
                    onClick={() => setEditType(k as Card["type"])}
                    className={`!normal-case ${editType !== k ? "opacity-40" : ""}`}
                  >
                    {v.l}
                  </Chip>
                ))}
              </div>
            </div>

            {/* Description */}
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="fp-label !mb-0">Description</label>
                <SegmentedControl
                  value={descPreview ? "preview" : "edit"}
                  onChange={(value) => setDescPreview(value === "preview")}
                  options={[
                    { id: "edit", label: "Edit" },
                    { id: "preview", label: "Preview" },
                  ]}
                />
              </div>
              {descPreview ? (
                <div className="fp-input min-h-[100px] overflow-y-auto">
                  {editDesc.trim() ? (
                    <Md text={editDesc} fontSize={13} color="rgba(255,255,255,0.55)" lineHeight={1.7} />
                  ) : (
                    <span className="text-fp-dim text-xs italic">Nothing to preview</span>
                  )}
                </div>
              ) : (
                <textarea
                  value={editDesc}
                  onChange={(e) => setEditDesc(e.target.value)}
                  rows={6}
                  placeholder="Description (markdown supported)"
                  className="fp-input resize-y text-xs leading-relaxed"
                />
              )}
            </div>

            {/* Project */}
            <div>
              <label className="fp-label">Runs in</label>
              <Select
                aria-label="Runs in"
                value={editProjectId}
                onChange={setEditProjectId}
                options={[
                  { value: "", label: planProject ? `Plan's project · ${planProject.name}` : "Plan's project (none yet)", description: planProject?.path },
                  ...projects
                    .filter((project) => project.id !== planProjectId)
                    .map((project) => ({ value: project.id, label: project.name, description: project.path })),
                ]}
              />
              <div className="mt-1 text-[11px] text-fp-dim leading-relaxed">
                Pick another project only for multi-repo plans. Open new folders from the sidebar.
              </div>
            </div>

            {/* Files */}
            <div>
              <label className="fp-label">
                Files <span className="normal-case font-normal opacity-60">(one per line)</span>
              </label>
              <textarea
                value={editFiles}
                onChange={(e) => setEditFiles(e.target.value)}
                rows={4}
                placeholder="src/main.ts&#10;src/utils.ts"
                className="fp-input resize-y font-mono text-xs leading-relaxed"
              />
            </div>
          </div>
        ) : (
          /* ======== VIEW MODE ======== */
          <>
            {/* Description */}
            <div className="p-3 border-b border-fp-border">
              <div className="text-[10px] font-mono uppercase tracking-wider text-fp-dim mb-1.5">Description</div>
              <div className="text-[13px] select-text cursor-text">
                <Md
                  text={card.description || "*No description*"}
                  fontSize={13}
                  color="rgba(255,255,255,0.55)"
                  lineHeight={1.7}
                />
              </div>
            </div>

            {/* Project */}
            <div className="p-3 border-b border-fp-border">
              <div className="text-[10px] font-mono uppercase tracking-wider text-fp-dim mb-1.5">
                Runs in{card.projectId ? "" : " · plan's project"}
              </div>
              {cardProject ? (
                <div
                  className="flex items-center gap-2 py-2 px-3 rounded-xl bg-white/[0.03] border border-white/[0.06]"
                  title={cardProject.path}
                >
                  <Folders size={14} className="text-white/30 shrink-0" />
                  <span className="text-[13px] text-white/70 shrink-0">{cardProject.name}</span>
                  <span className="text-[12px] font-mono text-white/35 flex-1 overflow-hidden text-ellipsis whitespace-nowrap [direction:rtl] text-left">
                    {cardProject.path}
                  </span>
                  <button
                    onClick={() => navigator.clipboard.writeText(cardProject.path)}
                    aria-label="Copy folder path"
                    className="shrink-0 text-white/20 hover:text-white/50 transition-colors bg-transparent border-none cursor-pointer p-0"
                  >
                    <Copy size={13} />
                  </button>
                </div>
              ) : card.projectId ? (
                <div className="text-xs text-fp-dim italic">A project that is not on this machine</div>
              ) : (
                <div className="text-xs text-fp-dim italic">
                  No project yet. Choose the plan's folder from the toolbar.
                </div>
              )}
            </div>

            {/* Changes */}
            <ChangesSection card={card} onFileClick={onFileClick} />

            {/* Feedback Section */}
            <div className="p-3">
              <div className="text-[10px] font-mono uppercase tracking-wider text-fp-dim mb-2">
                Feedback
                {feedbacks.length > 0 && <span className="ml-1.5 text-fp-dim/50">({feedbacks.length})</span>}
              </div>

              {feedbacks.length > 0 && (
                <div className="mb-3">
                  {feedbacks.map((fb) => (
                    <FeedbackItem key={fb.id} fb={fb} onDelete={onDeleteFeedback} readOnly={readOnly} />
                  ))}
                </div>
              )}

              {!readOnly && (
                <div className="rounded-2xl bg-white/[0.03] border border-white/[0.06] overflow-hidden">
                  {/* Tab selector */}
                  <div className="flex gap-1 p-1.5">
                    {(["question", "directive", "issue"] as const).map((type) => {
                      const active = fbTab === type;
                      const icon =
                        type === "question" ? (
                          <ChatCircleDots size={13} />
                        ) : type === "directive" ? (
                          <Lightning size={13} />
                        ) : (
                          <Warning size={13} />
                        );
                      return (
                        <button
                          key={type}
                          onClick={() => setFbTab(type)}
                          className={`flex-1 flex items-center justify-center gap-1.5 py-1.5 rounded-xl text-[12px] font-medium border-none cursor-pointer transition-all duration-150
                            ${
                              active
                                ? "bg-white/[0.06] text-white/80"
                                : "bg-transparent text-white/30 hover:text-white/50 hover:bg-white/[0.03]"
                            }`}
                        >
                          {icon}
                          <span className="mt-px">{FB[type].label}</span>
                        </button>
                      );
                    })}
                  </div>

                  {/* Input area */}
                  <div className="px-3 pb-3">
                    <textarea
                      value={fbText}
                      onChange={(e) => setFbText(e.target.value)}
                      placeholder={`Add a ${fbTab}...`}
                      rows={2}
                      className="w-full bg-transparent border-none outline-none resize-none text-[13px] text-white/70 leading-relaxed placeholder:text-white/20"
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                          e.preventDefault();
                          if (onAskChat && !e.shiftKey) handleAskChat();
                          else handleAddFeedback();
                        }
                      }}
                    />
                    <div className="mt-1 flex items-center gap-1.5">
                      <span className="mr-auto text-[10.5px] text-white/25">
                        {onAskChat ? "⌘↩ ask · ⇧⌘↩ save" : "⌘↩ to save"}
                      </span>
                      <button
                        type="button"
                        onClick={handleAddFeedback}
                        disabled={!fbText.trim()}
                        title="Keep it on the card for the agent to pick up later"
                        className="flex h-7 items-center gap-1.5 rounded-full border-none bg-transparent px-2.5 text-[12px] font-medium text-white/55 transition-colors enabled:hover:bg-white/[0.07] enabled:hover:text-white/85 disabled:cursor-not-allowed disabled:text-white/15"
                      >
                        <PaperPlaneTilt size={12} />
                        {onAskChat ? "Save" : "Send"}
                      </button>
                      {onAskChat && (
                        <button
                          type="button"
                          onClick={handleAskChat}
                          disabled={!fbText.trim()}
                          title={`Send it to the plan's chat${chatAgentLabel ? ` with ${chatAgentLabel}` : ""} now`}
                          className="flex h-7 items-center gap-1.5 rounded-full border-none bg-[#8b6cff] px-3 text-[12px] font-semibold text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.18)] transition-colors enabled:hover:bg-[#9a7dff] disabled:cursor-not-allowed disabled:bg-white/[0.06] disabled:text-white/20 disabled:shadow-none"
                        >
                          <ChatCircleText size={12} weight="fill" />
                          Ask the chat
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>
          </>
        )}
      </div>

      {/* ---- Edit mode: sticky footer ---- */}
      {editing && (
        <div className="px-4 py-3 shrink-0 border-t border-fp-border flex flex-col gap-2">
          <Button
            variant="secondary"
            size="md"
            icon={<CheckCircle size={12} weight="bold" />}
            onClick={saveEdit}
            className="w-full"
          >
            Save changes
          </Button>
          <Button variant="ghost" size="md" onClick={cancelEdit} className="w-full">
            Cancel
          </Button>
        </div>
      )}
    </div>
  );
}

export default React.memo(DetailDrawer);
