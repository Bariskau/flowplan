export interface Hunk {
  /** A line that identifies where the edit goes (e.g. a function signature). */
  anchor?: string | null;
  startLine?: number | null;
  /** Exact current text being replaced; present for diff-level changes. */
  before?: string | null;
  after: string;
  note?: string | null;
}

export type ChangeType = "create" | "edit" | "delete" | "rename";
export type ChangeLevel = "intent" | "snippet" | "diff" | "full";

export interface FileChange {
  /** Whole proposed file; empty when described by hunks or only a summary. */
  content: string;
  language: string;
  changeType: ChangeType | string;
  summary?: string;
  rationale?: string | null;
  oldPath?: string | null;
  hunks?: Hunk[];
  baseHash?: string | null;
}

export interface ResolvedChange {
  unavailable?: string | null;
  exists: boolean;
  current?: string | null;
  drifted: boolean;
  hunks: { line?: number | null; found: boolean }[];
  patched?: string | null;
}

export interface Card {
  id: string;
  title: string;
  description: string;
  type: "research" | "planning" | "create" | "edit" | "test";
  /** Only set when the card works in a different project than its plan. */
  projectId?: string | null;
  /** Execution state; missing on cards from older files. */
  run?: CardRun;
  /** Earlier runs, newest first. */
  runHistory?: CardRun[];
  files: string[];
  dependencies: string[];
  /** Kind and reason of a dependency, by its id. No note = blocks. */
  dependencyNotes?: Record<string, DependencyNote>;
  fileChanges?: Record<string, FileChange>;
  order?: number;
}

/** blocks: waits for the other card. informs: reads it, does not wait. same_file: same file, one after the other. */
export type DependencyKind = "blocks" | "informs" | "same_file";

export interface DependencyNote {
  kind: DependencyKind;
  reason?: string;
}

export interface Plan {
  id: string;
  title: string;
  icon?: string;
  description: string;
  steps: Card[];
  createdAt: number;
  pinned?: boolean;
  /** The project (folder) the plan belongs to; null = unassigned. */
  projectId?: string | null;
  /** The FlowPlan chat session that created the plan, if one did. */
  createdBy?: string;
}

export type CliTool = "claude" | "codex" | "agy";
export type SessionTool = CliTool | "shell";

export type RunStatus = "pending" | "running" | "done" | "failed" | "skipped" | "needs_review" | "stopped";

export interface CardRun {
  status: RunStatus;
  summary?: string | null;
  startedAt?: number | null;
  finishedAt?: number | null;
  tool?: CliTool | null;
  sessionId?: string | null;
  exitCode?: number | null;
}

export interface CliInfo {
  tool: CliTool;
  label: string;
  installed: boolean;
  path?: string | null;
  version?: string | null;
  mcpReady: boolean;
  installCommand: string;
  docsUrl: string;
  connectCommand: string;
}

export interface TerminalSessionInfo {
  id: string;
  tool: SessionTool;
  title: string;
  cwd: string;
  projectId?: string | null;
  planId?: string | null;
  cardId?: string | null;
  startedAt: number;
  exitCode?: number | null;
}

export interface RunPreflight {
  projectId?: string | null;
  projectName?: string | null;
  projectPath?: string | null;
  otherProjectThanPlan: boolean;
  folderExists: boolean;
  isGitRepo: boolean;
  dirtyFiles?: number | null;
  unfinishedDependencies: { id: string; title: string; status: RunStatus }[];
  runningSessionId?: string | null;
  othersRunningInFolder: string[];
  mcpServerUp: boolean;
  defaultCli?: CliTool | null;
}

/** A folder on disk that plans belong to. Machine-local; never synced to peers. */
export interface Project {
  id: string;
  name: string;
  path: string;
  createdAt: number;
  lastOpenedAt: number;
  defaultCli?: CliTool | null;
}

export interface ProjectHealth {
  exists: boolean;
  isDir: boolean;
  isGitRepo: boolean;
}

export interface Feedback {
  id: string;
  cardId: string;
  type: "question" | "directive" | "issue";
  text: string;
  answer: string | null;
  timestamp: number;
  read?: boolean;
  ownerUserId?: string;
  ownerUsername?: string;
  ownerAvatarSeed?: string;
  /** Closed by the user. */
  resolved?: boolean;
  /** Typed into a live agent session when it was sent. */
  sentToAgent?: boolean;
  /** The thread after `text` and the first `answer`, oldest first. */
  replies?: FeedbackReply[];
}

export interface FeedbackReply {
  author: "user" | "agent";
  text: string;
  timestamp: number;
}

export interface AppState {
  projects: Project[];
  plans: Plan[];
  feedbacks: Feedback[];
  positions: Record<string, Record<string, { x: number; y: number }>>;
}

export interface CollabProfile {
  userId: string;
  username: string;
  avatarSeed: string;
}

export interface CollabParticipant {
  sessionId: string;
  userId: string;
  username: string;
  avatarSeed: string;
  isSelf?: boolean;
  isHost?: boolean;
  status?: "active" | "connecting" | "idle";
}

export interface CollabConnectionDefaults {
  serverUrl: string;
  iceServers: string;
  lastJoinRoomId?: string;
  lastJoinSecret?: string;
}

export interface ConnectPlanDraft {
  mode: "host" | "join";
  serverUrl: string;
  iceServers: string;
  roomId: string;
  joinSecret: string;
}

export interface CollabSession {
  transport: "p2p";
  status: "hosting" | "joined";
  serverUrl: string;
  iceServers: RTCIceServer[];
  roomId: string;
  joinSecret?: string | null;
  planId: string;
  planTitle: string;
  selfSessionId: string;
  participants: CollabParticipant[];
  snapshot?: {
    plan: Plan;
    positions: Record<string, { x: number; y: number }>;
    feedbacks: Feedback[];
  } | null;
  snapshotHash?: string;
  createdAt: number;
}

export interface CollabTransportState {
  signal: "connecting" | "connected" | "reconnecting" | "disconnected";
  peer: "idle" | "connecting" | "connected" | "failed";
}

export interface CardSummary {
  id: string;
  title: string;
  type: string;
  descriptionLen: number;
  filesCount: number;
  files: string[];
  dependencies: string[];
}

export interface HistoryDiff {
  added: CardSummary[];
  removed: CardSummary[];
  modified: { before: CardSummary; after: CardSummary }[];
}

export type HistoryActor = "ui" | "agent" | "collab" | "system";
export type HistorySource = "rest" | "mcp" | "undo" | "redo" | "system";
export type HistoryChangeKind = "plan_created" | "card_added" | "card_removed" | "card_updated";

export interface HistoryPlanSnapshot {
  id: string;
  title: string;
  icon: string;
  description: string;
  createdAt: number;
  pinned: boolean;
  cards: Card[];
  positions: Record<string, { x: number; y: number }>;
}

export interface HistoryChange {
  kind: HistoryChangeKind;
  cardId?: string | null;
  title?: string | null;
  changedFields: string[];
  dependenciesAdded: string[];
  dependenciesRemoved: string[];
  filesAdded: string[];
  filesRemoved: string[];
  fileChangesUpdated: string[];
  before?: Card | null;
  after?: Card | null;
}

export interface HistoryEntry {
  id: string;
  revision: number;
  timestamp: number;
  actor: HistoryActor;
  actorId?: string | null;
  actorAvatarSeed?: string | null;
  source: HistorySource;
  txId: string;
  summary: string;
  changes: HistoryChange[];
  snapshot: HistoryPlanSnapshot;
  action?: string;
  description?: string;
  previousCards?: CardSummary[];
  cards?: CardSummary[];
  previousFullCards?: Card[];
  fullCards?: Card[];
}

export interface PlanHistory {
  planId: string;
  entries: HistoryEntry[];
  total?: number;
  offset?: number;
  limit?: number;
  hasMore?: boolean;
  hasPrevious?: boolean;
}

/** Per-machine defaults a CLI session starts with. Empty means the CLI's own default. */
export interface ProviderSettings {
  model: string;
  effort: string;
  permissionMode: string;
}

export interface ModelOption {
  id: string;
  label: string;
}

export type NewFolderPolicy = "create" | "existing_only";

export interface McpSettings {
  newFolderPolicy: NewFolderPolicy;
  defaultProjectId: string | null;
}

export interface McpConnectionInfo {
  httpUrl: string;
  stdioCommand: string | null;
  stdioArgs: string[];
  claudeDesktopConfig: string | null;
}
