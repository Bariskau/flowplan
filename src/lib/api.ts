import type {
  AppState,
  CliTool,
  Feedback,
  Plan,
  PlanHistory,
  Project,
  ProjectHealth,
  CliInfo,
  ModelOption,
  ProviderSettings,
  McpSettings,
  McpConnectionInfo,
  RunPreflight,
  RunStatus,
  SessionTool,
  TerminalSessionInfo,
  ResolvedChange,
} from "../types";
import { Channel, invoke } from "@tauri-apps/api/core";

export const LOCAL_API_BASE = "http://127.0.0.1:3100/api";
type MutationSource = "rest" | "undo" | "redo";

function isTauriRuntime() {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

function shouldInvokeLocally(base = LOCAL_API_BASE) {
  return isTauriRuntime() && base === LOCAL_API_BASE;
}

function mutationHeaders(
  source: MutationSource = "rest",
  sessionId?: string | null,
  actorId?: string,
  actorAvatarSeed?: string,
  txId?: string,
) {
  return {
    "Content-Type": "application/json",
    "X-Flowplan-Source": source,
    ...(txId ? { "X-Flowplan-Tx": txId } : {}),
    ...(actorId ? { "X-Flowplan-Actor": actorId } : {}),
    ...(actorAvatarSeed ? { "X-Flowplan-Avatar": actorAvatarSeed } : {}),
    ...(sessionId ? { "X-Flowplan-Session": sessionId } : {}),
  };
}

/** A problem found while the app started (corrupt state file, busy MCP port). */
export interface UpdateInfo {
  version: string;
  currentVersion: string;
  notes: string | null;
}

/** A newer release, or null when there is none or the check failed. */
export async function checkForUpdate(): Promise<UpdateInfo | null> {
  if (!isTauriRuntime()) return null;
  return (await invoke<UpdateInfo | null>("check_for_update")) ?? null;
}

/** Downloads and installs the update, then restarts the app. Rejects with a message on failure. */
export async function installUpdate(): Promise<void> {
  await invoke("install_update");
}

/** How many agent terminals are running; they stop when the app restarts. */
export async function liveSessionCount(): Promise<number> {
  if (!isTauriRuntime()) return 0;
  return invoke<number>("live_session_count");
}

export async function takeStartupWarning(): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  return (await invoke<string | null>("take_startup_warning")) ?? null;
}

export async function fetchState(base = LOCAL_API_BASE): Promise<AppState> {
  if (shouldInvokeLocally(base)) {
    return invoke<AppState>("get_app_state");
  }
  const r = await fetch(`${base}/state`);
  if (!r.ok) throw new Error("fetch failed");
  return r.json();
}

export async function addFeedback(
  cardId: string,
  type: "question" | "directive" | "issue",
  text: string,
  ownerUserId?: string,
  ownerUsername?: string,
  ownerAvatarSeed?: string,
  base = LOCAL_API_BASE,
): Promise<{ id: string }> {
  if (shouldInvokeLocally(base)) {
    return invoke<{ id: string }>("add_feedback", {
      cardId,
      feedbackType: type,
      text,
      ownerUserId,
      ownerUsername,
      ownerAvatarSeed,
    });
  }
  const r = await fetch(`${base}/feedback`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ cardId, type, text, ownerUserId, ownerUsername, ownerAvatarSeed }),
  });
  if (!r.ok) throw new Error("add feedback failed");
  return r.json();
}

/** The person's follow-up in a feedback thread; the item waits for the agent again. */
export async function replyFeedback(id: string, text: string, base = LOCAL_API_BASE): Promise<void> {
  if (shouldInvokeLocally(base)) {
    await invoke("reply_feedback", { id, text });
    return;
  }
  const r = await fetch(`${base}/feedback/${id}/reply`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text }),
  });
  if (!r.ok) throw new Error("reply failed");
}

export async function updateFeedback(
  id: string,
  changes: { resolved?: boolean; sentToAgent?: boolean },
  base = LOCAL_API_BASE,
): Promise<void> {
  if (shouldInvokeLocally(base)) {
    await invoke("update_feedback", { id, resolved: changes.resolved, sentToAgent: changes.sentToAgent });
    return;
  }
  const r = await fetch(`${base}/feedback/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(changes),
  });
  if (!r.ok) throw new Error("update feedback failed");
}

export async function deleteFeedback(id: string, base = LOCAL_API_BASE): Promise<void> {
  if (shouldInvokeLocally(base)) {
    await invoke("delete_feedback", { id });
    return;
  }
  const r = await fetch(`${base}/feedback/${id}`, { method: "DELETE" });
  if (!r.ok) throw new Error("delete feedback failed");
}

export async function savePositions(
  planId: string,
  positions: Record<string, { x: number; y: number }>,
  base = LOCAL_API_BASE,
  sessionId?: string | null,
): Promise<void> {
  if (shouldInvokeLocally(base)) {
    await invoke("save_positions", { planId, positions });
    return;
  }
  const r = await fetch(`${base}/plans/${planId}/positions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(sessionId ? { "X-Flowplan-Session": sessionId } : {}),
    },
    body: JSON.stringify(positions),
  });
  if (!r.ok) throw new Error("save positions failed");
}

export async function deletePlan(planId: string, base = LOCAL_API_BASE, sessionId?: string | null): Promise<void> {
  if (shouldInvokeLocally(base)) {
    await invoke("delete_plan", { planId });
    return;
  }
  const r = await fetch(`${base}/plans/${planId}`, {
    method: "DELETE",
    headers: sessionId ? { "X-Flowplan-Session": sessionId } : undefined,
  });
  if (!r.ok) throw new Error("delete plan failed");
}

export async function forkPlan(
  planId: string,
  title?: string,
  base = LOCAL_API_BASE,
  actorId?: string,
  actorAvatarSeed?: string,
): Promise<{ id: string; title: string }> {
  if (shouldInvokeLocally(base)) {
    return invoke<{ id: string; title: string }>("fork_plan", { planId, title, actorId, actorAvatarSeed });
  }
  const r = await fetch(`${base}/plans/${planId}/fork`, {
    method: "POST",
    headers: mutationHeaders("rest", undefined, actorId, actorAvatarSeed),
    body: JSON.stringify({ title }),
  });
  if (!r.ok) throw new Error("fork plan failed");
  return r.json();
}

export async function togglePin(
  planId: string,
  base = LOCAL_API_BASE,
  sessionId?: string | null,
): Promise<{ pinned: boolean }> {
  if (shouldInvokeLocally(base)) {
    return invoke<{ pinned: boolean }>("toggle_pin", { planId });
  }
  const r = await fetch(`${base}/plans/${planId}/pin`, {
    method: "POST",
    headers: sessionId ? { "X-Flowplan-Session": sessionId } : undefined,
  });
  if (!r.ok) throw new Error("toggle pin failed");
  return r.json();
}

export async function fetchHistory(
  planId: string,
  options?: { offset?: number; limit?: number; base?: string },
): Promise<PlanHistory> {
  if (shouldInvokeLocally(options?.base || LOCAL_API_BASE)) {
    return invoke<PlanHistory>("fetch_history", {
      planId,
      query: {
        offset: options?.offset,
        limit: options?.limit,
      },
    });
  }
  const params = new URLSearchParams();
  if (options?.offset !== undefined) params.set("offset", String(options.offset));
  if (options?.limit !== undefined) params.set("limit", String(options.limit));
  const query = params.toString();
  const r = await fetch(`${options?.base || LOCAL_API_BASE}/plans/${planId}/history${query ? `?${query}` : ""}`);
  if (!r.ok) throw new Error("fetch history failed");
  return r.json();
}

export async function clearHistory(planId: string, base = LOCAL_API_BASE, sessionId?: string | null): Promise<void> {
  if (shouldInvokeLocally(base)) {
    await invoke("clear_history", { planId });
    return;
  }
  const r = await fetch(`${base}/plans/${planId}/history`, {
    method: "DELETE",
    headers: sessionId ? { "X-Flowplan-Session": sessionId } : undefined,
  });
  if (!r.ok) throw new Error("clear history failed");
}

export async function importPlan(
  plan: any,
  base = LOCAL_API_BASE,
  actorId?: string,
  actorAvatarSeed?: string,
  projectId?: string | null,
): Promise<{ id: string; title: string }> {
  if (shouldInvokeLocally(base)) {
    return invoke<{ id: string; title: string }>("import_plan", { plan, projectId, actorId, actorAvatarSeed });
  }
  const r = await fetch(`${base}/plans/import`, {
    method: "POST",
    headers: mutationHeaders("rest", undefined, actorId, actorAvatarSeed),
    body: JSON.stringify(plan),
  });
  if (!r.ok) throw new Error("import failed");
  return r.json();
}

export async function createPlan(
  title: string,
  icon: string,
  description: string,
  base = LOCAL_API_BASE,
  actorId?: string,
  actorAvatarSeed?: string,
  projectId?: string | null,
): Promise<{ id: string }> {
  if (shouldInvokeLocally(base)) {
    return invoke<{ id: string }>("create_plan", { title, icon, description, projectId, actorId, actorAvatarSeed });
  }
  const r = await fetch(`${base}/plans/create`, {
    method: "POST",
    headers: mutationHeaders("rest", undefined, actorId, actorAvatarSeed),
    body: JSON.stringify({ title, icon, description, projectId }),
  });
  if (!r.ok) throw new Error("create plan failed");
  return r.json();
}

export async function addCard(
  planId: string,
  card: {
    id?: string;
    title: string;
    description: string;
    type: string;
    projectId?: string | null;
    files: string[];
    dependencies: string[];
    fileChanges?: Record<string, any>;
    order?: number;
  },
  source: MutationSource = "rest",
  base = LOCAL_API_BASE,
  sessionId?: string | null,
  actorId?: string,
  actorAvatarSeed?: string,
  /** Groups the writes of one step (an undo) into one history entry. */
  txId?: string,
): Promise<{ id: string }> {
  if (shouldInvokeLocally(base)) {
    return invoke<{ id: string }>("add_card", { planId, card, source, actorId, actorAvatarSeed, txId });
  }
  const r = await fetch(`${base}/plans/${planId}/cards`, {
    method: "POST",
    headers: mutationHeaders(source, sessionId, actorId, actorAvatarSeed, txId),
    body: JSON.stringify(card),
  });
  if (!r.ok) throw new Error("add card failed");
  return r.json();
}

export async function updateCard(
  planId: string,
  cardId: string,
  updates: Record<string, any>,
  source: MutationSource = "rest",
  base = LOCAL_API_BASE,
  sessionId?: string | null,
  actorId?: string,
  actorAvatarSeed?: string,
  /** Groups the writes of one step (an undo) into one history entry. */
  txId?: string,
): Promise<void> {
  if (shouldInvokeLocally(base)) {
    await invoke("update_card", { planId, cardId, updates, source, actorId, actorAvatarSeed, txId });
    return;
  }
  const r = await fetch(`${base}/plans/${planId}/cards/${cardId}`, {
    method: "POST",
    headers: mutationHeaders(source, sessionId, actorId, actorAvatarSeed, txId),
    body: JSON.stringify(updates),
  });
  if (!r.ok) throw new Error("update card failed");
}

export async function deleteCard(
  planId: string,
  cardId: string,
  source: MutationSource = "rest",
  base = LOCAL_API_BASE,
  sessionId?: string | null,
  actorId?: string,
  actorAvatarSeed?: string,
  /** Groups the writes of one step (an undo) into one history entry. */
  txId?: string,
): Promise<void> {
  if (shouldInvokeLocally(base)) {
    await invoke("delete_card", { planId, cardId, source, actorId, actorAvatarSeed, txId });
    return;
  }
  const r = await fetch(`${base}/plans/${planId}/cards/${cardId}`, {
    method: "DELETE",
    headers: mutationHeaders(source, sessionId, actorId, actorAvatarSeed, txId),
  });
  if (!r.ok) throw new Error("delete card failed");
}

export async function applyPeerSnapshot(
  expectedPlanId: string,
  plan: Plan,
  positions: Record<string, { x: number; y: number }>,
  feedbacks: Feedback[],
  actorId?: string,
  actorAvatarSeed?: string,
  recordHistory = true,
): Promise<void> {
  if (isTauriRuntime()) {
    await invoke("apply_peer_snapshot", { expectedPlanId, plan, positions, feedbacks, actorId, actorAvatarSeed, recordHistory });
  }
}

/* ---- Projects (desktop only: folders are local to this machine) ---- */

function requireDesktop(action: string): never {
  throw new Error(`${action} needs the FlowPlan desktop app.`);
}

/** Opens the native folder picker; resolves to null when cancelled. */
export async function pickProjectFolder(title?: string, startDir?: string): Promise<string | null> {
  if (!isTauriRuntime()) requireDesktop("Choosing a folder");
  return invoke<string | null>("pick_project_folder", { title, startDir });
}

export async function addProject(path: string): Promise<Project> {
  if (!isTauriRuntime()) requireDesktop("Adding a project");
  return invoke<Project>("add_project", { path });
}

export async function renameProject(projectId: string, name: string): Promise<void> {
  if (!isTauriRuntime()) requireDesktop("Renaming a project");
  await invoke("rename_project", { projectId, name });
}

export async function relinkProject(projectId: string, path: string): Promise<Project> {
  if (!isTauriRuntime()) requireDesktop("Relinking a project");
  return invoke<Project>("relink_project", { projectId, path });
}

export async function removeProject(projectId: string): Promise<void> {
  if (!isTauriRuntime()) requireDesktop("Removing a project");
  await invoke("remove_project", { projectId });
}

export async function setProjectDefaultCli(projectId: string, cli: CliTool | null): Promise<void> {
  if (!isTauriRuntime()) requireDesktop("Changing the default agent");
  await invoke("set_project_default_cli", { projectId, cli });
}

export async function touchProject(projectId: string): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("touch_project", { projectId });
}

export async function setPlanProject(planId: string, projectId: string | null): Promise<void> {
  if (!isTauriRuntime()) requireDesktop("Moving a plan");
  await invoke("set_plan_project", { planId, projectId });
}

export async function checkProjects(): Promise<Record<string, ProjectHealth>> {
  if (!isTauriRuntime()) return {};
  return invoke<Record<string, ProjectHealth>>("check_projects");
}

export async function revealProject(projectId: string): Promise<void> {
  if (!isTauriRuntime()) requireDesktop("Opening a folder");
  await invoke("reveal_project", { projectId });
}

/* ---- Terminal & runs (desktop only) ---- */

export function isDesktop() {
  return isTauriRuntime();
}

export async function detectCliTools(): Promise<CliInfo[]> {
  if (!isTauriRuntime()) return [];
  return invoke<CliInfo[]>("detect_cli_tools");
}

export async function getMcpSettings(): Promise<McpSettings> {
  if (!isTauriRuntime()) return { newFolderPolicy: "create", defaultProjectId: null };
  return invoke<McpSettings>("get_mcp_settings");
}

export async function setMcpSettings(settings: McpSettings): Promise<McpSettings> {
  if (!isTauriRuntime()) requireDesktop("MCP settings");
  return invoke<McpSettings>("set_mcp_settings", { settings });
}

export async function mcpConnectionInfo(): Promise<McpConnectionInfo | null> {
  if (!isTauriRuntime()) return null;
  return invoke<McpConnectionInfo>("mcp_connection_info");
}

export async function getProviderSettings(): Promise<Record<string, ProviderSettings>> {
  if (!isTauriRuntime()) return {};
  return invoke<Record<string, ProviderSettings>>("get_provider_settings");
}

export async function setProviderSettings(tool: CliTool, settings: ProviderSettings): Promise<ProviderSettings> {
  if (!isTauriRuntime()) requireDesktop("Agent settings");
  return invoke<ProviderSettings>("set_provider_settings", { tool, settings });
}

export async function listCliModels(tool: CliTool): Promise<ModelOption[]> {
  if (!isTauriRuntime()) return [];
  return invoke<ModelOption[]>("list_cli_models", { tool });
}

export async function preflightRun(planId: string, cardId: string): Promise<RunPreflight> {
  if (!isTauriRuntime()) requireDesktop("Running a card");
  return invoke<RunPreflight>("preflight_run", { planId, cardId });
}

export async function setCardStatus(
  planId: string,
  cardId: string,
  status: Exclude<RunStatus, "running" | "needs_review">,
  summary?: string,
): Promise<void> {
  if (!isTauriRuntime()) requireDesktop("Changing a card's status");
  await invoke("set_card_status", { planId, cardId, status, summary });
}

export async function mcpServerStatus(): Promise<boolean> {
  if (!isTauriRuntime()) return true;
  return invoke<boolean>("mcp_server_status");
}

export async function revealPath(path: string): Promise<void> {
  if (!isTauriRuntime()) requireDesktop("Opening a folder");
  await invoke("reveal_path", { path });
}

export async function openExternalUrl(url: string): Promise<void> {
  if (!isTauriRuntime()) {
    window.open(url, "_blank", "noopener");
    return;
  }
  await invoke("open_external_url", { url });
}

function bytesChannel(onData: (bytes: Uint8Array) => void) {
  const channel = new Channel<ArrayBuffer | number[]>();
  channel.onmessage = (message) => {
    onData(message instanceof ArrayBuffer ? new Uint8Array(message) : Uint8Array.from(message));
  };
  return channel;
}

export async function ptySpawn(options: {
  tool: SessionTool;
  projectId?: string | null;
  planId?: string | null;
  cardId?: string | null;
  /** A plan chat's opening message. */
  message?: string | null;
  cols: number;
  rows: number;
  onData: (bytes: Uint8Array) => void;
}): Promise<TerminalSessionInfo> {
  if (!isTauriRuntime()) requireDesktop("The terminal");
  const { onData, ...rest } = options;
  return invoke<TerminalSessionInfo>("pty_spawn", { ...rest, onData: bytesChannel(onData) });
}

/** Links a project chat to the plan it created. */
export async function ptyBindPlan(sessionId: string, planId: string, title: string): Promise<TerminalSessionInfo> {
  return invoke<TerminalSessionInfo>("pty_bind_plan", { sessionId, planId, title });
}

export async function ptyAttach(sessionId: string, onData: (bytes: Uint8Array) => void): Promise<TerminalSessionInfo> {
  return invoke<TerminalSessionInfo>("pty_attach", { sessionId, onData: bytesChannel(onData) });
}

export async function ptyWrite(sessionId: string, data: string): Promise<void> {
  await invoke("pty_write", { sessionId, data });
}

export async function ptyResize(sessionId: string, cols: number, rows: number): Promise<void> {
  await invoke("pty_resize", { sessionId, cols, rows });
}

export async function ptyKill(sessionId: string): Promise<void> {
  await invoke("pty_kill", { sessionId });
}

export async function ptyClose(sessionId: string): Promise<void> {
  await invoke("pty_close", { sessionId });
}

export async function ptyList(): Promise<TerminalSessionInfo[]> {
  if (!isTauriRuntime()) return [];
  return invoke<TerminalSessionInfo[]>("pty_list");
}

export async function quitApp(): Promise<void> {
  await invoke("quit_app");
}

export async function resolveFileChange(planId: string, cardId: string, path: string): Promise<ResolvedChange | null> {
  if (!isTauriRuntime()) return null;
  return invoke<ResolvedChange>("resolve_file_change", { planId, cardId, path });
}
