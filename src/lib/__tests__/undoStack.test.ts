import { describe, expect, it } from "vitest";
import { createWriteClock, takeBackAction } from "../undoStack";

describe("takeBackAction", () => {
  const a = { id: "a" };
  const b = { id: "b" };

  it("removes the failed action when it is on top", () => {
    expect(takeBackAction([a, b], b)).toEqual([a]);
  });

  it("never removes a newer action in its place", () => {
    // The failed write was `a`; the user already did `b` on top of it.
    expect(takeBackAction([a, b], a)).toBeNull();
  });

  it("leaves a stack that no longer holds the action alone", () => {
    const stack = [b];
    expect(takeBackAction(stack, a)).toBe(stack);
    expect(takeBackAction([], a)).toEqual([]);
  });
});

describe("createWriteClock", () => {
  it("marks a poll stale when a write happens while it is in flight", () => {
    const clock = createWriteClock();
    const isStale = clock.start();
    expect(isStale()).toBe(false);
    clock.tick();
    expect(isStale()).toBe(true);
  });

  it("does not mark a poll that started after the write", () => {
    const clock = createWriteClock();
    clock.tick();
    const isStale = clock.start();
    expect(isStale()).toBe(false);
  });
});
