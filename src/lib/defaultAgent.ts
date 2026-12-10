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

/* ---- Which agents this computer has ---- */

let installed: CliTool[] | null = null;
let detecting: Promise<void> | null = null;
const installedListeners = new Set<() => void>();

/** Looks the agents up again (after an install, say). */
export function refreshInstalledAgents(): Promise<void> {
  detecting = import("./api")
    .then(async (api) => {
      if (!api.isDesktop()) {
        installed = [];
        return;
      }
      const tools = await api.detectCliTools();
      installed = tools.filter((info) => info.installed).map((info) => info.tool);
    })
    .catch(() => {
      installed = installed ?? [...TOOLS];
    })
    .finally(() => installedListeners.forEach((listener) => listener()));
  return detecting;
}

/** The installed agents, in menu order; null until the first lookup ends. */
export function useInstalledAgents(): CliTool[] | null {
  return useSyncExternalStore(
    (listener) => {
      installedListeners.add(listener);
      if (!detecting) void refreshInstalledAgents();
      return () => installedListeners.delete(listener);
    },
    () => installed,
  );
}

/**
 * The agent to use without asking: the default when it is installed, else the
 * first installed one, else null. Until the lookup ends, the default.
 */
export function useAvailableAgent(): CliTool | null {
  const preferred = useDefaultAgent();
  const list = useInstalledAgents();
  if (list === null) return preferred;
  return list.includes(preferred) ? preferred : (TOOLS.find((tool) => list.includes(tool)) ?? null);
}
