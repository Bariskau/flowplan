import { describe, expect, it } from "vitest";
import { ChunkAssembler, splitIntoChunks } from "../p2p";

describe("peer message chunks", () => {
  const big = JSON.stringify({ kind: "doc_state", update: "x".repeat(400_000) });

  it("puts pieces back together in any order", () => {
    const chunks = splitIntoChunks(big, "m1");
    expect(chunks.length).toBeGreaterThan(1);
    const assembler = new ChunkAssembler();
    const shuffled = [...chunks].reverse();
    const results = shuffled.map((chunk) => assembler.add(chunk));
    expect(results.slice(0, -1).every((result) => result === null)).toBe(true);
    expect(results[results.length - 1]).toBe(big);
  });

  it("ignores a repeated piece and drops stale assemblies", () => {
    const [first, second] = splitIntoChunks(big, "m2");
    const assembler = new ChunkAssembler();
    expect(assembler.add(first, 0)).toBeNull();
    expect(assembler.add(first, 0)).toBeNull();
    // 31 s later the first piece is gone, so the second alone completes nothing.
    expect(assembler.add(second, 31_000)).toBeNull();
  });
});
