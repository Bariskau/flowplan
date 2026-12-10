import { Fragment, useMemo } from "react";
import { diffWordsWithSpace } from "diff";
import { highlight } from "../../lib/highlight";
import type { DiffRow } from "../../lib/fileChanges";

/* Code and diffs in the app's own type and colours: JetBrains Mono, rows
   that never wrap (the gutter stays with its line), word-level marks on
   lines that changed only in part. */

type Segment = { text: string; changed: boolean };
type Line = DiffRow & { segments?: Segment[] };

/** Pairs each removed line with the added line in its place, and marks the words that differ. */
function withWordMarks(rows: DiffRow[]): Line[] {
  const out: Line[] = rows.map((row) => ({ ...row }));
  let index = 0;
  while (index < out.length) {
    if (out[index].kind !== "removed") {
      index++;
      continue;
    }
    const removedStart = index;
    while (index < out.length && out[index].kind === "removed") index++;
    const addedStart = index;
    while (index < out.length && out[index].kind === "added") index++;
    const pairs = Math.min(addedStart - removedStart, index - addedStart);
    for (let pair = 0; pair < pairs; pair++) {
      const removed = out[removedStart + pair];
      const added = out[addedStart + pair];
      const parts = diffWordsWithSpace(removed.text, added.text);
      const common = parts.filter((part) => !part.added && !part.removed).reduce((sum, part) => sum + part.value.length, 0);
      // Lines that share little are shown whole: marking every word is noise.
      if (common < Math.max(removed.text.length, added.text.length) * 0.35) continue;
      removed.segments = parts.filter((part) => !part.added).map((part) => ({ text: part.value, changed: !!part.removed }));
      added.segments = parts.filter((part) => !part.removed).map((part) => ({ text: part.value, changed: !!part.added }));
    }
  }
  return out;
}

function Code({ line, language }: { line: Line; language?: string }) {
  const html = useMemo(() => {
    if (!line.segments) return highlight(line.text || " ", language);
    return line.segments
      .map((segment) => {
        const inner = highlight(segment.text, language);
        return segment.changed ? `<mark class="fp-word-${line.kind}">${inner}</mark>` : inner;
      })
      .join("");
  }, [line, language]);
  return <code className="fp-code-text" dangerouslySetInnerHTML={{ __html: html || " " }} />;
}

const SIGN: Record<string, string> = { added: "+", removed: "−", context: "" };

function Gap({ text, span }: { text: string; span: number }) {
  return (
    <tr className="fp-diff-gap">
      <td colSpan={span}>
        <span className="fp-diff-gap-text">⋯ {text}</span>
      </td>
    </tr>
  );
}

export function DiffView({ rows, language, mode = "unified" }: { rows: DiffRow[]; language?: string; mode?: "unified" | "split" }) {
  const lines = useMemo(() => withWordMarks(rows), [rows]);

  if (mode === "split") {
    // Left: the file before; right: after. A removed run sits beside the added run that replaces it.
    const pairs: Array<{ left?: Line; right?: Line; gap?: string }> = [];
    let index = 0;
    while (index < lines.length) {
      const line = lines[index];
      if (line.kind === "gap") {
        pairs.push({ gap: line.text });
        index++;
      } else if (line.kind === "context") {
        pairs.push({ left: line, right: line });
        index++;
      } else {
        const removed: Line[] = [];
        const added: Line[] = [];
        while (index < lines.length && lines[index].kind === "removed") removed.push(lines[index++]);
        while (index < lines.length && lines[index].kind === "added") added.push(lines[index++]);
        for (let row = 0; row < Math.max(removed.length, added.length); row++) pairs.push({ left: removed[row], right: added[row] });
      }
    }
    return (
      <table className="fp-code fp-diff fp-diff-split">
        <tbody>
          {pairs.map((pair, row) =>
            pair.gap != null ? (
              <Gap key={row} text={pair.gap} span={4} />
            ) : (
              <tr key={row}>
                {[pair.left, pair.right].map((side, column) => (
                  <Fragment key={column}>
                    <td className={`fp-code-num ${side ? `is-${side.kind}` : "is-empty"}`}>{side ? (column === 0 ? side.oldLine : side.newLine) ?? "" : ""}</td>
                    <td className={`fp-code-cell ${side ? `is-${side.kind}` : "is-empty"} ${column === 0 ? "fp-diff-left" : ""}`}>
                      {side && <Code line={side} language={language} />}
                    </td>
                  </Fragment>
                ))}
              </tr>
            ),
          )}
        </tbody>
      </table>
    );
  }

  return (
    <table className="fp-code fp-diff">
      <tbody>
        {lines.map((line, row) =>
          line.kind === "gap" ? (
            <Gap key={row} text={line.text} span={4} />
          ) : (
            <tr key={row} className={`is-${line.kind}`}>
              <td className="fp-code-num">{line.oldLine ?? ""}</td>
              <td className="fp-code-num">{line.newLine ?? ""}</td>
              <td className="fp-diff-sign">{SIGN[line.kind]}</td>
              <td className="fp-code-cell">
                <Code line={line} language={language} />
              </td>
            </tr>
          ),
        )}
      </tbody>
    </table>
  );
}

/** A whole file, read only, with line numbers. */
export function CodeLines({ text, language }: { text: string; language?: string }) {
  const lines = useMemo(() => text.replace(/\n$/, "").split("\n"), [text]);
  return (
    <table className="fp-code">
      <tbody>
        {lines.map((line, index) => (
          <tr key={index}>
            <td className="fp-code-num">{index + 1}</td>
            <td className="fp-code-cell">
              <Code line={{ kind: "context", text: line }} language={language} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
