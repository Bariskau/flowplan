import { useEffect, useCallback, useState, useMemo, useRef } from "react";
import { X, Copy, Check, FileCode, FloppyDisk, Warning, ChatCircleText, ArrowRight } from "@phosphor-icons/react";
import type { FileChange, ResolvedChange } from "../types";
import { highlight } from "../lib/highlight";
import * as api from "../lib/api";
import {
  changeLevel,
  changeStats,
  diffRows,
  hunkRows,
  LEVEL_HINT,
  LEVEL_LABEL,
  normalizeChangeType,
  type DiffRow,
} from "../lib/fileChanges";
import Button from "./ui/Button";
import IconButton from "./ui/IconButton";

interface CodeViewerProps {
  path: string;
  change: FileChange;
  planId?: string;
  cardId?: string;
  onClose: () => void;
  onSave?: (path: string, content: string) => void | Promise<void>;
  /** Opens a directive asking the agent to write this file's code. */
  onAskForCode?: (path: string, change: FileChange) => void;
}

const TYPE_STYLE: Record<string, { className: string; label: string }> = {
  create: { className: "text-fp-success bg-fp-success-dim", label: "CREATE" },
  edit: { className: "text-fp-warning bg-fp-warning-dim", label: "EDIT" },
  delete: { className: "text-fp-danger bg-fp-danger-dim", label: "DELETE" },
  rename: { className: "text-fp-purple bg-fp-purple-dim", label: "RENAME" },
};

const LEVEL_STYLE: Record<string, string> = {
  intent: "text-white/55 ring-white/15 border-dashed",
  snippet: "text-[#93c5fd] ring-[#60a5fa]/30",
  diff: "text-fp-accent ring-fp-accent/30",
  full: "text-fp-success ring-fp-success/30",
};

type Tab = "diff" | "proposed" | "current";

function DiffTable({ rows, language }: { rows: DiffRow[]; language?: string }) {
  const highlighted = useMemo(
    () => rows.map((row) => (row.kind === "gap" ? "" : highlight(row.text || " ", language || undefined))),
    [rows, language],
  );
  return (
    <div className="min-w-full font-mono text-[12.5px] leading-[22px]">
      {rows.map((row, index) =>
        row.kind === "gap" ? (
          <div key={index} className="flex items-center gap-2 border-y border-white/[0.04] bg-white/[0.02] px-3 py-0.5 text-[11px] text-white/30">
            ⋯ {row.text}
          </div>
        ) : (
          <div
            key={index}
            className={`flex ${
              row.kind === "added" ? "bg-fp-success/[0.09]" : row.kind === "removed" ? "bg-fp-danger/[0.09]" : ""
            }`}
          >
            <span className="w-11 shrink-0 select-none pr-2 text-right text-white/20">{row.oldLine ?? ""}</span>
            <span className="w-11 shrink-0 select-none pr-2 text-right text-white/20">{row.newLine ?? ""}</span>
            <span
              className={`w-5 shrink-0 select-none text-center ${
                row.kind === "added" ? "text-fp-success" : row.kind === "removed" ? "text-fp-danger" : "text-white/15"
              }`}
            >
              {row.kind === "added" ? "+" : row.kind === "removed" ? "−" : ""}
            </span>
            <code
              className="whitespace-pre-wrap break-words pr-4 text-fp-text"
              dangerouslySetInnerHTML={{ __html: highlighted[index] }}
            />
          </div>
        ),
      )}
    </div>
  );
}

function ReadOnlyCode({ text, language }: { text: string; language?: string }) {
  const html = useMemo(() => highlight(text, language || undefined), [text, language]);
  const lines = text.split("\n").length;
  return (
    <div className="flex font-mono text-[12.5px] leading-[22px]">
      <div className="w-12 shrink-0 select-none border-r border-white/[0.04] bg-fp-surface py-3 pr-2 text-right text-white/20">
        {Array.from({ length: lines }, (_, index) => (
          <div key={index}>{index + 1}</div>
        ))}
      </div>
      <pre className="m-0 flex-1 whitespace-pre-wrap break-words px-4 py-3 text-fp-text">
        <code dangerouslySetInnerHTML={{ __html: html + "\n" }} />
      </pre>
    </div>
  );
}

/* ============================================================
   ChangeViewer — a proposed file change at any detail level
   ============================================================ */
function CodeViewer({ path, change, planId, cardId, onClose, onSave, onAskForCode }: CodeViewerProps) {
  const level = changeLevel(change);
  const type = normalizeChangeType(change.changeType);
  const [baseline, setBaseline] = useState(change.content);
  const [content, setContent] = useState(change.content);
  const [copied, setCopied] = useState(false);
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [resolved, setResolved] = useState<ResolvedChange | null>(null);
  const [loading, setLoading] = useState(!!planId && !!cardId);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const saveTimeoutRef = useRef<ReturnType<typeof setTimeout>>();

  const dirty = content !== baseline;

  useEffect(() => {
    setBaseline(change.content);
    setContent(change.content);
  }, [path, change.content]);

  useEffect(() => {
    if (!planId || !cardId) return;
    let alive = true;
    setLoading(true);
    api
      .resolveFileChange(planId, cardId, path)
      .then((result) => alive && setResolved(result))
      .catch(() => alive && setResolved(null))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [planId, cardId, path, change]);

  const current = resolved?.exists ? resolved.current ?? null : null;

  // What the file will look like, when it can be known.
  const proposedFile = useMemo(() => {
    if (type === "delete") return "";
    if (content) return content;
    return resolved?.patched ?? null;
  }, [content, resolved, type]);

  const diff = useMemo<DiffRow[] | null>(() => {
    if (proposedFile != null && (current != null || type === "create")) {
      return diffRows(current ?? "", proposedFile);
    }
    if (type === "delete" && current != null) return diffRows(current, "");
    return null;
  }, [current, proposedFile, type]);

  const hasHunks = (change.hunks ?? []).length > 0;
  const tabs: Tab[] = [];
  if (diff || hasHunks) tabs.push("diff");
  if (level === "full" && type !== "delete") tabs.push("proposed");
  if (current != null) tabs.push("current");
  const [tab, setTab] = useState<Tab>("diff");
  const activeTab: Tab | null = tabs.includes(tab) ? tab : tabs[0] ?? null;

  const stats = changeStats({ ...change, content }, current);

  const handleSave = useCallback(async () => {
    if (!onSave || !dirty || saving) return;
    setSaving(true);
    try {
      await onSave(path, content);
      setBaseline(content);
      setSaved(true);
      if (saveTimeoutRef.current) clearTimeout(saveTimeoutRef.current);
      saveTimeoutRef.current = setTimeout(() => setSaved(false), 1500);
    } catch {
      setSaved(false);
    } finally {
      setSaving(false);
    }
  }, [onSave, path, content, dirty, saving]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
      if ((event.metaKey || event.ctrlKey) && event.key === "s" && onSave) {
        event.preventDefault();
        void handleSave();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, onSave, handleSave]);

  useEffect(
    () => () => {
      if (saveTimeoutRef.current) clearTimeout(saveTimeoutRef.current);
    },
    [],
  );

  const highlightedEditor = useMemo(() => highlight(content, change.language || undefined), [content, change.language]);

  const copyText = activeTab === "current" ? current ?? "" : proposedFile ?? (change.hunks ?? []).map((hunk) => hunk.after).join("\n\n");
  const handleCopy = () => {
    void navigator.clipboard.writeText(copyText).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    });
  };

  const typeStyle = TYPE_STYLE[type] ?? TYPE_STYLE.edit;

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-[1000] flex items-center justify-center bg-black/30 backdrop-blur-sm animate-modal-overlay"
    >
      <div
        onClick={(event) => event.stopPropagation()}
        className="relative flex h-[76vh] max-h-[860px] min-h-[360px] w-[88%] max-w-[940px] flex-col overflow-hidden rounded-2xl border border-white/[0.08] bg-[rgba(30,31,34,0.97)] shadow-[0_24px_64px_rgba(0,0,0,0.45)] animate-modal-in"
        role="dialog"
        aria-label={`Change to ${path}`}
      >
        {/* ---- Header ---- */}
        <div className="flex shrink-0 items-center gap-2 border-b border-white/[0.06] px-3.5 py-2.5">
          <FileCode size={14} className="shrink-0 text-fp-dim" />
          <span className={`shrink-0 rounded-fp-sm px-1.5 py-[3px] font-mono text-[9px] font-bold leading-none tracking-[0.06em] ${typeStyle.className}`}>
            {typeStyle.label}
          </span>
          <span className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap font-mono text-[11.5px] text-fp-muted" title={path}>
            {change.oldPath && type === "rename" ? (
              <>
                {change.oldPath} <ArrowRight size={9} className="inline" /> {path}
              </>
            ) : (
              path
            )}
          </span>
          <span
            className={`shrink-0 rounded-full border border-transparent px-1.5 py-[2px] text-[9.5px] font-medium ring-1 ring-inset ${LEVEL_STYLE[level]}`}
            title={LEVEL_HINT[level]}
          >
            {LEVEL_LABEL[level]}
          </span>
          {stats && (stats.added > 0 || stats.removed > 0) && (
            <span className="shrink-0 font-mono text-[10.5px]">
              <span className="text-fp-success">+{stats.added}</span>{" "}
              <span className="text-fp-danger">−{stats.removed}</span>
            </span>
          )}
          <div className="ml-auto flex shrink-0 items-center gap-1.5">
            {onSave && activeTab === "proposed" && (dirty || saved) && (
              <Button
                variant={saved ? "success" : "glassy"}
                size="sm"
                icon={saved ? <Check size={11} weight="bold" /> : <FloppyDisk size={11} weight="bold" />}
                onClick={() => void handleSave()}
                disabled={saved || saving}
              >
                {saved ? "Saved" : saving ? "Saving…" : "Save"}
              </Button>
            )}
            {level !== "intent" && (
              <Button variant={copied ? "accent" : "ghost"} size="sm" icon={copied ? <Check size={11} weight="bold" /> : <Copy size={11} />} onClick={handleCopy}>
                {copied ? "Copied" : "Copy"}
              </Button>
            )}
            <IconButton variant="ghost" size="sm" icon={<X size={12} />} label="Close (Esc)" onClick={onClose} />
          </div>
        </div>

        {/* ---- Summary ---- */}
        {(change.summary || change.rationale || resolved?.drifted) && (
          <div className="flex shrink-0 flex-col gap-1.5 border-b border-white/[0.05] px-4 py-2.5">
            {change.summary && <div className="text-[12.5px] leading-relaxed text-white/80">{change.summary}</div>}
            {change.rationale && <div className="text-[11.5px] leading-relaxed text-white/45">{change.rationale}</div>}
            {resolved?.drifted && (
              <div className="flex items-center gap-1.5 text-[11px] text-[#f7c95c]">
                <Warning size={11} weight="bold" />
                The file changed on disk after this was planned; the diff may not apply cleanly.
              </div>
            )}
          </div>
        )}

        {/* ---- Tabs ---- */}
        {tabs.length > 1 && (
          <div className="flex shrink-0 gap-1 border-b border-white/[0.05] px-3 py-1.5" role="tablist">
            {tabs.map((candidate) => (
              <button
                key={candidate}
                type="button"
                role="tab"
                aria-selected={candidate === activeTab}
                onClick={() => setTab(candidate)}
                className={`rounded-lg border-none px-2.5 py-1 text-[11.5px] transition-colors ${
                  candidate === activeTab ? "bg-white/[0.08] text-white/90" : "bg-transparent text-white/45 hover:bg-white/[0.04] hover:text-white/75"
                }`}
              >
                {candidate === "diff" ? "Diff" : candidate === "proposed" ? "Proposed file" : "Current file"}
              </button>
            ))}
          </div>
        )}

        {/* ---- Body ---- */}
        <div className="relative min-h-0 flex-1 overflow-hidden bg-fp-bg">
          {loading && !activeTab && <div className="p-6 text-[12px] text-white/35">Reading the file…</div>}

          {!loading && !activeTab && (
            <div className="flex h-full flex-col items-center justify-center gap-3 px-8 text-center">
              <div className="text-[13px] text-white/70">No code yet</div>
              <div className="max-w-[420px] text-[12px] leading-relaxed text-white/40">
                The agent described this change in words. Ask it to write the code; it shows up here as a diff once it
                does.
              </div>
              {onAskForCode && (
                <Button variant="accent" size="md" icon={<ChatCircleText size={12} />} onClick={() => onAskForCode(path, change)}>
                  Ask agent for code
                </Button>
              )}
            </div>
          )}

          {activeTab === "diff" && (
            <div className="h-full overflow-auto py-2">
              {diff ? (
                diff.length ? (
                  <DiffTable rows={diff} language={change.language} />
                ) : (
                  <div className="p-6 text-[12px] text-white/40">No differences from the file on disk.</div>
                )
              ) : (
                <div className="flex flex-col gap-3 px-3">
                  {resolved?.unavailable && (
                    <div className="px-1 pt-1 text-[11px] text-white/35">Not compared with disk: {resolved.unavailable}</div>
                  )}
                  {(change.hunks ?? []).map((hunk, index) => {
                    const location = resolved?.hunks[index];
                    return (
                      <div key={index} className="overflow-hidden rounded-xl border border-white/[0.06]">
                        <div className="flex items-center gap-2 border-b border-white/[0.05] bg-white/[0.025] px-3 py-1.5 text-[11px] text-white/45">
                          <span className="font-mono">{hunk.anchor || (hunk.startLine ? `line ${hunk.startLine}` : `edit ${index + 1}`)}</span>
                          {location?.line && <span className="text-white/30">· line {location.line} on disk</span>}
                          {location && !location.found && hunk.before != null && (
                            <span className="text-[#f7c95c]">· its “before” text is not in the file</span>
                          )}
                          {hunk.note && <span className="ml-auto truncate text-white/40">{hunk.note}</span>}
                        </div>
                        <div className="py-1">
                          <DiffTable rows={hunkRows(hunk)} language={change.language} />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {activeTab === "current" && current != null && (
            <div className="h-full overflow-auto">
              <ReadOnlyCode text={current} language={change.language} />
            </div>
          )}

          {activeTab === "proposed" && (
            <div className="flex h-full">
              <div className="w-12 shrink-0 overflow-hidden border-r border-white/[0.04] bg-fp-surface py-3 pr-2 text-right font-mono text-[12.5px] leading-[22px] text-white/20 select-none">
                {content.split("\n").map((_, index) => (
                  <div key={index}>{index + 1}</div>
                ))}
              </div>
              <div className="relative flex-1 overflow-hidden">
                <div ref={scrollRef} className="pointer-events-none absolute inset-0 overflow-y-auto overflow-x-hidden" aria-hidden>
                  <pre className="m-0 w-full whitespace-pre-wrap break-words px-4 py-3 font-mono text-[12.5px] leading-[22px] text-fp-text">
                    <code dangerouslySetInnerHTML={{ __html: highlightedEditor + "\n" }} />
                  </pre>
                </div>
                <textarea
                  ref={textareaRef}
                  value={content}
                  onChange={(event) => setContent(event.target.value)}
                  onScroll={() => {
                    if (scrollRef.current && textareaRef.current) scrollRef.current.scrollTop = textareaRef.current.scrollTop;
                  }}
                  className="absolute inset-0 h-full w-full resize-none overflow-y-auto overflow-x-hidden whitespace-pre-wrap break-words border-none bg-transparent px-4 py-3 font-mono text-[12.5px] leading-[22px] text-transparent outline-none"
                  style={{ caretColor: "var(--color-fp-text)" }}
                  spellCheck={false}
                  readOnly={!onSave}
                  wrap="soft"
                  aria-label="Proposed file"
                />
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export default CodeViewer;
