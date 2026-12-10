import { useMemo, useState } from "react";
import ClampedMarkdown from "./ui/ClampedMarkdown";
import { diffWordsWithSpace } from "diff";
import { ArrowRight, CaretRight, X } from "@phosphor-icons/react";
import type { Card, FileChange } from "../types";
import Chip from "./ui/Chip";
import { TYPE_CHIP } from "../lib/cardTypes";
import { typeIcon } from "./DetailDrawer";
import { changeLevel, diffRows, LEVEL_LABEL } from "../lib/fileChanges";
import { DiffView } from "./code/DiffView";

/* One card in a history entry: only what the change did to it, each field
   shown as before → after, file changes as diffs. */

interface CardCompareProps {
  before: Card | null;
  after: Card | null;
  label: string;
  /** Cards of the plan at that point, to name dependencies. */
  allCards: Card[];
  onClose: () => void;
  onFileClick: (path: string, change: FileChange) => void;
}

/** The code of a file change as the plan held it, to compare two versions. An intent has none. */
function changeText(change: FileChange | undefined): string {
  if (!change) return "";
  if (changeLevel(change) === "intent") return "";
  if (change.content) return change.content;
  if (change.hunks?.length)
    return change.hunks
      .map((hunk) => [hunk.anchor ? `@@ ${hunk.anchor}` : null, hunk.before != null ? hunk.before.split("\n").map((line) => `- ${line}`).join("\n") : null, hunk.after]
        .filter(Boolean)
        .join("\n"))
      .join("\n\n");
  return change.summary ?? "";
}

function InlineWords({ before, after }: { before: string; after: string }) {
  const parts = useMemo(() => diffWordsWithSpace(before, after), [before, after]);
  return (
    <p className="m-0 whitespace-pre-wrap text-[13px] leading-relaxed text-white/80">
      {parts.map((part, index) =>
        part.added ? (
          <ins key={index} className="rounded-[3px] bg-[#30d158]/20 px-px text-[#a6f0bf] no-underline">
            {part.value}
          </ins>
        ) : part.removed ? (
          <del key={index} className="rounded-[3px] bg-[#ff453a]/18 px-px text-[#ff9f97] decoration-[#ff6b61]/60">
            {part.value}
          </del>
        ) : (
          <span key={index}>{part.value}</span>
        ),
      )}
    </p>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <section className="border-b border-white/[0.05] px-5 py-4">
      <div className="mb-2 text-[10.5px] font-semibold uppercase tracking-[0.08em] text-white/35">{label}</div>
      {children}
    </section>
  );
}

function ListDiff({ before, after, name }: { before: string[]; after: string[]; name: (value: string) => string }) {
  const added = after.filter((value) => !before.includes(value));
  const removed = before.filter((value) => !after.includes(value));
  return (
    <div className="flex flex-wrap gap-1.5">
      {added.map((value) => (
        <span key={`+${value}`} className="rounded-full bg-[#30d158]/12 px-2 py-0.5 text-[11.5px] text-[#8ee6ad] ring-1 ring-inset ring-[#30d158]/25">
          + {name(value)}
        </span>
      ))}
      {removed.map((value) => (
        <span key={`-${value}`} className="rounded-full bg-[#ff453a]/10 px-2 py-0.5 text-[11.5px] text-[#ff9f97] line-through decoration-[#ff6b61]/50 ring-1 ring-inset ring-[#ff453a]/22">
          {name(value)}
        </span>
      ))}
    </div>
  );
}

function FileRow({ path, before, after, onOpen }: { path: string; before?: FileChange; after?: FileChange; onOpen: () => void }) {
  const [open, setOpen] = useState(false);
  const beforeCode = changeText(before);
  const afterCode = changeText(after);
  const hasCode = !!(beforeCode || afterCode);
  const rows = useMemo(() => (open && hasCode ? diffRows(beforeCode, afterCode, 2) : []), [open, hasCode, beforeCode, afterCode]);
  const state = !before ? "Added" : !after ? "Removed" : "Changed";
  const tone = !before ? "text-[#7ee2a8]" : !after ? "text-[#ff8a80]" : "text-[#ffcf70]";
  const beforeLevel = before ? LEVEL_LABEL[changeLevel(before)] : null;
  const afterLevel = after ? LEVEL_LABEL[changeLevel(after)] : null;
  const slash = path.lastIndexOf("/");
  return (
    <div className="overflow-hidden rounded-[12px] bg-white/[0.03] ring-1 ring-inset ring-white/[0.06]">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="flex w-full items-center gap-2 border-none bg-transparent px-3 py-2 text-left hover:bg-white/[0.03]"
      >
        <CaretRight size={11} weight="bold" className={`shrink-0 text-white/35 transition-transform duration-150 ${open ? "rotate-90" : ""}`} />
        <span className="min-w-0 flex-1 truncate font-mono text-[12px]">
          <span className="text-white/40">{slash >= 0 ? path.slice(0, slash + 1) : ""}</span>
          <span className="text-white/90">{slash >= 0 ? path.slice(slash + 1) : path}</span>
        </span>
        {beforeLevel && afterLevel && beforeLevel !== afterLevel ? (
          <span className="inline-flex shrink-0 items-center gap-1 text-[11px] text-white/45">
            {beforeLevel} <ArrowRight size={9} /> <span className="text-white/80">{afterLevel}</span>
          </span>
        ) : (
          (afterLevel ?? beforeLevel) && (
            <span className="shrink-0 rounded-full bg-white/[0.06] px-1.5 py-px text-[10.5px] text-white/50">{afterLevel ?? beforeLevel}</span>
          )
        )}
        <span className={`shrink-0 text-[11px] font-medium ${tone}`}>{state}</span>
      </button>
      {(after?.summary || before?.summary) && after?.summary !== before?.summary && (
        <div className="px-3 pb-2.5 pl-[30px]">
          {before && after ? (
            <InlineWords before={before.summary ?? ""} after={after.summary ?? ""} />
          ) : (
            // Added or removed whole: plain text, not one long highlight.
            <div className={!after ? "opacity-50 line-through decoration-white/25" : undefined}>
              <ClampedMarkdown text={(after ?? before)?.summary ?? ""} lines={4} fontSize={12.5} />
            </div>
          )}
        </div>
      )}
      {open && (
        <div className="border-t border-white/[0.05] bg-[rgba(22,23,24,0.35)]">
          {rows.length ? (
            <div className="max-h-[320px] overflow-auto py-1.5">
              <DiffView rows={rows} language={(after ?? before)?.language} />
            </div>
          ) : (
            <div className="px-3 py-2.5 text-[11.5px] text-white/40">
              {hasCode ? "The code is the same; only its details changed." : "No code yet: the card only says what will change."}
            </div>
          )}
          {after && (
            <div className="border-t border-white/[0.05] px-3 py-2">
              <button type="button" onClick={onOpen} className="border-none bg-transparent p-0 text-[11.5px] font-medium text-[#9cc7ff] hover:text-[#c3dcff]">
                Open the file change
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default function CardCompare({ before, after, label, allCards, onClose, onFileClick }: CardCompareProps) {
  const card = after ?? before;
  if (!card) return null;
  const name = (id: string) => allCards.find((candidate) => candidate.id === id)?.title ?? id;
  const kind = !before ? "Added" : !after ? "Removed" : "Changed";

  const sections: React.ReactNode[] = [];
  if (before && after) {
    if (before.title !== after.title)
      sections.push(
        <Field key="title" label="Title">
          <InlineWords before={before.title} after={after.title} />
        </Field>,
      );
    if (before.type !== after.type)
      sections.push(
        <Field key="type" label="Type">
          <div className="flex items-center gap-2">
            <Chip variant={TYPE_CHIP[before.type] || "default"} size="sm" icon={typeIcon(before.type)}>
              {before.type}
            </Chip>
            <ArrowRight size={11} className="text-white/35" />
            <Chip variant={TYPE_CHIP[after.type] || "default"} size="sm" icon={typeIcon(after.type)}>
              {after.type}
            </Chip>
          </div>
        </Field>,
      );
    if (before.description !== after.description)
      sections.push(
        <Field key="description" label="Description">
          <InlineWords before={before.description} after={after.description} />
        </Field>,
      );
    const beforeDeps = before.dependencies ?? [];
    const afterDeps = after.dependencies ?? [];
    if (beforeDeps.join() !== afterDeps.join())
      sections.push(
        <Field key="deps" label="Depends on">
          <ListDiff before={beforeDeps} after={afterDeps} name={name} />
        </Field>,
      );
    const beforeFiles = before.files ?? [];
    const afterFiles = after.files ?? [];
    if ([...beforeFiles].sort().join() !== [...afterFiles].sort().join())
      sections.push(
        <Field key="files" label="Files read">
          <ListDiff before={beforeFiles} after={afterFiles} name={(path) => path} />
        </Field>,
      );
    if ((before.run?.status ?? "pending") !== (after.run?.status ?? "pending"))
      sections.push(
        <Field key="run" label="Run">
          <div className="flex items-center gap-2 text-[12.5px] text-white/60">
            {before.run?.status ?? "pending"} <ArrowRight size={11} className="text-white/35" /> <span className="text-white/90">{after.run?.status}</span>
          </div>
          {after.run?.summary && after.run.summary !== before.run?.summary && (
            <div className="mt-2">
              <ClampedMarkdown text={after.run.summary} lines={5} />
            </div>
          )}
        </Field>,
      );
  } else {
    sections.push(
      <Field key="description" label="Description">
        <p className={`m-0 whitespace-pre-wrap text-[13px] leading-relaxed ${after ? "text-white/80" : "text-white/45 line-through decoration-white/25"}`}>
          {card.description || "No description."}
        </p>
      </Field>,
    );
    if (card.dependencies?.length)
      sections.push(
        <Field key="deps" label="Depends on">
          <div className="flex flex-wrap gap-1.5">
            {card.dependencies.map((id) => (
              <span key={id} className="rounded-full bg-white/[0.06] px-2 py-0.5 text-[11.5px] text-white/65">
                {name(id)}
              </span>
            ))}
          </div>
        </Field>,
      );
  }

  const beforeChanges = before?.fileChanges ?? {};
  const afterChanges = after?.fileChanges ?? {};
  const paths = [...new Set([...Object.keys(beforeChanges), ...Object.keys(afterChanges)])]
    .filter((path) => JSON.stringify(beforeChanges[path] ?? null) !== JSON.stringify(afterChanges[path] ?? null))
    .sort();
  if (paths.length)
    sections.push(
      <Field key="changes" label={`File changes · ${paths.length}`}>
        <div className="flex flex-col gap-2">
          {paths.map((path) => (
            <FileRow
              key={path}
              path={path}
              before={beforeChanges[path]}
              after={afterChanges[path]}
              onOpen={() => afterChanges[path] && onFileClick(path, afterChanges[path])}
            />
          ))}
        </div>
      </Field>,
    );

  const kindTone = kind === "Added" ? "bg-[#30d158]/14 text-[#7ee2a8]" : kind === "Removed" ? "bg-[#ff453a]/14 text-[#ff8a80]" : "bg-[#b69cff]/14 text-[#cdb8ff]";

  return (
    <div className="flex h-full flex-col">
      <header className="flex shrink-0 items-start gap-3 border-b border-white/[0.06] px-5 pb-3.5 pt-4" data-tauri-drag-region="deep" data-titlebar>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <Chip variant={TYPE_CHIP[card.type] || "default"} size="sm" icon={typeIcon(card.type)}>
              {card.type}
            </Chip>
            <span className={`rounded-full px-2 py-[3px] text-[10.5px] font-semibold leading-none ${kindTone}`}>{kind}</span>
            <span className="truncate text-[11px] text-white/35">{label}</span>
          </div>
          <h2 className="m-0 mt-2 text-[15px] font-semibold leading-snug tracking-[-0.01em] text-white/95">{card.title}</h2>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="grid h-7 w-7 shrink-0 place-items-center rounded-full border-none bg-transparent text-white/45 hover:bg-white/[0.07] hover:text-white"
        >
          <X size={13} />
        </button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {sections.length ? (
          sections
        ) : (
          <div className="px-5 py-8 text-center text-[12.5px] leading-relaxed text-white/40">
            Nothing you can read changed on this card here: only its place on the canvas or its order.
          </div>
        )}
      </div>
    </div>
  );
}
