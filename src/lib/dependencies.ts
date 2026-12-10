import type { Card, DependencyKind } from "../types";

export function dependencyKind(card: Card, id: string): DependencyKind {
  return card.dependencyNotes?.[id]?.kind ?? "blocks";
}

/** The dependencies a card waits for: all but `informs`. */
export function blockingDependencies(card: Card): string[] {
  return card.dependencies.filter((id) => dependencyKind(card, id) !== "informs");
}

export const DEPENDENCY_KIND_LABEL: Record<DependencyKind, string> = {
  blocks: "Needs",
  informs: "Informed by",
  same_file: "Same file",
};

export const DEPENDENCY_KIND_HINT: Record<DependencyKind, string> = {
  blocks: "Waits until that card is finished.",
  informs: "Reads what it learned, but can start without it.",
  same_file: "Changes the same file, so it goes after it.",
};

/**
 * The longest chain of cards that wait on each other, as edge ids
 * (`e-<from>-<to>`). Empty when the plan has a cycle or no chain of two.
 */
export function criticalPathEdges(cards: Card[]): Set<string> {
  const byId = new Map(cards.map((card) => [card.id, card]));
  const depth = new Map<string, number>();
  const via = new Map<string, string>();
  const visiting = new Set<string>();
  let cyclic = false;
  const visit = (card: Card): number => {
    const known = depth.get(card.id);
    if (known !== undefined) return known;
    if (visiting.has(card.id)) {
      cyclic = true;
      return 0;
    }
    visiting.add(card.id);
    let best = 0;
    for (const id of blockingDependencies(card)) {
      const dependency = byId.get(id);
      if (!dependency) continue;
      const d = visit(dependency) + 1;
      if (d > best) {
        best = d;
        via.set(card.id, id);
      }
    }
    visiting.delete(card.id);
    depth.set(card.id, best);
    return best;
  };
  cards.forEach(visit);
  const edges = new Set<string>();
  if (cyclic) return edges;
  let end: string | undefined;
  for (const [id, d] of depth) if (end === undefined || d > (depth.get(end) ?? 0)) end = id;
  if (!end || (depth.get(end) ?? 0) < 2) return edges;
  for (let id: string | undefined = end; id && via.has(id); id = via.get(id)) {
    edges.add(`e-${via.get(id)}-${id}`);
  }
  return edges;
}

/**
 * Other cards that change a file this card changes with no order between
 * them either way, so one would overwrite the other.
 */
export function unorderedSameFileCards(card: Card, cards: Card[]): { card: Card; path: string }[] {
  const byId = new Map(cards.map((candidate) => [candidate.id, candidate]));
  const ancestors = (start: Card) => {
    const seen = new Set<string>();
    const stack = [...start.dependencies];
    while (stack.length) {
      const id = stack.pop()!;
      if (seen.has(id)) continue;
      seen.add(id);
      stack.push(...(byId.get(id)?.dependencies ?? []));
    }
    return seen;
  };
  const mine = Object.keys(card.fileChanges ?? {});
  if (!mine.length) return [];
  const before = ancestors(card);
  const result: { card: Card; path: string }[] = [];
  for (const other of cards) {
    if (other.id === card.id || before.has(other.id) || ancestors(other).has(card.id)) continue;
    const path = mine.find((file) => other.fileChanges?.[file]);
    if (path) result.push({ card: other, path });
  }
  return result;
}
