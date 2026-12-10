import { describe, expect, it } from "vitest";
import { changeLevel, changeStats, diffRows, levelSummary, normalizeChangeType } from "../fileChanges";

describe("file change levels", () => {
  it("derives the level from what the change contains", () => {
    expect(changeLevel({ content: "", language: "", changeType: "edit", summary: "Add flag" })).toBe("intent");
    expect(changeLevel({ content: "", language: "", changeType: "edit", hunks: [{ after: "x" }] })).toBe("snippet");
    expect(changeLevel({ content: "", language: "", changeType: "edit", hunks: [{ before: "a", after: "b" }] })).toBe("diff");
    expect(changeLevel({ content: "full", language: "", changeType: "modify" })).toBe("full");
  });

  it("normalizes legacy change types", () => {
    expect(normalizeChangeType("Modified")).toBe("edit");
    expect(normalizeChangeType("added")).toBe("create");
  });

  it("counts lines and folds unchanged runs", () => {
    expect(changeStats({ content: "", language: "", changeType: "edit", hunks: [{ before: "a\n", after: "b\nc\n" }] })).toEqual({
      added: 2,
      removed: 1,
    });
    const before = Array.from({ length: 20 }, (_, i) => `line ${i}`).join("\n") + "\n";
    const after = before.replace("line 10\n", "line ten\n");
    const rows = diffRows(before, after);
    expect(rows.filter((row) => row.kind === "gap")).toHaveLength(2);
    expect(rows.find((row) => row.kind === "added")?.newLine).toBe(11);
  });

  it("summarizes a card's changes", () => {
    expect(
      levelSummary({
        "a.ts": { content: "", language: "", changeType: "edit", summary: "x" },
        "b.ts": { content: "y", language: "", changeType: "create" },
      }),
    ).toBe("1 full · 1 intent");
  });
});
