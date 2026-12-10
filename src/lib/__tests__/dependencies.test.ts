import { describe, expect, it } from "vitest";
import { criticalPathEdges, unorderedSameFileCards } from "../dependencies";
import type { Card } from "../../types";

const card = (id: string, dependencies: string[], extra: Partial<Card> = {}): Card => ({
  id,
  title: id.toUpperCase(),
  description: "",
  type: "edit",
  files: [],
  dependencies,
  ...extra,
});

describe("dependency helpers", () => {
  it("follows only waiting links for the critical path", () => {
    const cards = [card("a", []), card("b", ["a"]), card("c", ["b"]), card("d", ["a"], { dependencyNotes: { a: { kind: "informs" } } })];
    expect([...criticalPathEdges(cards)].sort()).toEqual(["e-a-b", "e-b-c"]);
  });

  it("finds cards on the same file with no order", () => {
    const change = { content: "", language: "py", changeType: "edit" } as never;
    const cards = [card("a", [], { fileChanges: { "x.py": change } }), card("b", [], { fileChanges: { "x.py": change } }), card("c", ["a"], { fileChanges: { "x.py": change } })];
    expect(unorderedSameFileCards(cards[0], cards).map((hit) => hit.card.id)).toEqual(["b"]);
  });
});
