import React, { useState, useCallback } from "react";
import { changeLevel, changeStats, levelSummary, LEVEL_HINT, LEVEL_LABEL, normalizeChangeType } from "../lib/fileChanges";
import {
  Folders,
  X,
  PencilSimple,
  Trash,
  ChatCircleDots,
  Lightning,
  CheckCircle,
  Copy,
  CaretDown,
  CaretRight,
  ArrowUp,
  ArrowElbowDownLeft,
  Command,
} from "@phosphor-icons/react";
import { TC, FB } from "../lib/theme";
import { Md } from "../lib/markdown";
import type { Card, CardRun, Feedback, FileChange, Project } from "../types";
import Button from "./ui/Button";
import IconButton from "./ui/IconButton";
import ClampedMarkdown from "./ui/ClampedMarkdown";
import TypePicker from "./ui/TypePicker";
import SegmentedControl from "./ui/SegmentedControl";
import Avatar from "./ui/Avatar";
import Select from "./ui/Select";
import { STATUS_COPY, relativeTime } from "./RunFlow";
import { IS_MAC } from "../lib/platform";
import { toolIcon, TOOL_LABEL } from "./TerminalPanel";
import DropdownMenu, { DropdownItem } from "./ui/DropdownMenu";
import { awaitsAgent, feedbackThread } from "../lib/feedback";
import { DEPENDENCY_KIND_HINT, DEPENDENCY_KIND_LABEL, dependencyKind, unorderedSameFileCards } from "../lib/dependencies";
import type { DependencyKind, DependencyNote } from "../types";

type FeedbackKind = "question" | "directive" | "issue";

/* ---- Props ---- */
interface DetailDrawerProps {
  card: Card;
  feedbacks: Feedback[];
  planTitle: string;
  planId: string;
  allCards: Card[];
  readOnly?: boolean;
  onClose: () => void;
  /** Keeps the feedback on the card; the agent reads it on its next run. */
  onAddFeedback: (cardId: string, type: string, text: string) => void;
  onDeleteFeedback: (id: string) => void;
  /** Closes feedback, or opens it again. */
  onResolveFeedback?: (id: string, resolved: boolean) => void;
  onFileClick: (path: string, change: FileChange) => void;
  onSelectCard: (id: string) => void;
  onEditCard?: (planId: string, cardId: string, updates: Record<string, any>) => void;
  /** Known projects, to show and pick where the card runs. */
  projects?: Project[];
  /** The plan's project; a card without its own project runs there. */
  planProjectId?: string | null;
  /** The run state line under the title, with its action. */
  runSection?: React.ReactNode;
  /** Saves the feedback and types it into the agent session now (starting
   *  the plan's chat when none is open). Missing where no agent can run. */
  onSendToAgent?: (cardId: string, type: FeedbackKind, text: string) => void;
  /** Sends feedback already on the card to the agent. */
  onResendToAgent?: (feedback: Feedback) => void;
  /** Adds the person's reply to a thread; send also types it into the agent session. True when saved. */
  onReplyFeedback?: (feedback: Feedback, text: string, send: boolean) => Promise<boolean>;
  /** Who answers there, e.g. "Claude Code". */
  chatAgentLabel?: string;
  /** An agent session for this card or plan is open right now. */
  chatLive?: boolean;
}

/* ---- Small pieces ---- */
function SectionLabel({ children, right }: { children: React.ReactNode; right?: React.ReactNode }) {
  return (
    <div className="mb-2 flex min-h-6 items-center gap-2 text-[12px] font-medium text-[#9aa0a6]">
      {children}
      <span className="flex-1" />
      {right}
    </div>
  );
}

function Section({ children, last }: { children: React.ReactNode; last?: boolean }) {
  return <div className={`px-4 py-3.5 ${last ? "" : "border-b border-[rgba(218,220,224,0.08)]"}`}>{children}</div>;
}

function Kbd({ children }: { children: React.ReactNode }) {
  return (
    <span className="inline-flex h-[17px] items-center gap-0.5 rounded-[5px] border border-[rgba(218,220,224,0.18)] px-1 text-[10.5px] font-medium leading-none text-[#bdc1c6]">
      {children}
    </span>
  );
}

/* Drawn, not typed: "↩" turns into an emoji on Linux. */
const ReturnKey = () => <ArrowElbowDownLeft size={10} weight="bold" aria-label="Enter" />;
const ModKey = () => (IS_MAC ? <Command size={10} weight="bold" aria-label="Command" /> : <span>Ctrl</span>);
const MOD_NAME = IS_MAC ? "⌘" : "Ctrl+";

/* ---- Dependencies ---- */
const KIND_ORDER: DependencyKind[] = ["blocks", "informs", "same_file"];
/* Same dash as the canvas line, so the pill reads as a legend. */
const KIND_DASH: Record<DependencyKind, string> = { blocks: "", informs: "1.5 3", same_file: "4 3" };

function KindGlyph({ kind }: { kind: DependencyKind }) {
  return (
    <svg width="16" height="6" viewBox="0 0 16 6" aria-hidden className="shrink-0">
      <line x1="1" y1="3" x2="15" y2="3" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeDasharray={KIND_DASH[kind] || undefined} />
    </svg>
  );
}

function KindPill({ kind, editable, onChange }: { kind: DependencyKind; editable: boolean; onChange: (kind: DependencyKind) => void }) {
  const pill = (
    <span
      className={`inline-flex h-[22px] shrink-0 items-center gap-1.5 rounded-full bg-[rgba(218,220,224,0.07)] px-2 text-[11px] font-medium text-[#bdc1c6] ${editable ? "hover:bg-[rgba(218,220,224,0.12)]" : ""}`}
      title={DEPENDENCY_KIND_HINT[kind]}
    >
      <KindGlyph kind={kind} />
      {DEPENDENCY_KIND_LABEL[kind]}
      {editable && <CaretDown size={9} className="text-[#9aa0a6]" />}
    </span>
  );
  if (!editable) return pill;
  return (
    <DropdownMenu trigger={<button type="button" className="border-none bg-transparent p-0" aria-label={`Kind: ${DEPENDENCY_KIND_LABEL[kind]}`}>{pill}</button>}>
      {KIND_ORDER.map((option) => (
        <DropdownItem
          key={option}
          onClick={() => onChange(option)}
          icon={<KindGlyph kind={option} />}
          label={DEPENDENCY_KIND_LABEL[option]}
          description={DEPENDENCY_KIND_HINT[option]}
          checked={option === kind}
        />
      ))}
    </DropdownMenu>
  );
}

function ReasonText({ reason, editable, onSave }: { reason: string; editable: boolean; onSave: (reason: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(reason);
  if (editing) {
    const commit = () => {
      setEditing(false);
      if (draft.trim() !== reason) onSave(draft.trim());
    };
    return (
      <input
        autoFocus
        value={draft}
        maxLength={200}
        placeholder="What it needs from that card"
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") commit();
          if (event.key === "Escape") {
            setDraft(reason);
            setEditing(false);
          }
        }}
        className="mt-1 h-7 w-full rounded-[8px] border border-[rgba(218,220,224,0.18)] bg-black/20 px-2 text-[12px] text-[#e8eaed] outline-none focus:border-[#9aa0a6]"
      />
    );
  }
  if (!reason && !editable) return null;
  return (
    <button
      type="button"
      disabled={!editable}
      onClick={() => setEditing(true)}
      className={`mt-0.5 block w-full border-none bg-transparent p-0 text-left text-[12px] leading-snug ${reason ? "text-[#9aa0a6]" : "text-[#9aa0a6]/60"} ${editable ? "cursor-text hover:text-[#bdc1c6]" : ""}`}
    >
      {reason || "Add a reason"}
    </button>
  );
}

function DependenciesSection({
  card,
  allCards,
  editable,
  onSelectCard,
  onSave,
}: {
  card: Card;
  allCards: Card[];
  editable: boolean;
  onSelectCard: (id: string) => void;
  onSave: (dependencies: string[], notes: Record<string, DependencyNote>) => void;
}) {
  const byId = new Map(allCards.map((candidate) => [candidate.id, candidate]));
  const usedBy = allCards.filter((candidate) => candidate.dependencies.includes(card.id));
  const clashes = editable ? unorderedSameFileCards(card, allCards) : [];
  if (!card.dependencies.length && !usedBy.length && !clashes.length) return null;
  const notes = card.dependencyNotes ?? {};
  const setNote = (id: string, change: Partial<DependencyNote>) => {
    const current = notes[id] ?? { kind: dependencyKind(card, id) };
    onSave(card.dependencies, { ...notes, [id]: { ...current, ...change } });
  };
  const statusDot = (target: Card | undefined) => {
    const status = target?.run?.status ?? "pending";
    return <span className={`h-[7px] w-[7px] shrink-0 rounded-full ${STATUS_COPY[status]?.dot ?? "bg-white/25"}`} title={STATUS_COPY[status]?.label} />;
  };

  return (
    <Section>
      {card.dependencies.length > 0 && (
        <>
          <SectionLabel>Depends on</SectionLabel>
          <div className="flex flex-col gap-2.5">
            {card.dependencies.map((id) => {
              const target = byId.get(id);
              return (
                <div key={id} className="flex items-start gap-2.5">
                  <KindPill kind={dependencyKind(card, id)} editable={editable} onChange={(kind) => setNote(id, { kind })} />
                  <div className="min-w-0 flex-1 pt-[2px]">
                    <button
                      type="button"
                      onClick={() => target && onSelectCard(id)}
                      className="flex max-w-full items-center gap-1.5 border-none bg-transparent p-0 text-left text-[13px] font-medium text-[#e8eaed] hover:underline"
                    >
                      {statusDot(target)}
                      <span className="truncate">{target?.title ?? "A card that is no longer in the plan"}</span>
                    </button>
                    <ReasonText reason={notes[id]?.reason ?? ""} editable={editable} onSave={(reason) => setNote(id, { reason })} />
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}
      {usedBy.length > 0 && (
        <div className={card.dependencies.length ? "mt-3.5" : ""}>
          <SectionLabel>Needed by</SectionLabel>
          <div className="flex flex-wrap gap-1.5">
            {usedBy.map((other) => (
              <button
                key={other.id}
                type="button"
                onClick={() => onSelectCard(other.id)}
                className="inline-flex h-7 max-w-full items-center gap-1.5 rounded-full border border-[rgba(218,220,224,0.12)] bg-transparent px-2.5 text-[12px] text-[#dadce0] hover:bg-[rgba(218,220,224,0.06)]"
              >
                {statusDot(other)}
                <span className="truncate">{other.title}</span>
              </button>
            ))}
          </div>
        </div>
      )}
      {clashes.map(({ card: other, path }) => (
        <div key={other.id} className="mt-3 flex items-center gap-2.5 rounded-[12px] bg-[rgba(218,220,224,0.05)] px-3 py-2.5">
          <div className="min-w-0 flex-1 text-[12px] leading-snug text-[#bdc1c6]">
            <span className="text-[#e8eaed]">{other.title}</span> also changes <span className="font-mono text-[11.5px]">{path.split("/").pop()}</span>, with no order between them.
          </div>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => onSave([...card.dependencies, other.id], { ...notes, [other.id]: { kind: "same_file", reason: `both change ${path}` } })}
            title={`Run this card after "${other.title}"`}
          >
            Run after it
          </Button>
        </div>
      ))}
    </Section>
  );
}

/* ---- Changes list ---- */
const CHANGE_MARK: Record<string, { letter: string; label: string }> = {
  create: { letter: "A", label: "New file" },
  edit: { letter: "M", label: "Edited" },
  delete: { letter: "D", label: "Deleted" },
  rename: { letter: "R", label: "Renamed" },
};

function ChangesSection({ card, onFileClick }: { card: Card; onFileClick: (path: string, change: FileChange) => void }) {
  const changes = card.fileChanges ?? {};
  const changed = Object.keys(changes).sort();
  const referenced = card.files.filter((path) => !changes[path]);
  if (changed.length === 0 && referenced.length === 0) return null;
  return (
    <Section>
      <SectionLabel right={changed.length > 0 && <span className="text-[11px] font-normal text-[#9aa0a6]/80">{levelSummary(changes)}</span>}>
        Changes{changed.length > 0 ? ` · ${changed.length}` : ""}
      </SectionLabel>
      {changed.length > 0 && (
        <div className="-mx-2 flex flex-col">
          {changed.map((path) => {
            const change = changes[path];
            const mark = CHANGE_MARK[normalizeChangeType(change.changeType)];
            const level = changeLevel(change);
            const stats = changeStats(change);
            const slash = path.lastIndexOf("/");
            return (
              <button
                key={path}
                type="button"
                onClick={() => onFileClick(path, change)}
                className="flex w-full flex-col gap-0.5 rounded-xl border-none bg-transparent px-2 py-1.5 text-left transition-colors hover:bg-[rgba(218,220,224,0.05)]"
              >
                <span className="flex w-full items-center gap-2.5">
                  <span
                    className="grid h-[18px] w-[18px] shrink-0 place-items-center rounded-[6px] bg-[rgba(218,220,224,0.08)] font-mono text-[10px] font-semibold text-[#bdc1c6]"
                    title={mark.label}
                  >
                    {mark.letter}
                  </span>
                  <span className="min-w-0 flex-1 truncate font-mono text-[12px]" title={path}>
                    <span className="text-[#9aa0a6]">{slash >= 0 ? path.slice(0, slash + 1) : ""}</span>
                    <span className="text-[#f1f3f4]">{slash >= 0 ? path.slice(slash + 1) : path}</span>
                  </span>
                  {stats && (stats.added > 0 || stats.removed > 0) && (
                    <span className="shrink-0 font-mono text-[10.5px] text-[#9aa0a6]">
                      +{stats.added} −{stats.removed}
                    </span>
                  )}
                  <span className="shrink-0 text-[11px] font-medium text-[#9aa0a6]" title={LEVEL_HINT[level]}>
                    {LEVEL_LABEL[level]}
                  </span>
                </span>
                {change.summary && (
                  <span className="line-clamp-2 pl-7 text-[12px] leading-snug text-[#bdc1c6]/85">{change.summary}</span>
                )}
              </button>
            );
          })}
        </div>
      )}
      {referenced.length > 0 && (
        <div className={changed.length ? "mt-2.5" : ""}>
          <div className="mb-1 text-[11px] text-[#9aa0a6]">Reads</div>
          <div className="flex flex-wrap gap-1">
            {referenced.map((path) => (
              <span
                key={path}
                title={path}
                className="max-w-[220px] truncate rounded-md bg-[rgba(218,220,224,0.06)] px-1.5 py-0.5 font-mono text-[11px] text-[#bdc1c6]"
              >
                {path.split("/").pop() || path}
              </span>
            ))}
          </div>
        </div>
      )}
    </Section>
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

/* ---- Feedback ---- */
type FeedbackState = { label: string; dot: string; text: string };

function feedbackState(fb: Feedback): FeedbackState {
  if (fb.resolved) return { label: "Resolved", dot: "bg-[#0bd972]", text: "text-[#9aa0a6]" };
  const thread = feedbackThread(fb);
  if (thread.length && !awaitsAgent(fb)) return { label: "Answered", dot: "bg-[#0bd972]", text: "text-[#7ee2ad]" };
  if (thread.length) {
    return fb.sentToAgent
      ? { label: "Reply sent to the agent", dot: "bg-[#60a5fa]", text: "text-[#93c5fd]" }
      : { label: "Reply · the agent reads it on its next run", dot: "bg-[#9aa0a6]", text: "text-[#9aa0a6]" };
  }
  if (fb.read) return { label: "Seen by the agent", dot: "bg-[#0bd972]", text: "text-[#7ee2ad]" };
  if (fb.sentToAgent) return { label: "Sent to the agent", dot: "bg-[#60a5fa]", text: "text-[#93c5fd]" };
  if (fb.type === "issue") return { label: "Open issue · the agent hasn't read it", dot: "bg-[#f84563]", text: "text-[#ff8a9b]" };
  return { label: "Note · the agent hasn't read it", dot: "bg-[#9aa0a6]", text: "text-[#9aa0a6]" };
}

function LinkButton({ children, onClick }: { children: React.ReactNode; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="border-none bg-transparent p-0 text-[12px] font-medium text-[#bdc1c6] transition-colors hover:text-[#f1f3f4]"
    >
      {children}
    </button>
  );
}

function ReplyBox({ canSend, onCancel, onSubmit }: { canSend: boolean; onCancel: () => void; onSubmit: (text: string, send: boolean) => void }) {
  const [text, setText] = useState("");
  const empty = !text.trim();
  const submit = (send: boolean) => {
    if (!empty) onSubmit(text.trim(), send && canSend);
  };
  return (
    <div className="mt-2 rounded-[12px] border border-[rgba(218,220,224,0.14)] bg-black/15 p-2">
      <textarea
        autoFocus
        rows={2}
        value={text}
        placeholder="Reply…"
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") onCancel();
          if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
          event.preventDefault();
          submit(event.metaKey || event.ctrlKey);
        }}
        className="block w-full resize-none border-none bg-transparent px-1 text-[12.5px] leading-[19px] text-[#e8eaed] outline-none placeholder:text-[#9aa0a6]"
      />
      <div className="mt-1 flex items-center justify-end gap-1.5">
        <Button variant="ghost" size="sm" onClick={onCancel}>
          Cancel
        </Button>
        <Button variant={canSend ? "ghost" : "accent"} size="sm" onClick={() => submit(false)} disabled={empty} title="Keep it on the card (Enter)">
          Save
        </Button>
        {canSend && (
          <Button variant="accent" size="sm" onClick={() => submit(true)} disabled={empty} title={`Send to the agent now (${MOD_NAME}Enter)`}>
            <ArrowUp size={12} weight="bold" /> Send
          </Button>
        )}
      </div>
    </div>
  );
}

function FeedbackRow({
  fb,
  agentLabel,
  readOnly,
  onDelete,
  onResolve,
  onResend,
  onReply,
}: {
  fb: Feedback;
  agentLabel: string;
  readOnly?: boolean;
  onDelete: (id: string) => void;
  onResolve?: (id: string, resolved: boolean) => void;
  onResend?: (fb: Feedback) => void;
  onReply?: (fb: Feedback, text: string, send: boolean) => Promise<boolean>;
}) {
  const state = feedbackState(fb);
  const settled = fb.resolved;
  const canResend = !readOnly && onResend && !fb.resolved && !fb.read && awaitsAgent(fb);
  const [replying, setReplying] = useState(false);
  const thread = feedbackThread(fb);
  return (
    <div className={`group flex gap-2.5 py-2.5 ${settled ? "opacity-70" : ""}`}>
      <Avatar
        user={{ username: fb.ownerUsername || "You", avatarSeed: fb.ownerAvatarSeed || `feedback-${fb.id}` }}
        size="sm"
        className="mt-px shrink-0"
      />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5 text-[12px]">
          <span className="truncate font-semibold text-[#f1f3f4]">{fb.ownerUsername || "You"}</span>
          <span className="shrink-0 text-[#9aa0a6]">
            · {FB[fb.type]?.label.toLowerCase() ?? fb.type} · {relativeTime(fb.timestamp)}
          </span>
          <span className="flex-1" />
          {!readOnly && (
            <IconButton
              variant="danger"
              size="sm"
              icon={<Trash size={12} />}
              label="Delete feedback"
              onClick={() => onDelete(fb.id)}
              className="opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
            />
          )}
        </div>
        <p className="mt-0.5 select-text whitespace-pre-wrap text-[13px] leading-[20px] text-[#dadce0]">{fb.text}</p>
        {thread.map((message, index) => (
          <div
            key={`${message.timestamp}-${index}`}
            className={`mt-2 border-l-2 pl-2.5 ${message.author === "agent" ? "border-[rgba(218,220,224,0.14)]" : "border-[rgba(218,220,224,0.32)]"}`}
          >
            <div className="text-[11.5px] font-medium text-[#9aa0a6]">
              {message.author === "agent" ? agentLabel : fb.ownerUsername || "You"}
              {index > 0 && <span className="font-normal"> · {relativeTime(message.timestamp)}</span>}
            </div>
            <div className={`select-text text-[12.5px] leading-[19px] ${message.author === "agent" ? "text-[#bdc1c6]" : "text-[#dadce0]"}`}>
              {message.author === "agent" ? (
                <Md text={message.text} fontSize={12.5} color="#bdc1c6" lineHeight={1.55} />
              ) : (
                <p className="whitespace-pre-wrap">{message.text}</p>
              )}
            </div>
          </div>
        ))}
        {replying && onReply && (
          <ReplyBox
            canSend={!!onResend}
            onCancel={() => setReplying(false)}
            onSubmit={async (text, send) => {
              if (await onReply(fb, text, send)) setReplying(false);
            }}
          />
        )}
        <div className="mt-1.5 flex items-center gap-1.5 text-[11.5px]">
          <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${state.dot}`} />
          <span className={`min-w-0 truncate ${state.text}`}>{state.label}</span>
          <span className="flex-1" />
          {canResend && <LinkButton onClick={() => onResend!(fb)}>Send to agent</LinkButton>}
          {!readOnly && onReply && thread.length > 0 && !replying && <LinkButton onClick={() => setReplying(true)}>Reply</LinkButton>}
          {!readOnly && onResolve && (
            <LinkButton onClick={() => onResolve(fb.id, !fb.resolved)}>{fb.resolved ? "Reopen" : "Resolve"}</LinkButton>
          )}
        </div>
      </div>
    </div>
  );
}

function FeedbackSection({
  feedbacks,
  agentLabel,
  readOnly,
  onDelete,
  onResolve,
  onResend,
  onReply,
}: {
  feedbacks: Feedback[];
  agentLabel: string;
  readOnly?: boolean;
  onDelete: (id: string) => void;
  onResolve?: (id: string, resolved: boolean) => void;
  onResend?: (fb: Feedback) => void;
  onReply?: (fb: Feedback, text: string, send: boolean) => Promise<boolean>;
}) {
  const [showResolved, setShowResolved] = useState(false);
  const newestFirst = [...feedbacks].sort((a, b) => b.timestamp - a.timestamp);
  const open = newestFirst.filter((fb) => !fb.resolved);
  const resolved = newestFirst.filter((fb) => fb.resolved);
  const row = (fb: Feedback) => (
    <FeedbackRow
      key={fb.id}
      fb={fb}
      agentLabel={agentLabel}
      readOnly={readOnly}
      onDelete={onDelete}
      onResolve={onResolve}
      onResend={onResend}
      onReply={onReply}
    />
  );
  return (
    <Section>
      <SectionLabel right={open.length > 0 && <span className="text-[11px] font-normal">{open.length} open</span>}>
        Feedback{feedbacks.length > 0 ? ` · ${feedbacks.length}` : ""}
      </SectionLabel>
      {feedbacks.length === 0 ? (
        <div className="text-[12.5px] leading-[19px] text-[#9aa0a6]">
          Nothing yet. Ask the agent something or give it a direction from the box below.
        </div>
      ) : (
        <>
          <div className="-mt-1 divide-y divide-[rgba(218,220,224,0.06)]">{open.map(row)}</div>
          {open.length === 0 && <div className="text-[12.5px] text-[#9aa0a6]">All feedback is resolved.</div>}
          {resolved.length > 0 && (
            <div className="mt-1">
              <button
                type="button"
                onClick={() => setShowResolved((value) => !value)}
                aria-expanded={showResolved}
                className="-ml-1 flex items-center gap-1.5 rounded-lg border-none bg-transparent px-1 py-1 text-[12px] font-medium text-[#bdc1c6] transition-colors hover:text-[#f1f3f4]"
              >
                {showResolved ? <CaretDown size={11} /> : <CaretRight size={11} />}
                {resolved.length} resolved
                {!showResolved && <span className="font-normal text-[#9aa0a6]">· last {relativeTime(resolved[0].timestamp)}</span>}
              </button>
              {showResolved && <div className="divide-y divide-[rgba(218,220,224,0.06)]">{resolved.map(row)}</div>}
            </div>
          )}
        </>
      )}
    </Section>
  );
}

/* ---- Runs ---- */
const RUN_DOT: Record<string, string> = {
  running: "bg-[#60a5fa]",
  done: "bg-[#0bd972]",
  failed: "bg-[#f84563]",
  needs_review: "bg-[#f7c95c]",
  skipped: "bg-[#9aa0a6]",
  stopped: "bg-[#9aa0a6]",
  pending: "bg-[#9aa0a6]",
};

function RunRow({ run, last, latest }: { run: CardRun; last: boolean; latest: boolean }) {
  const when = run.finishedAt ?? run.startedAt;
  return (
    <div className="flex gap-3">
      <div className="flex flex-col items-center">
        <span className={`mt-[5px] h-[9px] w-[9px] shrink-0 rounded-full ${RUN_DOT[run.status] ?? RUN_DOT.pending} ${run.status === "running" ? "fp-busy-dot" : ""}`} />
        {!last && <span className="mt-1 w-px flex-1 bg-[rgba(218,220,224,0.12)]" />}
      </div>
      <div className="min-w-0 flex-1 pb-3.5">
        <div className="flex flex-wrap items-center gap-x-1 text-[12.5px]">
          <span className="font-medium text-[#f1f3f4]">{STATUS_COPY[run.status]?.label ?? run.status}</span>
          {run.tool && (
            <span className="inline-flex items-center gap-1 text-[#9aa0a6]">
              · {toolIcon(run.tool, 11)} {TOOL_LABEL[run.tool]}
            </span>
          )}
          {run.status === "failed" && run.exitCode != null && run.exitCode !== 0 && <span className="text-[#9aa0a6]">· exit {run.exitCode}</span>}
          {when && <span className="text-[#9aa0a6]">· {relativeTime(when)}</span>}
        </div>
        {run.summary && (
          <div className="mt-1 select-text">
            <ClampedMarkdown text={run.summary} lines={latest ? 4 : 2} fontSize={12.5} color="#bdc1c6" />
          </div>
        )}
      </div>
    </div>
  );
}

function RunsSection({ card }: { card: Card }) {
  const [showAll, setShowAll] = useState(false);
  const runs: CardRun[] = [
    ...(card.run && (card.run.status !== "pending" || card.run.startedAt) ? [card.run] : []),
    ...(card.runHistory ?? []),
  ];
  if (runs.length === 0) return null;
  const shown = showAll ? runs : runs.slice(0, 2);
  const hidden = runs.length - shown.length;
  return (
    <Section last>
      <SectionLabel>Runs · {runs.length}</SectionLabel>
      <div>
        {shown.map((run, index) => (
          <RunRow
            key={`${run.startedAt ?? "x"}-${index}`}
            run={run}
            latest={index === 0}
            last={index === shown.length - 1}
          />
        ))}
      </div>
      {hidden > 0 && (
        <button
          type="button"
          onClick={() => setShowAll(true)}
          className="-ml-1 flex items-center gap-1.5 rounded-lg border-none bg-transparent px-1 py-0.5 text-[12px] font-medium text-[#bdc1c6] hover:text-[#f1f3f4]"
        >
          <CaretRight size={11} />
          {hidden} earlier run{hidden === 1 ? "" : "s"}
        </button>
      )}
    </Section>
  );
}

/* ---- Composer: ask, direct or report, to the card or the agent ---- */
const KINDS: { id: FeedbackKind; label: string }[] = [
  { id: "question", label: "Question" },
  { id: "directive", label: "Directive" },
  { id: "issue", label: "Issue" },
];

function Composer({
  onSave,
  onSendToAgent,
  agentLabel,
  chatLive,
}: {
  onSave: (type: FeedbackKind, text: string) => void;
  onSendToAgent?: (type: FeedbackKind, text: string) => void;
  agentLabel: string;
  chatLive?: boolean;
}) {
  const [kind, setKind] = useState<FeedbackKind>("question");
  const [text, setText] = useState("");
  const empty = !text.trim();

  const save = () => {
    if (empty) return;
    onSave(kind, text.trim());
    setText("");
  };
  const send = () => {
    if (empty) return;
    if (!onSendToAgent) return save();
    onSendToAgent(kind, text.trim());
    setText("");
  };

  const placeholder =
    kind === "question" ? "Ask the agent about this card…" : kind === "directive" ? "Tell the agent how to do it…" : "Describe what's wrong…";

  return (
    <div className="shrink-0 border-t border-[rgba(218,220,224,0.08)] px-3 pb-3 pt-2.5">
      <div className="rounded-2xl border border-[rgba(218,220,224,0.1)] bg-[rgba(39,41,42,0.72)] px-3 pb-2 pt-2.5 transition-[border-color,box-shadow] focus-within:border-[#f1f3f4] focus-within:shadow-[inset_0_0_0_1px_#f1f3f4]">
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={placeholder}
          aria-label="Feedback for the agent"
          rows={2}
          className="max-h-40 min-h-[44px] w-full resize-none border-none bg-transparent text-[13px] leading-[20px] text-[#f1f3f4] outline-none [field-sizing:content] placeholder:text-[#9aa0a6]"
          onKeyDown={(e) => {
            // Enter saves, as in any chat box; ⌘Enter goes to the agent;
            // Shift+Enter is a new line.
            if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
            e.preventDefault();
            if (e.metaKey || e.ctrlKey) send();
            else save();
          }}
        />
        <div className="mt-1.5 flex items-center gap-1">
          <div role="radiogroup" aria-label="Kind" className="flex gap-0.5">
            {KINDS.map((option) => (
              <button
                key={option.id}
                type="button"
                role="radio"
                aria-checked={kind === option.id}
                onClick={() => setKind(option.id)}
                className={`h-6 rounded-full border-none px-2.5 text-[11.5px] font-medium transition-colors ${
                  kind === option.id ? "bg-[#3c4043] text-[#f1f3f4]" : "bg-transparent text-[#bdc1c6] hover:bg-[rgba(218,220,224,0.06)]"
                }`}
              >
                {option.label}
              </button>
            ))}
          </div>
          <span className="flex-1" />
          <Button variant={onSendToAgent ? "ghost" : "accent"} size="sm" onClick={save} disabled={empty} title="Keep it on the card (Enter)">
            Save
          </Button>
          {onSendToAgent && (
            <Button
              variant="accent"
              size="sm"
              icon={<ArrowUp size={12} weight="bold" />}
              onClick={send}
              disabled={empty}
              title={`Send to ${agentLabel} now (${MOD_NAME}Enter)`}
            >
              Send to agent
            </Button>
          )}
        </div>
      </div>
      <div className="mt-1.5 flex items-center gap-1.5 px-1 text-[11px] text-[#9aa0a6]">
        {onSendToAgent ? (
          <>
            <span className={`h-1.5 w-1.5 rounded-full ${chatLive ? "bg-[#0bd972]" : "bg-[#9aa0a6]/60"}`} />
            <span className="truncate">{chatLive ? `${agentLabel} is open` : `Opens a chat with ${agentLabel}`}</span>
            <span className="flex-1" />
            <Kbd>
              <ReturnKey />
            </Kbd>{" "}
            save{" "}
            <Kbd>
              <ModKey />
              <ReturnKey />
            </Kbd>{" "}
            agent
          </>
        ) : (
          <span>
            <Kbd>
              <ReturnKey />
            </Kbd>{" "}
            saves it on the card · the agent reads it on its next run
          </span>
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
  onResolveFeedback,
  onFileClick,
  onEditCard,
  allCards,
  onSelectCard,
  projects = [],
  planProjectId = null,
  runSection,
  onSendToAgent,
  onResendToAgent,
  onReplyFeedback,
  chatAgentLabel = "the agent",
  chatLive,
}: DetailDrawerProps) {
  const [editing, setEditing] = useState(false);
  const [editTitle, setEditTitle] = useState(card.title);
  const [editDesc, setEditDesc] = useState(card.description);
  const [editType, setEditType] = useState(card.type);
  const [editProjectId, setEditProjectId] = useState(card.projectId ?? "");
  const [editFiles, setEditFiles] = useState(card.files.join("\n"));
  const [editDeps, setEditDeps] = useState<string[]>(card.dependencies);
  const [descPreview, setDescPreview] = useState(false);

  const planProject = projects.find((project) => project.id === planProjectId) ?? null;
  const cardProject = card.projectId ? projects.find((project) => project.id === card.projectId) ?? null : planProject;
  const tc = TC[card.type] || { l: card.type, c: "#10b981", bg: "rgba(16,185,129,0.10)" };

  const startEdit = useCallback(() => {
    setEditTitle(card.title);
    setEditDesc(card.description);
    setEditType(card.type);
    setEditProjectId(card.projectId ?? "");
    setEditFiles(card.files.join("\n"));
    setEditDeps([...card.dependencies]);
    setEditing(true);
  }, [card]);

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

  const cancelEdit = useCallback(() => setEditing(false), []);

  return (
    <div className="relative flex h-full w-full flex-col overflow-hidden bg-transparent">
      {/* ---- Header ---- */}
      <div className="shrink-0 border-b border-[rgba(218,220,224,0.08)] px-4 pb-3 pt-3" data-tauri-drag-region="deep" data-titlebar>
        <div className="flex h-8 items-center gap-2">
          <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.5px] text-[#9aa0a6]">
            <span style={{ color: tc.c }}>{typeIcon(editing ? editType : card.type)}</span>
            {TC[editing ? editType : card.type]?.l ?? card.type}
          </span>
          {planTitle && <span className="min-w-0 truncate text-[11.5px] text-[#9aa0a6]/70">· {planTitle}</span>}
          <span className="flex-1" />
          {editing ? (
            <>
              <Button variant="ghost" size="sm" onClick={cancelEdit}>
                Cancel
              </Button>
              <Button variant="accent" size="sm" icon={<CheckCircle size={12} weight="bold" />} onClick={saveEdit}>
                Save
              </Button>
            </>
          ) : (
            !readOnly &&
            onEditCard && (
              <IconButton variant="ghost" size="md" icon={<PencilSimple size={14} />} label="Edit card" onClick={startEdit} />
            )
          )}
          <IconButton variant="ghost" size="md" icon={<X size={14} />} label="Close" onClick={onClose} />
        </div>
        {!editing && <div className="mt-1 select-text text-[17px] font-semibold leading-[23px] text-[#f1f3f4]">{card.title}</div>}
      </div>

      {runSection}

      {/* ---- Scrollable content ---- */}
      <div className="flex-1 overflow-y-auto" style={{ scrollbarWidth: "none" }}>
        {editing ? (
          <div className="flex flex-col gap-4 border-b border-[rgba(218,220,224,0.08)] px-4 py-4">
            <div>
              <label className="fp-label">Title</label>
              <input value={editTitle} onChange={(e) => setEditTitle(e.target.value)} className="fp-input" autoFocus />
            </div>
            <div>
              <label className="fp-label">Type</label>
              <TypePicker value={editType} onChange={(type) => setEditType(type as Card["type"])} />
            </div>
            <div>
              <div className="mb-1.5 flex items-center justify-between">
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
                    <Md text={editDesc} fontSize={13} color="#dadce0" lineHeight={1.65} />
                  ) : (
                    <span className="text-[12px] italic text-[#9aa0a6]">Nothing to preview</span>
                  )}
                </div>
              ) : (
                <textarea
                  value={editDesc}
                  onChange={(e) => setEditDesc(e.target.value)}
                  rows={6}
                  placeholder="Description (markdown supported)"
                  className="fp-input resize-y leading-relaxed"
                />
              )}
            </div>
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
              <div className="mt-1 text-[11.5px] leading-relaxed text-[#9aa0a6]">
                Pick another project only for multi-repo plans. Open new folders from the sidebar.
              </div>
            </div>
            <div>
              <label className="fp-label">
                Files <span className="font-normal opacity-60">(one per line)</span>
              </label>
              <textarea
                value={editFiles}
                onChange={(e) => setEditFiles(e.target.value)}
                rows={4}
                placeholder="src/main.ts&#10;src/utils.ts"
                className="fp-input resize-y font-mono text-[12px] leading-relaxed"
              />
            </div>
          </div>
        ) : (
          <>
            <Section>
              <SectionLabel>Description</SectionLabel>
              <div className="cursor-text select-text">
                <ClampedMarkdown
                  key={card.id}
                  text={card.description || "*No description*"}
                  lines={7}
                  fontSize={13}
                  color="#dadce0"
                  lineHeight={1.62}
                />
              </div>
            </Section>
            <Section>
              <SectionLabel>Runs in{card.projectId ? "" : " · plan's project"}</SectionLabel>
              {cardProject ? (
                <div className="group flex items-center gap-2" title={cardProject.path}>
                  <Folders size={14} className="shrink-0 text-[#9aa0a6]" />
                  <span className="shrink-0 text-[13px] font-medium text-[#f1f3f4]">{cardProject.name}</span>
                  <span className="min-w-0 flex-1 truncate text-left font-mono text-[11.5px] text-[#9aa0a6] [direction:rtl]">
                    {cardProject.path}
                  </span>
                  <IconButton
                    variant="ghost"
                    size="sm"
                    icon={<Copy size={12} />}
                    label="Copy folder path"
                    onClick={() => navigator.clipboard.writeText(cardProject.path)}
                    className="opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
                  />
                </div>
              ) : (
                <div className="text-[12.5px] text-[#9aa0a6]">
                  {card.projectId ? "A project that is not on this machine." : "No project yet. Choose the plan's folder from the toolbar."}
                </div>
              )}
            </Section>
            <DependenciesSection
              card={card}
              allCards={allCards}
              editable={!readOnly && !!onEditCard}
              onSelectCard={onSelectCard}
              onSave={(dependencies, dependencyNotes) => onEditCard?.(planId, card.id, { dependencies, dependencyNotes })}
            />
            <ChangesSection card={card} onFileClick={onFileClick} />
          </>
        )}

        <FeedbackSection
          feedbacks={feedbacks}
          agentLabel={chatAgentLabel}
          readOnly={readOnly}
          onDelete={onDeleteFeedback}
          onResolve={onResolveFeedback}
          onResend={onResendToAgent}
          onReply={onReplyFeedback}
        />
        <RunsSection card={card} />
      </div>

      {!readOnly && (
        <Composer
          onSave={(type, text) => onAddFeedback(card.id, type, text)}
          onSendToAgent={onSendToAgent ? (type, text) => onSendToAgent(card.id, type, text) : undefined}
          agentLabel={chatAgentLabel}
          chatLive={chatLive}
        />
      )}
    </div>
  );
}

export default React.memo(DetailDrawer);
