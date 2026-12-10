/**
 * Takes `action` back off a stack after the write it stood for failed.
 *
 * Only the top entry can be taken back cleanly: an action pushed after it was
 * built on the state the failed write was supposed to produce. Returns the
 * stack without `action` when it is on top (or the stack as it is when the
 * action is not there at all), and `null` when newer actions sit on top of it:
 * the caller should then drop both stacks.
 */
export function takeBackAction<T>(stack: T[], action: T): T[] | null {
  if (stack.length > 0 && stack[stack.length - 1] === action) return stack.slice(0, -1);
  return stack.includes(action) ? null : stack;
}

/**
 * Counts local writes so a state poll can tell whether one happened while its
 * fetch was in flight. Such a result was read before the write landed and
 * would put the old state back on screen, so the poll drops it; the next poll
 * reads the new state.
 */
export function createWriteClock() {
  let writes = 0;
  return {
    /** Call before a local write changes what the server holds. */
    tick() {
      writes += 1;
    },
    /** Call when a poll starts; the returned function says if its result is stale. */
    start() {
      const startedAt = writes;
      return () => writes !== startedAt;
    },
  };
}
