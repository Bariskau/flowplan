import { useSyncExternalStore } from "react";
import type { CliTool } from "../types";

/** The agent Run plan and the chat button use without asking. Kept per machine. */
const KEY = "flowplan.defaultAgent";
const TOOLS: CliTool[] = ["claude", "codex", "agy"];
const listeners = new Set<() => void>();

export function getDefaultAgent(): CliTool {
  const stored = typeof localStorage !== "undefined" ? localStorage.getItem(KEY) : null;
  return TOOLS.includes(stored as CliTool) ? (stored as CliTool) : "claude";
}

export function setDefaultAgent(tool: CliTool) {
  localStorage.setItem(KEY, tool);
  listeners.forEach((listener) => listener());
}

export function useDefaultAgent(): CliTool {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getDefaultAgent,
  );
}
