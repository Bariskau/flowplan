import { diffLines } from "diff";
import type { ChangeLevel, FileChange, Hunk } from "../types";

/** Same rule as the Rust side: derived from what the change contains. */
export function changeLevel(change: FileChange): ChangeLevel {
  const hunks = change.hunks ?? [];
  if (change.content || change.changeType === "delete") return "full";
  if (hunks.length && hunks.every((hunk) => hunk.before != null)) return "diff";
  if (hunks.length) return "snippet";
  return "intent";
}

export const LEVEL_LABEL: Record<ChangeLevel, string> = {
  intent: "Intent",
  snippet: "Snippet",
  diff: "Diff",
  full: "Full",
};

export const LEVEL_HINT: Record<ChangeLevel, string> = {
  intent: "Described in words only; no code yet",
  snippet: "Code snippets without the exact text they replace",
  diff: "Exact before/after edits",
  full: "The whole proposed file",
};

export function normalizeChangeType(raw: string): "create" | "edit" | "delete" | "rename" {
  const value = raw.trim().toLowerCase();
  if (["create", "created", "add", "added", "new"].includes(value)) return "create";
  if (["delete", "deleted", "remove", "removed"].includes(value)) return "delete";
  if (["rename", "renamed", "move", "moved"].includes(value)) return "rename";
  return "edit";
}

function countLines(text: string) {
  if (!text) return 0;
  return text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
}

/** Added and removed line counts, from what the change itself contains. */
export function changeStats(change: FileChange, current?: string | null): { added: number; removed: number } | null {
  const type = normalizeChangeType(change.changeType);
  if (type === "delete") return current ? { added: 0, removed: countLines(current) } : null;
  if (change.content) {
    if (type === "create" || current == null) return { added: countLines(change.content), removed: 0 };
    return statsBetween(current, change.content);
  }
  const hunks = change.hunks ?? [];
  if (!hunks.length) return null;
  return hunks.reduce(
    (total, hunk) => {
      const stats = hunk.before != null ? statsBetween(hunk.before, hunk.after) : { added: countLines(hunk.after), removed: 0 };
      return { added: total.added + stats.added, removed: total.removed + stats.removed };
    },
    { added: 0, removed: 0 },
  );
}

export function statsBetween(before: string, after: string) {
  let added = 0;
  let removed = 0;
  for (const part of diffLines(before, after)) {
    if (part.added) added += part.count ?? 0;
    else if (part.removed) removed += part.count ?? 0;
  }
  return { added, removed };
}

export interface DiffRow {
  kind: "context" | "added" | "removed" | "gap";
  text: string;
  oldLine?: number;
  newLine?: number;
}

/** Unified diff rows with context; long unchanged runs fold into a gap. */
export function diffRows(before: string, after: string, context = 3): DiffRow[] {
  const rows: DiffRow[] = [];
  let oldLine = 1;
  let newLine = 1;
  const parts = diffLines(before, after);
  parts.forEach((part, index) => {
    const lines = part.value.replace(/\n$/, "").split("\n");
    if (part.added) {
      for (const text of lines) rows.push({ kind: "added", text, newLine: newLine++ });
    } else if (part.removed) {
      for (const text of lines) rows.push({ kind: "removed", text, oldLine: oldLine++ });
    } else {
      const first = index === 0;
      const last = index === parts.length - 1;
      const keepHead = first ? 0 : context;
      const keepTail = last ? 0 : context;
      if (lines.length > keepHead + keepTail + 1) {
        for (const text of lines.slice(0, keepHead)) rows.push({ kind: "context", text, oldLine: oldLine++, newLine: newLine++ });
        const hidden = lines.length - keepHead - keepTail;
        rows.push({ kind: "gap", text: `${hidden} unchanged line${hidden === 1 ? "" : "s"}` });
        oldLine += hidden;
        newLine += hidden;
        for (const text of lines.slice(lines.length - keepTail))
          rows.push({ kind: "context", text, oldLine: oldLine++, newLine: newLine++ });
      } else {
        for (const text of lines) rows.push({ kind: "context", text, oldLine: oldLine++, newLine: newLine++ });
      }
    }
  });
  return rows;
}

/** Rows for one hunk on its own (no file on disk to place it in). */
export function hunkRows(hunk: Hunk): DiffRow[] {
  if (hunk.before != null) return diffRows(hunk.before, hunk.after, 2);
  return hunk.after.replace(/\n$/, "").split("\n").map((text) => ({ kind: "added" as const, text }));
}

/** Short summary for a card, e.g. "3 files · 1 diff · 2 intent". */
export function levelSummary(changes: Record<string, FileChange> | undefined) {
  const entries = Object.values(changes ?? {});
  if (!entries.length) return "";
  const counts: Partial<Record<ChangeLevel, number>> = {};
  for (const change of entries) {
    const level = changeLevel(change);
    counts[level] = (counts[level] ?? 0) + 1;
  }
  const parts = (["full", "diff", "snippet", "intent"] as ChangeLevel[])
    .filter((level) => counts[level])
    .map((level) => `${counts[level]} ${level}`);
  return parts.join(" · ");
}
