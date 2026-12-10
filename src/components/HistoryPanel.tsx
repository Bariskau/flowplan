import { changeLevel } from "../lib/fileChanges";
import { useMemo } from "react";
import {
  ClockCounterClockwise,
  X,
  ArrowUpRight,
  PlusCircle,
  MinusCircle,
  PencilSimple,
} from "@phosphor-icons/react";
import type { CollabProfile, HistoryChange, HistoryEntry } from "../types";
import Avatar from "./ui/Avatar";

interface HistoryPanelProps {
  entries: HistoryEntry[];
  pageLimit: number;
  selectedEntryId: string | null;
  profile: CollabProfile;
  onSelect: (entryId: string | null) => void;
  onClose: () => void;
  onClear: () => void;
  onCardClick?: (change: HistoryChange, entry: HistoryEntry) => void;
}

const ACTOR_META: Record<string, { variant: string; label: string; avatarSeed: string; monogram?: string }> = {
  ui: { variant: "info", label: "You", avatarSeed: "history-ui" },
  agent: { variant: "info", label: "AI", avatarSeed: "history-agent", monogram: "AI" },
  collab: { variant: "accent", label: "Collaborator", avatarSeed: "history-collab" },
  system: { variant: "default", label: "System", avatarSeed: "history-system", monogram: "SYS" },
};

const SOURCE_LABEL: Record<string, string> = {
  rest: "Direct",
  mcp: "Agent",
  undo: "Undo",
  redo: "Redo",
  system: "System",
};

function actorIdentity(entry: HistoryEntry, profile: CollabProfile) {
  const fallback = ACTOR_META[entry.actor] || ACTOR_META.system;
  const actorId = entry.actorId?.trim();
  const storedAvatarSeed = entry.actorAvatarSeed?.trim();

  if (entry.actor === "ui") {
    const label = actorId && actorId.toLowerCase() !== "desktop" ? actorId : profile.username || fallback.label;
    const isCurrentProfile = !actorId || actorId.toLowerCase() === "desktop" || actorId === profile.username;
    return {
      variant: fallback.variant,
      label,
      avatarSeed: storedAvatarSeed || (isCurrentProfile ? profile.avatarSeed : `history-ui-${label.toLowerCase()}`),
      monogram: undefined,
    };
  }

  if (entry.actor === "collab") {
    const label = actorId || fallback.label;
    return {
      variant: fallback.variant,
      label,
      avatarSeed: storedAvatarSeed || `${fallback.avatarSeed}-${label.toLowerCase()}`,
      monogram: undefined,
    };
  }

  if (actorId) {
    return {
      variant: fallback.variant,
      label: actorId,
      avatarSeed: storedAvatarSeed || `${fallback.avatarSeed}-${actorId.toLowerCase()}`,
      monogram: fallback.monogram,
    };
  }

  return {
    ...fallback,
    avatarSeed: storedAvatarSeed || fallback.avatarSeed,
  };
}

function formatTime(ts: number): string {
  const d = new Date(ts);
  const now = new Date();
  const diffMs = now.getTime() - d.getTime();
  const diffMin = Math.floor(diffMs / 60000);
  if (diffMin < 1) return "just now";
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 7) return `${diffDay}d ago`;
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function formatAbsoluteTime(ts: number): string {
  return new Date(ts).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function resolveCardTitle(change: HistoryChange): string {
  return change.after?.title || change.before?.title || change.title || "Untitled";
}

function formatFieldLabel(field: string): string {
  switch (field) {
    case "title":
      return "Title";
    case "description":
      return "Description";
    case "type":
      return "Type";
    case "repo":
    case "project":
      return "Project";
    case "order":
      return "Order";
    default:
      return field;
  }
}

function changeSummary(change: HistoryChange) {
  const title = resolveCardTitle(change);
  switch (change.kind) {
    case "plan_created":
      return "Plan created";
    case "card_added":
      return `Added ${title}`;
    case "card_removed":
      return `Removed ${title}`;
    case "card_updated":
      if (isDependencyOnlyChange(change)) {
        return `Updated dependencies for ${title}`;
      }
      return `Updated ${title}`;
    default:
      return title;
  }
}

function resolveDependencyLabel(id: string, change: HistoryChange, entry: HistoryEntry): string {
  return (
    entry.snapshot.cards.find((card) => card.id === id)?.title ||
    (change.after?.id === id ? change.after.title : undefined) ||
    (change.before?.id === id ? change.before.title : undefined) ||
    id
  );
}

function ChangeIcon({ change }: { change: HistoryChange }) {
  if (change.kind === "card_added") return <PlusCircle size={13} weight="fill" />;
  if (change.kind === "card_removed") return <MinusCircle size={13} weight="fill" />;
  return <PencilSimple size={13} weight="bold" />;
}

function changeAccent(kind: HistoryChange["kind"]) {
  switch (kind) {
    case "card_added":
      return { tag: "success" as const, text: "text-fp-success", dot: "bg-fp-success/80" };
    case "card_removed":
      return { tag: "danger" as const, text: "text-fp-danger", dot: "bg-fp-danger/80" };
    default:
      return { tag: "default" as const, text: "text-white/70", dot: "bg-white/40" };
  }
}


function isDependencyOnlyChange(change: HistoryChange) {
  return (
    change.kind === "card_updated" &&
    change.changedFields.length === 0 &&
    change.filesAdded.length === 0 &&
    change.filesRemoved.length === 0 &&
    change.fileChangesUpdated.length === 0 &&
    (change.dependenciesAdded.length > 0 || change.dependenciesRemoved.length > 0)
  );
}

/** "api.ts intent → diff", or "api.ts removed" for one updated file. */
function fileChangeLabel(change: HistoryChange, path: string) {
  const name = path.split("/").pop() || path;
  const before = change.before?.fileChanges?.[path];
  const after = change.after?.fileChanges?.[path];
  if (!after) return `${name} removed`;
  const next = changeLevel(after);
  if (!before) return `${name} ${next}`;
  const previous = changeLevel(before);
  return previous === next ? `${name} ${next}` : `${name} ${previous} → ${next}`;
}

function rangeLabel(entries: HistoryEntry[]) {
  if (entries.length === 0) return "No revisions";
  const newest = entries[entries.length - 1]?.revision ?? 0;
  const oldest = entries[0]?.revision ?? 0;
  return `r${newest}-${oldest}`;
}

function Count({ n, sign, className }: { n: number; sign: string; className: string }) {
  if (n <= 0) return null;
  return (
    <span className={`inline-flex items-center gap-0.5 text-[11px] font-semibold tabular-nums ${className}`}>
      {sign}
      {n}
    </span>
  );
}

function ChangeRow({
  change,
  entry,
  onCardClick,
}: {
  change: HistoryChange;
  entry: HistoryEntry;
  onCardClick?: (change: HistoryChange, entry: HistoryEntry) => void;
}) {
  const dependencyOnly = isDependencyOnlyChange(change);
  const interactive = !!(change.after || change.before) && !!onCardClick && !dependencyOnly;
  const accent = changeAccent(change.kind);
  const titleChanged = change.changedFields.includes("title") && change.before?.title && change.after?.title;
  const deps = (ids: string[]) => ids.map((id) => resolveDependencyLabel(id, change, entry)).join(", ");
  const details: { label: string; text: string; tone?: string }[] = [];
  if (titleChanged) details.push({ label: "Title", text: `${change.before?.title} → ${change.after?.title}` });
  if (change.changedFields.includes("description")) details.push({ label: "Description", text: "rewritten" });
  const otherFields = change.changedFields.filter((field) => field !== "title" && field !== "description");
  if (otherFields.length) details.push({ label: "Changed", text: otherFields.map(formatFieldLabel).join(", ") });
  if (change.dependenciesAdded.length) details.push({ label: "Depends on", text: deps(change.dependenciesAdded), tone: "text-[#4ade80]/90" });
  if (change.dependenciesRemoved.length) details.push({ label: "No longer", text: deps(change.dependenciesRemoved), tone: "text-[#f87171]/90" });
  if (change.filesAdded.length) details.push({ label: "Files", text: `+ ${change.filesAdded.map((f) => f.split("/").pop()).join(", ")}` });
  if (change.filesRemoved.length) details.push({ label: "Files", text: `− ${change.filesRemoved.map((f) => f.split("/").pop()).join(", ")}` });
  if (change.fileChangesUpdated.length) {
    const shown = change.fileChangesUpdated.slice(0, 3).map((path) => fileChangeLabel(change, path));
    const extra = change.fileChangesUpdated.length - shown.length;
    details.push({ label: "Changes", text: shown.join(", ") + (extra > 0 ? ` +${extra}` : "") });
  }

  return (
    <button
      type="button"
      onClick={(event) => {
        event.stopPropagation();
        if (interactive) onCardClick?.(change, entry);
      }}
      disabled={!interactive}
      className={`group/change flex w-full items-start gap-2.5 rounded-[14px] border-none bg-transparent px-2.5 py-2 text-left transition-colors ${
        interactive ? "cursor-pointer hover:bg-white/[0.06]" : "cursor-default"
      }`}
    >
      <span className={`mt-[1px] grid h-5 w-5 shrink-0 place-items-center rounded-full bg-white/[0.07] ${accent.text}`}>
        <ChangeIcon change={change} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[12.5px] font-medium leading-snug text-white/88">{changeSummary(change)}</span>
        {details.map((detail, index) => (
          <span key={index} className="mt-0.5 flex gap-1.5 text-[11.5px] leading-relaxed">
            <span className="shrink-0 text-white/35">{detail.label}</span>
            <span className={`min-w-0 ${detail.tone ?? "text-white/60"}`}>{detail.text}</span>
          </span>
        ))}
      </span>
      {interactive && (
        <ArrowUpRight size={12} className="mt-1 shrink-0 text-white/25 transition-colors group-hover/change:text-white/70" />
      )}
    </button>
  );
}

function HistoryPanel({
  entries,
  pageLimit,
  selectedEntryId,
  profile,
  onSelect,
  onClose,
  onClear,
  onCardClick,
}: HistoryPanelProps) {
  const reversed = useMemo(() => [...entries].reverse(), [entries]);
  const visibleRange = useMemo(() => rangeLabel(entries), [entries]);

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-[52px] shrink-0 items-center gap-2 pl-4 pr-2" data-tauri-drag-region="deep" data-titlebar>
        <div className="min-w-0 flex-1">
          <div className="text-[14px] font-semibold tracking-[-0.01em] text-white">History</div>
        </div>
        <span className="text-[11px] tabular-nums text-white/40">
          {entries.length === 0 ? "" : `${visibleRange}${entries.length >= pageLimit ? ` · last ${pageLimit}` : ""}`}
        </span>
        {entries.length > 0 && (
          <button
            type="button"
            onClick={onClear}
            className="h-7 rounded-full border-none bg-transparent px-2.5 text-[12px] font-medium text-white/50 transition-colors hover:bg-white/10 hover:text-white"
          >
            Clear
          </button>
        )}
        <button type="button" className="fp-icon-btn" onClick={onClose} aria-label="Close history" title="Close">
          <X size={15} />
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3" style={{ scrollbarWidth: "none" }}>
        {entries.length === 0 ? (
          <div className="flex flex-col items-center px-6 pt-16 text-center">
            <div className="grid h-11 w-11 place-items-center rounded-[14px] bg-white/[0.07]">
              <ClockCounterClockwise size={20} className="text-white/55" />
            </div>
            <div className="mt-3 text-[13px] font-semibold text-white/85">No history yet</div>
            <div className="mt-1 max-w-[220px] text-[12px] leading-relaxed text-white/45">Your edits and the agent's appear here as one timeline.</div>
          </div>
        ) : (
          <ol className="relative m-0 list-none p-0">
            {/* The timeline's spine, through the avatars */}
            <span aria-hidden className="absolute bottom-5 left-[22px] top-5 w-px bg-white/[0.07]" />
            {reversed.map((entry) => {
              const selected = selectedEntryId === entry.id;
              const actor = actorIdentity(entry, profile);
              const added = entry.changes.filter((change) => change.kind === "card_added").length;
              const removed = entry.changes.filter((change) => change.kind === "card_removed").length;
              const updated = entry.changes.filter((change) => change.kind === "card_updated").length;

              return (
                <li key={entry.id} className="relative">
                  <div
                    role="button"
                    tabIndex={0}
                    aria-expanded={selected}
                    onClick={() => onSelect(selected ? null : entry.id)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        onSelect(selected ? null : entry.id);
                      }
                    }}
                    className={`flex cursor-pointer gap-3 rounded-[18px] px-2.5 py-2.5 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-[#3291ff]/70 ${
                      selected ? "bg-white/[0.06]" : "hover:bg-white/[0.04]"
                    }`}
                  >
                    <span className="relative z-[1] mt-0.5 inline-flex h-6 w-6 shrink-0 self-start rounded-full bg-[#1f2025]" title={actor.label}>
                      {actor.monogram ? (
                        <span className="grid h-6 w-6 place-items-center rounded-full bg-[#0a84ff]/20 text-[8.5px] font-bold tracking-[0.04em] text-[#9ccaff]">
                          {actor.monogram}
                        </span>
                      ) : (
                        <Avatar user={{ username: actor.label, avatarSeed: actor.avatarSeed }} size="sm" className="!h-6 !w-6 !min-h-6 !min-w-6" />
                      )}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="text-[13px] font-medium leading-snug text-white/92">
                        {entry.summary || entry.description || "Updated plan"}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11.5px] text-white/42">
                        <span>{actor.label}</span>
                        <span className="text-white/20">·</span>
                        <span>{SOURCE_LABEL[entry.source] || entry.source}</span>
                        <span className="text-white/20">·</span>
                        <span title={formatAbsoluteTime(entry.timestamp)}>{formatTime(entry.timestamp)}</span>
                        <span className="ml-auto flex items-center gap-2">
                          <Count n={added} sign="+" className="text-[#4ade80]" />
                          <Count n={removed} sign="−" className="text-[#f87171]" />
                          {updated > 0 && <span className="text-[11px] font-medium text-white/50">{updated} edited</span>}
                          <span className="font-mono text-[10.5px] text-white/28">r{entry.revision}</span>
                        </span>
                      </div>
                      {selected && entry.changes.length > 0 && (
                        <div className="-mx-1.5 mt-2 flex flex-col gap-0.5 border-t border-white/[0.07] pt-1.5">
                          {entry.changes.map((change, index) => (
                            <ChangeRow key={`${entry.id}-${index}`} change={change} entry={entry} onCardClick={onCardClick} />
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </div>
    </div>
  );
}

export default HistoryPanel;
