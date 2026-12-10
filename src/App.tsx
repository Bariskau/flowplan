import { useState, useCallback, useEffect, useMemo, useRef, useSyncExternalStore, type Dispatch, type SetStateAction } from "react";
import type {
  Card,
  Plan,
  Feedback,
  FileChange,
  HistoryEntry,
  CollabProfile,
  CollabSession,
  CollabTransportState,
  ConnectPlanDraft,
  Project,
  ProjectHealth,
  CliTool,
} from "./types";
import { latestUserText } from "./lib/feedback";
import * as api from "./lib/api";
import { X } from "@phosphor-icons/react";
import {
  createHostSession,
  createJoinSession,
  loadConnectionDefaults,
  loadStoredProfile,
  saveConnectionDefaults,
  saveStoredProfile,
  sanitizeUsername,
} from "./lib/collab";
import { FlowPlanCollabDoc } from "./lib/collabDoc";
import { FlowPlanPeerSession, type SharedPlanSnapshot } from "./lib/p2p";
import useEscapeClose from "./hooks/useEscapeClose";

import Sidebar from "./components/Sidebar";
import Toolbar from "./components/Toolbar";
import FlowCanvas from "./components/FlowCanvas";
import DetailDrawer from "./components/DetailDrawer";
import CardCompare from "./components/CardCompare";
import EmptyStart from "./components/EmptyStart";
import { getDefaultAgent, useDefaultAgent } from "./lib/defaultAgent";
import { cardReference } from "./lib/cardRefs";
import HistoryPanel from "./components/HistoryPanel";
import { createWriteClock, takeBackAction } from "./lib/undoStack";
import CodeViewer from "./components/CodeViewer";
import NewPlanModal from "./components/NewPlanModal";
import NewCardModal from "./components/NewCardModal";
import SettingsModal from "./components/SettingsModal";
import ConnectPlanModal from "./components/ConnectPlanModal";
import AvatarGroup from "./components/AvatarGroup";
import CollabCursorLayer from "./components/CollabCursorLayer";
import Button from "./components/ui/Button";
import ConfirmDialog from "./components/ui/ConfirmDialog";
import TerminalPanel, { TOOL_LABEL } from "./components/TerminalPanel";
import { CUSTOM_CHROME, OVERLAY_TITLEBAR } from "./lib/platform";
import WindowControls from "./components/ui/WindowControls";
import { Sheet } from "./components/ui/Sheet";
import { SidebarSimple } from "@phosphor-icons/react";
import { RunSection, usePlanRun, useRunFlow } from "./components/RunFlow";
import { terminals } from "./lib/terminals";

const SIDEBAR_MIN = 210;
const SIDEBAR_MAX = 380;
const EMPTY_STEPS: Card[] = [];
const EMPTY_PLAN_POSITIONS: Record<string, { x: number; y: number }> = {};
const EMPTY_FEEDBACK_COUNTS: Record<string, number> = {};
const EMPTY_FEEDBACK_TYPES: Record<string, string[]> = {};
const HISTORY_PAGE_LIMIT = 100;
const CURSOR_SEND_INTERVAL_MS = 120;
const CURSOR_STALE_TIMEOUT_MS = 30_000;
const UI_UNDO_STACK_LIMIT = 10;

type PlanPositions = Record<string, { x: number; y: number }>;
type CollabSessionMap = Record<string, CollabSession>;
type CollabTransportStateMap = Record<string, CollabTransportState>;
type CursorPresence = { x: number; y: number; active: boolean; lastUpdated: number };
type CursorPresenceMap = Record<string, Record<string, CursorPresence>>;
type CanvasFrame = { left: number; top: number; width: number; height: number };
type CanvasViewport = { x: number; y: number; zoom: number };
type UndoStackBehavior = "preserve" | "invalidate" | "ignore";
type DisconnectedFork = {
  roomId: string;
  planId: string;
  planTitle: string;
  baselineSignature: string | null;
  disconnectedAt: number;
};

type BaseUiUndoAction = {
  planId: string;
  beforePlan: Plan;
  afterPlan: Plan;
  beforePositions: PlanPositions;
  afterPositions: PlanPositions;
  beforeSelectedCardId: string | null;
  afterSelectedCardId: string | null;
  collabRoomId?: string | null;
  collabRevision?: number | null;
};

type UiUndoAction =
  | (BaseUiUndoAction & {
      kind: "card_add";
      card: Card;
    })
  | (BaseUiUndoAction & {
      kind: "card_delete";
      card: Card;
      restoredDependencies: Array<{ cardId: string; dependencies: string[] }>;
    })
  | (BaseUiUndoAction & {
      kind: "dependency_add" | "dependency_remove";
      sourceId: string;
      targetId: string;
      beforeDependencies: string[];
      afterDependencies: string[];
    });

function arePositionsEqual(
  prev: Record<string, { x: number; y: number }>,
  next: Record<string, { x: number; y: number }>,
) {
  const prevIds = Object.keys(prev);
  const nextIds = Object.keys(next);
  if (prevIds.length !== nextIds.length) return false;
  return prevIds.every((id) => {
    const prevPos = prev[id];
    const nextPos = next[id];
    return !!nextPos && prevPos.x === nextPos.x && prevPos.y === nextPos.y;
  });
}

function mergePositions(
  prev: Record<string, Record<string, { x: number; y: number }>>,
  next: Record<string, Record<string, { x: number; y: number }>>,
) {
  const nextPlanIds = Object.keys(next);
  let changed = nextPlanIds.length !== Object.keys(prev).length;
  const merged: Record<string, Record<string, { x: number; y: number }>> = {};

  nextPlanIds.forEach((planId) => {
    const prevPlanPositions = prev[planId];
    const nextPlanPositions = next[planId] ?? EMPTY_PLAN_POSITIONS;
    if (prevPlanPositions && arePositionsEqual(prevPlanPositions, nextPlanPositions)) {
      merged[planId] = prevPlanPositions;
      return;
    }
    merged[planId] = nextPlanPositions;
    changed = true;
  });

  return changed ? merged : prev;
}

function cloneValue<T>(value: T): T {
  return structuredClone(value);
}

/** Collab snapshots carry no project folders (they are machine-local), so a
 *  shared plan keeps this machine's project assignment. */
function runStamp(card: Card | undefined) {
  return Math.max(card?.run?.startedAt ?? 0, card?.run?.finishedAt ?? 0);
}

/** Project folders are machine-local; so is a run this machine started. */
function withLocalProjects(shared: Plan, local: Plan | undefined): Plan {
  if (!local) return { ...shared, projectId: null };
  const localCards = new Map(local.steps.map((card) => [card.id, card]));
  return {
    ...shared,
    projectId: local.projectId ?? null,
    steps: shared.steps.map((card) => {
      const mine = localCards.get(card.id);
      const run = mine?.run && (mine.run.sessionId || runStamp(mine) > runStamp(card)) ? mine.run : card.run;
      return { ...card, projectId: mine?.projectId ?? null, run };
    }),
  };
}


function normalizePlan(plan: Plan | null) {
  if (!plan) return null;
  return {
    id: plan.id,
    title: plan.title,
    icon: plan.icon ?? "",
    description: plan.description,
    createdAt: plan.createdAt,
    pinned: !!plan.pinned,
    projectId: plan.projectId ?? null,
    steps: plan.steps.map((card) => ({
      id: card.id,
      title: card.title,
      description: card.description,
      type: card.type,
      projectId: card.projectId ?? null,
      files: [...card.files],
      dependencies: [...card.dependencies],
      dependencyNotes: Object.keys(card.dependencyNotes ?? {})
        .sort()
        .map((id) => [id, card.dependencyNotes?.[id] ?? null]),
      order: card.order ?? 0,
      fileChanges: Object.keys(card.fileChanges ?? {})
        .sort()
        .map((path) => {
          const change = card.fileChanges?.[path];
          return [path, change ?? null];
        }),
    })),
  };
}

function normalizePositions(positions: PlanPositions) {
  return Object.keys(positions)
    .sort()
    .map((id) => [id, { x: positions[id].x, y: positions[id].y }]);
}

function buildPlanSignature(plan: Plan | null, positions: PlanPositions) {
  if (!plan) return null;
  return JSON.stringify({
    plan: normalizePlan(plan),
    positions: normalizePositions(positions),
  });
}

function normalizeFeedback(feedback: Feedback) {
  return {
    id: feedback.id,
    cardId: feedback.cardId,
    type: feedback.type,
    text: feedback.text,
    answer: feedback.answer,
    timestamp: feedback.timestamp,
    read: !!feedback.read,
    ownerUserId: feedback.ownerUserId ?? "",
    ownerUsername: feedback.ownerUsername ?? "",
    ownerAvatarSeed: feedback.ownerAvatarSeed ?? "",
  };
}

function feedbacksForPlan(plan: Plan | null, feedbacks: Feedback[]) {
  if (!plan) return [];
  const planCardIds = new Set(plan.steps.map((card) => card.id));
  return feedbacks
    .filter((feedback) => planCardIds.has(feedback.cardId))
    .sort((left, right) => left.timestamp - right.timestamp || left.id.localeCompare(right.id));
}

function mergeFeedbacksForPlan(prev: Feedback[], nextPlan: Plan, nextFeedbacks: Feedback[], previousPlan?: Plan | null) {
  const planCardIds = new Set([
    ...nextPlan.steps.map((card) => card.id),
    ...(previousPlan?.steps.map((card) => card.id) ?? []),
  ]);
  return [...prev.filter((feedback) => !planCardIds.has(feedback.cardId)), ...nextFeedbacks];
}

function buildSharedSnapshotSignature(snapshot: SharedPlanSnapshot | null) {
  if (!snapshot) return null;
  return JSON.stringify({
    plan: normalizePlan(snapshot.plan),
    runs: snapshot.plan.steps.map((card) => [card.id, card.run?.status ?? "pending", card.run?.summary ?? null]),
    positions: normalizePositions(snapshot.positions),
    feedbacks: [...snapshot.feedbacks]
      .sort((left, right) => left.timestamp - right.timestamp || left.id.localeCompare(right.id))
      .map(normalizeFeedback),
  });
}

/** What a resend or reply types into the session: the latest words, with the thread's start for context. */
function replyForAgent(feedback: Feedback): string {
  const latest = latestUserText(feedback);
  if (latest === feedback.text) return feedback.text;
  const start = feedback.text.length > 120 ? `${feedback.text.slice(0, 117)}…` : feedback.text;
  return `following up on "${start}": ${latest}`;
}

function cardToAddPayload(card: Card) {
  return {
    id: card.id,
    title: card.title,
    description: card.description,
    type: card.type,
    projectId: card.projectId ?? null,
    files: card.files,
    dependencies: card.dependencies,
    dependencyNotes: card.dependencyNotes ?? {},
    fileChanges: card.fileChanges ?? {},
    order: card.order,
  };
}

function applyCollabSnapshotToLocalState(
  session: CollabSession,
  setPlans: Dispatch<SetStateAction<Plan[]>>,
  setPositions: Dispatch<SetStateAction<Record<string, Record<string, { x: number; y: number }>>>>,
  setFeedbacks: Dispatch<SetStateAction<Feedback[]>>,
  previousPlan?: Plan | null,
) {
  const snapshot = session.snapshot;
  if (!snapshot) return;

  setPlans((prev) => {
    const exists = prev.some((candidate) => candidate.id === snapshot.plan.id);
    if (exists) {
      return prev.map((candidate) => (candidate.id === snapshot.plan.id ? snapshot.plan : candidate));
    }
    return [snapshot.plan, ...prev];
  });

  setPositions((prev) => ({
    ...prev,
    [snapshot.plan.id]: snapshot.positions,
  }));
  setFeedbacks((prev) => mergeFeedbacksForPlan(prev, snapshot.plan, snapshot.feedbacks ?? [], previousPlan));
}

function mergeUndoPositions(
  action: UiUndoAction,
  direction: "undo" | "redo",
  currentPositions: PlanPositions,
): PlanPositions {
  const nextPositions = cloneValue(currentPositions);

  switch (action.kind) {
    case "dependency_add":
    case "dependency_remove":
      return nextPositions;

    case "card_add":
      if (direction === "undo") {
        delete nextPositions[action.card.id];
        return nextPositions;
      }
      if (action.afterPositions[action.card.id]) {
        nextPositions[action.card.id] = cloneValue(action.afterPositions[action.card.id]);
      }
      return nextPositions;

    case "card_delete":
      if (direction === "undo") {
        const restoredPosition = action.beforePositions[action.card.id];
        if (restoredPosition) {
          nextPositions[action.card.id] = cloneValue(restoredPosition);
        }
        return nextPositions;
      }
      delete nextPositions[action.card.id];
      return nextPositions;
  }
}

function keepLastUndoActions(actions: UiUndoAction[], nextAction: UiUndoAction) {
  return [...actions.slice(-(UI_UNDO_STACK_LIMIT - 1)), nextAction];
}

export default function App() {
  const [plans, setPlans] = useState<Plan[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectHealth, setProjectHealth] = useState<Record<string, ProjectHealth>>({});
  const [newPlanProjectId, setNewPlanProjectId] = useState<string | null>(null);
  const [feedbacks, setFeedbacks] = useState<Feedback[]>([]);
  const [positions, setPositions] = useState<Record<string, Record<string, { x: number; y: number }>>>({});
  const [profile, setProfile] = useState<CollabProfile>(() => loadStoredProfile());
  const [collabSessions, setCollabSessions] = useState<CollabSessionMap>({});
  const [collabTransportStates, setCollabTransportStates] = useState<CollabTransportStateMap>({});
  const [cursorPresences, setCursorPresences] = useState<CursorPresenceMap>({});
  const [disconnectedForks, setDisconnectedForks] = useState<Record<string, DisconnectedFork>>({});
  const [collabBusy, setCollabBusy] = useState(false);
  const [activePlanId, setActivePlanId] = useState<string | null>(null);
  const [selectedCardId, setSelectedCardId] = useState<string | null>(null);
  const [connected, setConnected] = useState(false);
  const [codeViewer, setCodeViewer] = useState<{ path: string; change: FileChange; cardId: string } | null>(null);
  const [histOpen, setHistOpen] = useState(false);
  const [terminalOpen, setTerminalOpen] = useState(false);
  // Re-render when terminal sessions start or end (the chat a card can go to).
  useSyncExternalStore(terminals.subscribe, terminals.getVersion);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => localStorage.getItem("flowplan.sidebar.collapsed") === "1");
  const [sidebarWidth, setSidebarWidth] = useState(() => {
    const saved = Number(localStorage.getItem("flowplan.sidebar.width"));
    return Number.isFinite(saved) && saved >= SIDEBAR_MIN && saved <= SIDEBAR_MAX ? saved : 260;
  });
  const [sidebarResizing, setSidebarResizing] = useState(false);
  const [agentWidth, setAgentWidthState] = useState(() => {
    const saved = Number(localStorage.getItem("flowplan.agent.width"));
    return Number.isFinite(saved) && saved >= 380 ? saved : 560;
  });
  const setAgentWidth = useCallback((width: number) => {
    setAgentWidthState(width);
    localStorage.setItem("flowplan.agent.width", String(width));
  }, []);
  const toggleSidebar = useCallback(() => {
    setSidebarCollapsed((collapsed) => {
      localStorage.setItem("flowplan.sidebar.collapsed", collapsed ? "0" : "1");
      return !collapsed;
    });
  }, []);
  const startSidebarResize = useCallback(
    (event: React.PointerEvent) => {
      event.preventDefault();
      const startX = event.clientX;
      const startWidth = sidebarWidth;
      setSidebarResizing(true);
      const onMove = (move: PointerEvent) => {
        setSidebarWidth(Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, startWidth + move.clientX - startX)));
      };
      const onUp = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        setSidebarResizing(false);
        setSidebarWidth((width) => {
          localStorage.setItem("flowplan.sidebar.width", String(width));
          return width;
        });
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    },
    [sidebarWidth],
  );
  const [quitPrompt, setQuitPrompt] = useState<number | null>(null);
  const pollNowRef = useRef<() => void>(() => {});
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [selectedHistoryEntryId, setSelectedHistoryEntryId] = useState<string | null>(null);
  const [oldCard, setOldCard] = useState<Card | null>(null);
  const [histCard, setHistCard] = useState<Card | null>(null);
  const [undoStack, setUndoStack] = useState<UiUndoAction[]>([]);
  const [redoStack, setRedoStack] = useState<UiUndoAction[]>([]);
  const [undoRedoBusy, setUndoRedoBusy] = useState(false);
  const [newPlanModal, setNewPlanModal] = useState(false);
  const [newCardModal, setNewCardModal] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState<"profile" | "agents" | "mcp" | "collab">("profile");
  const [connectModalOpen, setConnectModalOpen] = useState(false);
  const [toast, setToast] = useState<{ text: string; file: string; error?: boolean } | null>(null);
  const [rejoinPrompt, setRejoinPrompt] = useState<{ draft: ConnectPlanDraft; fork: DisconnectedFork } | null>(null);
  const [canvasFrame, setCanvasFrame] = useState<CanvasFrame | null>(null);
  const [canvasViewport, setCanvasViewport] = useState<CanvasViewport | null>(null);
  const toastTimeoutRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const exportSvgRef = useRef<(() => Promise<Blob | null>) | null>(null);
  const [dialog, setDialog] = useState<{ title: string; message: string } | null>(null);

  useEscapeClose(() => setDialog(null), !!dialog);
  useEscapeClose(() => setRejoinPrompt(null), !!rejoinPrompt);

  const showToast = useCallback((text: string, file: string, error = false) => {
    if (toastTimeoutRef.current) clearTimeout(toastTimeoutRef.current);
    setToast({ text, file, error });
    toastTimeoutRef.current = setTimeout(() => setToast(null), 4000);
  }, []);

  const showCollabDialog = useCallback((title: string, message: string) => {
    if (toastTimeoutRef.current) clearTimeout(toastTimeoutRef.current);
    setToast(null);
    setDialog({ title, message });
  }, []);

  // Listen for Tauri dialog events via CustomEvent
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (detail?.title || detail?.message) setDialog(detail);
    };
    window.addEventListener("fp-dialog", handler);
    return () => window.removeEventListener("fp-dialog", handler);
  }, []);

  useEffect(() => {
    void api.takeStartupWarning().then((message) => {
      if (message) setDialog({ title: "FlowPlan started with a problem", message });
    });
  }, []);

  useEffect(() => {
    saveStoredProfile(profile);
  }, [profile]);

  useEffect(() => {
    return () => {
      if (toastTimeoutRef.current) {
        clearTimeout(toastTimeoutRef.current);
      }
    };
  }, []);

  // Disable right-click
  useEffect(() => {
    const prevent = (e: MouseEvent) => e.preventDefault();
    document.addEventListener("contextmenu", prevent);
    return () => document.removeEventListener("contextmenu", prevent);
  }, []);

  const activePlanIdRef = useRef(activePlanId);
  activePlanIdRef.current = activePlanId;
  const selectedCardIdRef = useRef(selectedCardId);
  selectedCardIdRef.current = selectedCardId;
  const plansRef = useRef(plans);
  plansRef.current = plans;
  const feedbacksRef = useRef(feedbacks);
  feedbacksRef.current = feedbacks;
  const positionsRef = useRef(positions);
  positionsRef.current = positions;
  const lastPlanSignatureRef = useRef<string | null>(null);
  const lastUndoPreservingSignatureRef = useRef<string | null>(null);
  const undoStackRef = useRef<UiUndoAction[]>([]);
  const redoStackRef = useRef<UiUndoAction[]>([]);
  const collabSessionsRef = useRef(collabSessions);
  collabSessionsRef.current = collabSessions;
  const disconnectedForksRef = useRef(disconnectedForks);
  disconnectedForksRef.current = disconnectedForks;
  const collabDocsRef = useRef<Record<string, FlowPlanCollabDoc>>({});
  const collabDocUnsubsRef = useRef<Record<string, () => void>>({});
  const peerSessionsRef = useRef<Record<string, FlowPlanPeerSession>>({});
  const collabRevisionsRef = useRef<Record<string, number>>({});
  const applyingPeerSnapshotRoomsRef = useRef<Record<string, boolean>>({});
  const lastPeerSnapshotSignaturesRef = useRef<Record<string, string | null>>({});
  const lastLocalCollabSyncSignaturesRef = useRef<Record<string, string | null>>({});
  const pendingPlanMutationSignaturesRef = useRef<Record<string, string>>({});
  const writeClockRef = useRef(createWriteClock());
  const historyLoadGenerationRef = useRef(0);

  const invalidateUndoRedoStacks = useCallback(() => {
    lastUndoPreservingSignatureRef.current = null;
    if (undoStackRef.current.length === 0 && redoStackRef.current.length === 0) return;
    setUndoStack([]);
    setRedoStack([]);
  }, []);

  const invalidateUndoRedoIfExternalPlanChange = useCallback((
    nextPlanId: string | null | undefined,
    nextPlan: Plan | null,
    nextPositions: PlanPositions,
  ) => {
    if (!nextPlanId) return;
    const currentPlan = plansRef.current.find((candidate) => candidate.id === nextPlanId) ?? null;
    const currentPositions = positionsRef.current[nextPlanId] ?? EMPTY_PLAN_POSITIONS;
    const currentSignature = buildPlanSignature(currentPlan, currentPositions);
    const nextSignature = buildPlanSignature(nextPlan, nextPositions);
    if (!currentSignature || !nextSignature || currentSignature === nextSignature) return;
    const pendingSignature = pendingPlanMutationSignaturesRef.current[nextPlanId];
    if (pendingSignature) {
      if (nextSignature === pendingSignature) {
        delete pendingPlanMutationSignaturesRef.current[nextPlanId];
      }
      return;
    }
    if (nextSignature === lastUndoPreservingSignatureRef.current) return;
    invalidateUndoRedoStacks();
  }, [invalidateUndoRedoStacks]);

  const apiBaseForPlan = useCallback((_planId: string | null | undefined) => {
    return api.LOCAL_API_BASE;
  }, []);

  const sessionIdForPlan = useCallback((_planId: string | null | undefined) => {
    return undefined;
  }, []);

  const buildUndoGuardContext = useCallback((planId: string) => {
    const session = Object.values(collabSessionsRef.current).find((candidate) => candidate.planId === planId) ?? null;
    if (!session) {
      return {
        collabRoomId: null,
        collabRevision: null,
      };
    }

    return {
      collabRoomId: session.roomId,
      collabRevision: collabRevisionsRef.current[session.roomId] ?? 0,
    };
  }, []);

  const isUndoActionSafe = useCallback((action?: UiUndoAction | null) => {
    if (!action) return false;
    if (!action.collabRoomId) return true;
    const session = collabSessionsRef.current[action.collabRoomId];
    if (!session) return true;
    if (session.planId && session.planId !== action.planId) return false;
    const currentRevision = collabRevisionsRef.current[action.collabRoomId] ?? 0;
    const actionRevision = action.collabRevision ?? 0;
    return currentRevision === actionRevision;
  }, []);

  const markPendingPlanMutation = useCallback((planId: string, nextPlan: Plan, nextPositions: PlanPositions) => {
    writeClockRef.current.tick();
    const signature = buildPlanSignature(nextPlan, nextPositions);
    if (!signature) return null;
    pendingPlanMutationSignaturesRef.current[planId] = signature;
    return signature;
  }, []);

  /** Clears the pending mark this write set, but not one a newer write set since. */
  const clearPendingPlanMutation = useCallback((planId: string, expectedSignature: string | null) => {
    const currentSignature = pendingPlanMutationSignaturesRef.current[planId];
    if (!currentSignature || currentSignature !== expectedSignature) return;
    delete pendingPlanMutationSignaturesRef.current[planId];
  }, []);

  const buildPeerSnapshot = useCallback((planId?: string | null): SharedPlanSnapshot | null => {
    const resolvedPlanId = planId ?? activePlanIdRef.current;
    if (!resolvedPlanId) return null;
    const nextPlan = plansRef.current.find((candidate) => candidate.id === resolvedPlanId);
    if (!nextPlan) return null;
    return {
      plan: cloneValue(nextPlan),
      positions: cloneValue(positionsRef.current[resolvedPlanId] ?? EMPTY_PLAN_POSITIONS),
      feedbacks: cloneValue(feedbacksForPlan(nextPlan, feedbacksRef.current)),
    };
  }, []);

  const getCollabSessionForPlanId = useCallback((planId?: string | null) => {
    if (!planId) return null;
    return Object.values(collabSessionsRef.current).find((session) => session.planId === planId) ?? null;
  }, []);

  const resolveParticipantLabel = useCallback((roomId: string, sessionId?: string | null) => {
    if (!sessionId) return undefined;
    return collabSessionsRef.current[roomId]?.participants.find((participant) => participant.sessionId === sessionId)?.username;
  }, []);
  const resolveParticipantAvatarSeed = useCallback((roomId: string, sessionId?: string | null) => {
    if (!sessionId) return undefined;
    return collabSessionsRef.current[roomId]?.participants.find((participant) => participant.sessionId === sessionId)?.avatarSeed;
  }, []);

  const isTerminalCollabError = useCallback((message: string) => {
    const normalized = message.trim().toLowerCase();
    return [
      "room not found",
      "invalid join secret",
      "room already exists",
      "room is full",
      "session already connected",
      "missing required signaling parameters",
      "join secret must be at least",
    ].some((fragment) => normalized.includes(fragment));
  }, []);

  const describeCollabError = useCallback((message: string) => {
    const normalized = message.trim().toLowerCase();
    if (normalized.includes("room not found")) {
      return {
        title: "Room Not Found",
        message: "The host room is not live right now. Ask the host to start the session again and then rejoin with the latest room id and secret.",
      };
    }
    if (normalized.includes("invalid join secret")) {
      return {
        title: "Invalid Secret",
        message: "That room exists, but the secret does not match. Copy the latest secret from the host and try again.",
      };
    }
    if (normalized.includes("room already exists")) {
      return {
        title: "Room Already Exists",
        message: "This room id is already hosting another session. Use a different room id or disconnect the existing host first.",
      };
    }
    if (normalized.includes("room is full")) {
      return {
        title: "Room Is Full",
        message: "This collaboration room already reached the participant limit. Disconnect someone first or host a new room.",
      };
    }
    if (normalized.includes("session already connected")) {
      return {
        title: "Session Already Connected",
        message: "This device session is already attached to the room. Disconnect the existing session or retry after a refresh.",
      };
    }
    return {
      title: "Connection Error",
      message,
    };
  }, []);

  const destroyCollabRoom = useCallback((roomId: string) => {
    peerSessionsRef.current[roomId]?.destroy();
    delete peerSessionsRef.current[roomId];

    collabDocUnsubsRef.current[roomId]?.();
    delete collabDocUnsubsRef.current[roomId];

    collabDocsRef.current[roomId]?.destroy();
    delete collabDocsRef.current[roomId];

    delete collabRevisionsRef.current[roomId];
    delete applyingPeerSnapshotRoomsRef.current[roomId];
    delete lastPeerSnapshotSignaturesRef.current[roomId];
    setCollabTransportStates((prev) => {
      if (!prev[roomId]) return prev;
      const next = { ...prev };
      delete next[roomId];
      return next;
    });
    setCursorPresences((prev) => {
      if (!prev[roomId]) return prev;
      const next = { ...prev };
      delete next[roomId];
      return next;
    });
  }, []);

  const clearDisconnectedFork = useCallback((roomId: string) => {
    setDisconnectedForks((prev) => {
      if (!prev[roomId]) return prev;
      const next = { ...prev };
      delete next[roomId];
      return next;
    });
  }, []);

  const rememberDisconnectedFork = useCallback((session: CollabSession) => {
    if (session.status !== "joined" || !session.planId) return;
    const currentPlan = plansRef.current.find((candidate) => candidate.id === session.planId) ?? session.snapshot?.plan ?? null;
    if (!currentPlan) return;
    const currentPositions =
      positionsRef.current[session.planId] ?? session.snapshot?.positions ?? EMPTY_PLAN_POSITIONS;
    setDisconnectedForks((prev) => ({
      ...prev,
      [session.roomId]: {
        roomId: session.roomId,
        planId: session.planId,
        planTitle: currentPlan.title,
        baselineSignature: buildPlanSignature(currentPlan, currentPositions),
        disconnectedAt: Date.now(),
      },
    }));
  }, []);

  const isDisconnectedForkDirty = useCallback((fork: DisconnectedFork) => {
    const currentPlan = plansRef.current.find((candidate) => candidate.id === fork.planId) ?? null;
    if (!currentPlan) return false;
    const currentPositions = positionsRef.current[fork.planId] ?? EMPTY_PLAN_POSITIONS;
    return buildPlanSignature(currentPlan, currentPositions) !== fork.baselineSignature;
  }, []);

  const applyPeerSnapshot = useCallback((
    roomId: string,
    snapshot: SharedPlanSnapshot,
    revision: number,
    actorId?: string,
    actorAvatarSeed?: string,
    recordHistory = true,
  ) => {
    const roomSession = collabSessionsRef.current[roomId];
    if (!roomSession) return;
    // A room is bound to one plan. A joiner binds on its first snapshot, and that
    // snapshot may not claim the id of a plan that already exists locally;
    // otherwise a peer could overwrite any local plan by sending its id.
    // Rejoining a room may rebind to the local copy left from that same room.
    const boundPlanId = roomSession.planId || disconnectedForksRef.current[roomId]?.planId || "";
    if (boundPlanId ? snapshot.plan.id !== boundPlanId : plansRef.current.some((candidate) => candidate.id === snapshot.plan.id)) {
      console.warn(`[collab] Ignored a snapshot for plan ${snapshot.plan.id} in room ${roomId}`);
      return;
    }
    const isFirstBinding = !roomSession.planId;
    invalidateUndoRedoIfExternalPlanChange(snapshot.plan.id, snapshot.plan, snapshot.positions);
    const previousPlan = plansRef.current.find((candidate) => candidate.id === snapshot.plan.id) ?? roomSession.snapshot?.plan ?? null;
    const signature = buildSharedSnapshotSignature(snapshot);
    collabRevisionsRef.current[roomId] = revision;
    lastPeerSnapshotSignaturesRef.current[roomId] = signature;
    applyingPeerSnapshotRoomsRef.current[roomId] = true;
    void api.applyPeerSnapshot(snapshot.plan.id, snapshot.plan, snapshot.positions, snapshot.feedbacks, actorId, actorAvatarSeed, recordHistory);
    applyCollabSnapshotToLocalState(
      {
        transport: "p2p",
        status: roomSession.status,
        serverUrl: roomSession.serverUrl,
        iceServers: roomSession.iceServers,
        roomId: roomSession.roomId,
        joinSecret: roomSession.joinSecret ?? null,
        planId: snapshot.plan.id,
        planTitle: snapshot.plan.title,
        selfSessionId: roomSession.selfSessionId,
        participants: roomSession.participants,
        snapshot,
        createdAt: roomSession.createdAt,
      },
      setPlans,
      setPositions,
      setFeedbacks,
      previousPlan,
    );
    setCollabSessions((prev) =>
      prev[roomId]
        ? {
            ...prev,
            [roomId]: {
              ...prev[roomId],
              planId: snapshot.plan.id,
              planTitle: snapshot.plan.title,
              snapshot,
            },
          }
        : prev,
    );
    // Only switch the view when the room first binds; later edits must not pull
    // the user away from whatever plan they are looking at.
    if (isFirstBinding) setActivePlanId(snapshot.plan.id);
    window.setTimeout(() => {
      delete applyingPeerSnapshotRoomsRef.current[roomId];
    }, 0);
  }, [invalidateUndoRedoIfExternalPlanChange]);

  const syncLocalSnapshotToCollab = useCallback((
    planId: string,
    nextPlan: Plan,
    nextPositions: PlanPositions,
    nextFeedbacks?: Feedback[],
  ) => {
    const roomSession = getCollabSessionForPlanId(planId);
    if (!roomSession) return;
    const roomId = roomSession.roomId;
    const snapshot = {
      plan: cloneValue(nextPlan),
      positions: cloneValue(nextPositions),
      feedbacks: cloneValue(nextFeedbacks ?? feedbacksForPlan(nextPlan, feedbacksRef.current)),
    };
    const signature = buildSharedSnapshotSignature(snapshot);
    lastLocalCollabSyncSignaturesRef.current[roomId] = signature;
    setCollabSessions((prev) =>
      prev[roomId]
        ? {
            ...prev,
            [roomId]: {
              ...prev[roomId],
              planId: snapshot.plan.id,
              planTitle: snapshot.plan.title,
              snapshot,
            },
          }
        : prev,
    );
    collabDocsRef.current[roomId]?.syncFromSnapshot(snapshot, { kind: "local-ui" });
  }, [getCollabSessionForPlanId]);

  useEffect(() => {
    undoStackRef.current = undoStack;
  }, [undoStack]);

  useEffect(() => {
    redoStackRef.current = redoStack;
  }, [redoStack]);

  useEffect(() => {
    let alive = true;
    const poll = async () => {
      try {
        const isStale = writeClockRef.current.start();
        const s = await api.fetchState();
        if (!alive) return;
        // Read before a local write landed: it would put the old state back.
        if (isStale()) {
          setConnected(true);
          return;
        }
        const remoteSnapshots = Object.values(collabSessionsRef.current)
          .map((session) => session.snapshot)
          .filter((snapshot): snapshot is SharedPlanSnapshot => !!snapshot);
        const snapshotPlanIds = new Set(remoteSnapshots.map((snapshot) => snapshot.plan.id));
        const collabCardIds = new Set(remoteSnapshots.flatMap((snapshot) => snapshot.plan.steps.map((card) => card.id)));
        const localPlansById = new Map(s.plans.map((candidate) => [candidate.id, candidate]));
        const nextPlans = [
          ...s.plans.filter((candidate) => !snapshotPlanIds.has(candidate.id)),
          ...remoteSnapshots.map((snapshot) => withLocalProjects(snapshot.plan, localPlansById.get(snapshot.plan.id))),
        ];
        const nextProjects = s.projects ?? [];
        setProjects((prev) => (JSON.stringify(prev) === JSON.stringify(nextProjects) ? prev : nextProjects));
        const nextPositions = {
          ...s.positions,
          ...Object.fromEntries(remoteSnapshots.map((snapshot) => [snapshot.plan.id, snapshot.positions])),
        };
        const nextFeedbacks = [
          ...s.feedbacks.filter((feedback) => !collabCardIds.has(feedback.cardId)),
          ...remoteSnapshots.flatMap((snapshot) => snapshot.feedbacks ?? []),
        ];
        const adjustedPositions = { ...nextPositions };
        const adjustedPlans = nextPlans.map((nextPlan) => {
          const pendingSignature = pendingPlanMutationSignaturesRef.current[nextPlan.id];
          if (!pendingSignature) return nextPlan;
          const fetchedPositions = adjustedPositions[nextPlan.id] ?? EMPTY_PLAN_POSITIONS;
          const fetchedSignature = buildPlanSignature(nextPlan, fetchedPositions);
          if (fetchedSignature === pendingSignature) {
            delete pendingPlanMutationSignaturesRef.current[nextPlan.id];
            return nextPlan;
          }
          adjustedPositions[nextPlan.id] = positionsRef.current[nextPlan.id] ?? EMPTY_PLAN_POSITIONS;
          return plansRef.current.find((candidate) => candidate.id === nextPlan.id) ?? nextPlan;
        });

        const currentActivePlanId = activePlanIdRef.current;
        if (currentActivePlanId && !getCollabSessionForPlanId(currentActivePlanId)) {
          const nextActivePlan = adjustedPlans.find((candidate) => candidate.id === currentActivePlanId) ?? null;
          const nextActivePositions = adjustedPositions[currentActivePlanId] ?? EMPTY_PLAN_POSITIONS;
          invalidateUndoRedoIfExternalPlanChange(currentActivePlanId, nextActivePlan, nextActivePositions);
        }

        setPlans((prev) => {
          const prevMap = new Map(prev.map((p) => [p.id, p]));
          const merged = adjustedPlans.map((nextPlan) => {
            const prevPlan = prevMap.get(nextPlan.id);
            return prevPlan && JSON.stringify(prevPlan) === JSON.stringify(nextPlan) ? prevPlan : nextPlan;
          });
          if (merged.length === prev.length && merged.every((plan, index) => plan === prev[index])) return prev;
          return merged;
        });

        setFeedbacks((prev) => (JSON.stringify(prev) === JSON.stringify(nextFeedbacks) ? prev : nextFeedbacks));
        setPositions((prev) => mergePositions(prev, adjustedPositions));

        setConnected(true);
        const currentId = activePlanIdRef.current;
        if (adjustedPlans.length) {
          if (!currentId || !adjustedPlans.some((p) => p.id === currentId)) setActivePlanId(adjustedPlans[0].id);
        } else {
          setActivePlanId(null);
        }
      } catch {
        if (alive) setConnected(false);
      }
    };
    pollNowRef.current = () => void poll();
    poll();
    const iv = setInterval(poll, 2500);
    return () => {
      alive = false;
      clearInterval(iv);
    };
  }, [getCollabSessionForPlanId, invalidateUndoRedoIfExternalPlanChange]);

  // Reset on plan change
  useEffect(() => {
    setSelectedCardId(null);
    setHistOpen(false);
    setSelectedHistoryEntryId(null);
    setOldCard(null);
    setHistCard(null);
    setUndoStack([]);
    setRedoStack([]);
    lastPlanSignatureRef.current = null;
    lastUndoPreservingSignatureRef.current = null;
  }, [activePlanId]);

  // Poll history
  useEffect(() => {
    if (!histOpen || !activePlanId) {
      setHistory([]);
      setSelectedHistoryEntryId(null);
      return;
    }
    let alive = true;
    const load = async () => {
      const generation = historyLoadGenerationRef.current;
      try {
        const h = await api.fetchHistory(activePlanId, {
          limit: HISTORY_PAGE_LIMIT,
          base: apiBaseForPlan(activePlanId),
        });
        // Dropped if the history was cleared while this read was in flight.
        if (!alive || generation !== historyLoadGenerationRef.current) return;
        setHistory(h.entries || []);
        setSelectedHistoryEntryId((prev) =>
          prev && !(h.entries || []).some((entry) => entry.id === prev) ? null : prev,
        );
      } catch {
        if (alive) {
          setHistory([]);
          setSelectedHistoryEntryId(null);
        }
      }
    };
    load();
    const iv = setInterval(load, 3000);
    return () => {
      alive = false;
      clearInterval(iv);
    };
  }, [histOpen, activePlanId]);

  useEffect(() => {
    const activeRoomIds = new Set(Object.keys(collabSessions));

    Object.keys(peerSessionsRef.current).forEach((roomId) => {
      if (activeRoomIds.has(roomId)) return;
      destroyCollabRoom(roomId);
    });

    Object.values(collabSessions).forEach((session) => {
      if (!session.roomId || !session.selfSessionId) return;

      if (!collabDocsRef.current[session.roomId]) {
        const roomId = session.roomId;
        const initialSnapshot =
          session.snapshot ?? (session.status === "hosting" ? buildPeerSnapshot(session.planId) : null);
        const doc = new FlowPlanCollabDoc(initialSnapshot);
        const unsubscribe = doc.onUpdate((update, snapshot, origin) => {
          const signature = buildSharedSnapshotSignature(snapshot);
          lastPeerSnapshotSignaturesRef.current[roomId] = signature;

          setCollabSessions((prev) =>
            prev[roomId]
              ? {
                  ...prev,
                  [roomId]: {
                    ...prev[roomId],
                    planId: snapshot.plan.id,
                    planTitle: snapshot.plan.title,
                    snapshot,
                  },
                }
              : prev,
          );

          if (origin.kind === "peer_state" || origin.kind === "peer_update") {
            const nextRevision = (collabRevisionsRef.current[roomId] ?? 0) + 1;
            applyPeerSnapshot(
              roomId,
              snapshot,
              nextRevision,
              resolveParticipantLabel(roomId, origin.fromSessionId),
              resolveParticipantAvatarSeed(roomId, origin.fromSessionId),
              origin.kind === "peer_update",
            );
          }

          const currentSession = collabSessionsRef.current[roomId];
          const shouldBroadcast =
            origin.kind === "local-ui" ||
            (origin.kind === "peer_update" && currentSession?.status === "hosting");
          if (shouldBroadcast) {
            peerSessionsRef.current[roomId]?.broadcastDocUpdate(
              update,
              origin.kind === "peer_update" ? origin.fromSessionId : currentSession?.selfSessionId,
            );
          }
        });

        collabDocsRef.current[roomId] = doc;
        collabDocUnsubsRef.current[roomId] = unsubscribe;
      }

      if (!peerSessionsRef.current[session.roomId]) {
        const roomId = session.roomId;
        const peer = new FlowPlanPeerSession({
          session,
          getInitialDocUpdate: () => collabDocsRef.current[roomId]?.getStateUpdate() ?? null,
          onParticipants: (participants) => {
            setCollabSessions((prev) =>
              prev[roomId]
                ? {
                    ...prev,
                    [roomId]: {
                      ...prev[roomId],
                      participants,
                    },
                  }
                : prev,
            );
            setCursorPresences((prev) => {
              const roomCursors = prev[roomId];
              if (!roomCursors) return prev;
              const participantIds = new Set(participants.map((participant) => participant.sessionId));
              const nextRoomCursors = Object.fromEntries(
                Object.entries(roomCursors).filter(([sessionId]) => participantIds.has(sessionId)),
              );
              const previousKeys = Object.keys(roomCursors);
              const nextKeys = Object.keys(nextRoomCursors);
              if (
                previousKeys.length === nextKeys.length &&
                previousKeys.every((sessionId) => participantIds.has(sessionId))
              ) {
                return prev;
              }
              return { ...prev, [roomId]: nextRoomCursors };
            });
          },
          onHostAvailabilityChange: (available, graceMs) => {
            const session = collabSessionsRef.current[roomId];
            if (!session || session.status !== "joined") return;
            if (available) {
              showToast("Host reconnected", roomId);
              return;
            }
            const seconds = graceMs ? Math.max(1, Math.round(graceMs / 1000)) : 10;
            showToast("Host disconnected · waiting to recover", `${roomId} · up to ${seconds}s`, true);
          },
          onDocUpdate: (update, _transportPeerSessionId, authorSessionId, kind) => {
            collabDocsRef.current[roomId]?.applyRemoteUpdate(
              update,
              authorSessionId,
              kind === "doc_state" ? "state" : "update",
            );
          },
          onTransportStateChange: (state) => {
            setCollabTransportStates((prev) => {
              const current = prev[roomId];
              if (current && current.signal === state.signal && current.peer === state.peer) {
                return prev;
              }
              return {
                ...prev,
                [roomId]: state,
              };
            });
          },
          onCursor: (cursor, transportPeerSessionId, authorSessionId) => {
            const ownerSessionId = authorSessionId ?? transportPeerSessionId;
            const currentSession = collabSessionsRef.current[roomId];
            if (!ownerSessionId || ownerSessionId === currentSession?.selfSessionId) return;

            setCursorPresences((prev) => {
              const roomCursors = prev[roomId] ?? {};
              const previousCursor = roomCursors[ownerSessionId];
              if (
                previousCursor &&
                previousCursor.x === cursor.x &&
                previousCursor.y === cursor.y &&
                previousCursor.active === cursor.active
              ) {
                return prev;
              }
              return {
                ...prev,
                [roomId]: {
                  ...roomCursors,
                  [ownerSessionId]: {
                    x: cursor.x,
                    y: cursor.y,
                    active: cursor.active,
                    lastUpdated: Date.now(),
                  },
                },
              };
            });

            if (collabSessionsRef.current[roomId]?.status === "hosting") {
              peerSessionsRef.current[roomId]?.broadcastCursor(cursor, ownerSessionId, transportPeerSessionId);
            }
          },
          onRoomClosed: () => {
            const latestSession = collabSessionsRef.current[roomId];
            if (latestSession) {
              rememberDisconnectedFork(latestSession);
            }
            destroyCollabRoom(roomId);
            setCollabSessions((prev) => {
              if (!prev[roomId]) return prev;
              const { [roomId]: _removed, ...rest } = prev;
              return rest;
            });
            showToast(
              latestSession?.status === "joined" ? "Collaboration ended · editing local copy" : "Collaboration ended",
              roomId,
              true,
            );
          },
          onError: (message) => {
            if (isTerminalCollabError(message)) {
              destroyCollabRoom(roomId);
              setCollabSessions((prev) => {
                if (!prev[roomId]) return prev;
                const { [roomId]: _removed, ...rest } = prev;
                return rest;
              });
              const details = describeCollabError(message);
              showCollabDialog(details.title, details.message);
              return;
            }
            showToast(message, roomId, true);
          },
        });
        peerSessionsRef.current[roomId] = peer;
        peer.connect();
      }
    });
  }, [applyPeerSnapshot, buildPeerSnapshot, collabSessions, describeCollabError, destroyCollabRoom, isTerminalCollabError, rememberDisconnectedFork, resolveParticipantAvatarSeed, resolveParticipantLabel, showCollabDialog, showToast]);

  useEffect(() => {
    return () => {
      Object.keys(peerSessionsRef.current).forEach((roomId) => destroyCollabRoom(roomId));
    };
  }, [destroyCollabRoom]);

  const plan = useMemo(() => plans.find((p) => p.id === activePlanId) ?? null, [plans, activePlanId]);
  const steps = plan?.steps ?? EMPTY_STEPS;
  const selectedCard = useMemo(
    () => steps.find((s) => s.id === selectedCardId) ?? null,
    [steps, selectedCardId],
  );
  const collabSessionList = useMemo(() => Object.values(collabSessions), [collabSessions]);
  const collabStatusByPlan = useMemo(
    () =>
      collabSessionList.reduce<Record<string, "hosting" | "joined">>((acc, session) => {
        if (session.planId) acc[session.planId] = session.status;
        return acc;
      }, {}),
    [collabSessionList],
  );
  const collabSessionForPlan = useMemo(
    () => (plan ? collabSessionList.find((session) => session.planId === plan.id) ?? null : null),
    [collabSessionList, plan],
  );
  const collabTransportForPlan = useMemo(
    () => (collabSessionForPlan ? collabTransportStates[collabSessionForPlan.roomId] ?? null : null),
    [collabSessionForPlan, collabTransportStates],
  );
  const pendingCollabSession = useMemo(
    () => collabSessionList.find((session) => !session.planId) ?? null,
    [collabSessionList],
  );
  const connectModalSession = collabSessionForPlan ?? pendingCollabSession;
  const activeUsers = useMemo(() => {
    if (!plan) return [];
    if (collabSessionForPlan) return collabSessionForPlan.participants;
    return [
      {
        sessionId: `local-${profile.userId}`,
        userId: profile.userId,
        username: profile.username,
        avatarSeed: profile.avatarSeed,
        isSelf: true,
        status: "active" as const,
      },
    ];
  }, [collabSessionForPlan, plan, profile]);
  const activeCollabCursors = useMemo(() => {
    if (!collabSessionForPlan) return [];
    const roomCursors = cursorPresences[collabSessionForPlan.roomId] ?? {};

    return collabSessionForPlan.participants
      .filter((participant) => !participant.isSelf)
      .map((participant) => {
        const cursor = roomCursors[participant.sessionId];
        if (!cursor?.active) return null;
        return {
          sessionId: participant.sessionId,
          username: participant.username,
          avatarSeed: participant.avatarSeed,
          x: cursor.x,
          y: cursor.y,
          lastUpdated: cursor.lastUpdated,
        };
      })
      .filter((cursor): cursor is { sessionId: string; username: string; avatarSeed: string; x: number; y: number; lastUpdated: number } => !!cursor)
      .sort((left, right) => left.lastUpdated - right.lastUpdated)
      .map(({ lastUpdated: _lastUpdated, ...cursor }) => cursor);
  }, [collabSessionForPlan, cursorPresences]);
  const currentActorId = useMemo(
    () => sanitizeUsername(profile.username) || profile.userId,
    [profile.userId, profile.username],
  );
  const currentActorAvatarSeed = useMemo(() => profile.avatarSeed, [profile.avatarSeed]);

  const [feedbackCountMap, feedbackTypeMap] = useMemo(() => {
    const counts: Record<string, number> = {};
    const types: Record<string, string[]> = {};
    feedbacks.forEach((f) => {
      counts[f.cardId] = (counts[f.cardId] || 0) + 1;
      if (!types[f.cardId]) types[f.cardId] = [];
      if (!types[f.cardId].includes(f.type)) types[f.cardId].push(f.type);
    });
    return [counts, types] as const;
  }, [feedbacks]);

  const activeHistoryEntry = useMemo(
    () => (histOpen && selectedHistoryEntryId ? history.find((entry) => entry.id === selectedHistoryEntryId) ?? null : null),
    [histOpen, history, selectedHistoryEntryId],
  );
  const historySnapshot = activeHistoryEntry?.snapshot ?? null;

  useEffect(() => {
    if (selectedHistoryEntryId && activeHistoryEntry) return;
    setOldCard(null);
    setHistCard(null);
  }, [activeHistoryEntry, selectedHistoryEntryId]);

  const highlightMap = useMemo<Record<string, "added" | "modified">>(() => {
    if (!activeHistoryEntry) return {};
    const m: Record<string, "added" | "modified"> = {};
    activeHistoryEntry.changes.forEach((change) => {
      const cardId = change.after?.id || change.cardId || null;
      if (!cardId) return;
      if (change.kind === "card_added") {
        m[cardId] = "added";
      } else if (change.kind === "card_updated") {
        m[cardId] = "modified";
      }
    });
    return m;
  }, [activeHistoryEntry]);

  const savedPositions = useMemo(
    () => (activePlanId && positions[activePlanId] ? positions[activePlanId] : EMPTY_PLAN_POSITIONS),
    [activePlanId, positions],
  );
  const currentPlanFeedbacks = useMemo(() => feedbacksForPlan(plan, feedbacks), [feedbacks, plan]);
  const collabPlanSignature = useMemo(
    () =>
      collabSessionForPlan && plan
        ? buildSharedSnapshotSignature({
            plan,
            positions: savedPositions,
            feedbacks: currentPlanFeedbacks,
          })
        : null,
    [collabSessionForPlan, currentPlanFeedbacks, plan, savedPositions],
  );
  useEffect(() => {
    const signature = buildPlanSignature(plan, savedPositions);
    if (!signature) {
      lastPlanSignatureRef.current = null;
      return;
    }

    lastPlanSignatureRef.current = signature;
    if (signature === lastUndoPreservingSignatureRef.current) {
      lastUndoPreservingSignatureRef.current = null;
    }
  }, [plan, savedPositions]);

  useEffect(() => {
    if (!collabSessionForPlan || !plan || !collabPlanSignature) return;
    const roomId = collabSessionForPlan.roomId;
    if (applyingPeerSnapshotRoomsRef.current[roomId]) return;
    if (lastPeerSnapshotSignaturesRef.current[roomId] === collabPlanSignature) return;
    if (lastLocalCollabSyncSignaturesRef.current[roomId] === collabPlanSignature) {
      delete lastLocalCollabSyncSignaturesRef.current[roomId];
      return;
    }

    const snapshot = {
      plan: cloneValue(plan),
      positions: cloneValue(savedPositions),
      feedbacks: cloneValue(currentPlanFeedbacks),
    };
    lastPeerSnapshotSignaturesRef.current[roomId] = collabPlanSignature;
    setCollabSessions((prev) =>
      prev[roomId]
        ? {
            ...prev,
            [roomId]: {
              ...prev[roomId],
              planId: snapshot.plan.id,
              planTitle: snapshot.plan.title,
              snapshot,
            },
          }
        : prev,
    );
    collabDocsRef.current[roomId]?.syncFromSnapshot(snapshot, { kind: "local-ui" });
  }, [collabPlanSignature, collabSessionForPlan, currentPlanFeedbacks, plan, savedPositions]);

  useEffect(() => {
    if (!collabSessionForPlan || !canvasViewport) return;

    const roomId = collabSessionForPlan.roomId;
    const selfSessionId = collabSessionForPlan.selfSessionId;
    let lastSentAt = 0;
    let lastX = 0;
    let lastY = 0;
    let active = false;
    let pendingCursor: { x: number; y: number; active: boolean } | null = null;
    let pendingTimer: number | null = null;

    const sendCursor = (x: number, y: number, nextActive: boolean) => {
      lastX = x;
      lastY = y;
      active = nextActive;
      lastSentAt = performance.now();
      peerSessionsRef.current[roomId]?.broadcastCursor({ x, y, active: nextActive }, selfSessionId);
    };

    const clearPending = () => {
      if (pendingTimer) {
        window.clearTimeout(pendingTimer);
        pendingTimer = null;
      }
    };

    const flushPending = () => {
      clearPending();
      if (!pendingCursor) return;
      const next = pendingCursor;
      pendingCursor = null;
      sendCursor(next.x, next.y, next.active);
    };

    const scheduleCursor = (x: number, y: number, nextActive: boolean) => {
      pendingCursor = { x, y, active: nextActive };
      const now = performance.now();
      const wait = Math.max(0, CURSOR_SEND_INTERVAL_MS - (now - lastSentAt));
      if (wait === 0) {
        flushPending();
        return;
      }
      if (pendingTimer) return;
      pendingTimer = window.setTimeout(() => {
        flushPending();
      }, wait);
    };

    const handlePointerMove = (event: PointerEvent) => {
      const rect = canvasFrame;
      const viewport = canvasViewport;
      if (!rect || !viewport || rect.width <= 0 || rect.height <= 0 || viewport.zoom <= 0) return;
      if (
        event.clientX < rect.left ||
        event.clientX > rect.left + rect.width ||
        event.clientY < rect.top ||
        event.clientY > rect.top + rect.height
      ) {
        handleInactive();
        return;
      }
      const localX = event.clientX - rect.left;
      const localY = event.clientY - rect.top;
      const x = (localX - viewport.x) / viewport.zoom;
      const y = (localY - viewport.y) / viewport.zoom;
      const flowThreshold = 12 / viewport.zoom;
      const reference = pendingCursor ?? { x: lastX, y: lastY, active };
      if (
        reference.active &&
        Math.abs(x - reference.x) < flowThreshold &&
        Math.abs(y - reference.y) < flowThreshold
      ) {
        return;
      }
      scheduleCursor(x, y, true);
    };

    const handleInactive = () => {
      const reference = pendingCursor ?? { x: lastX, y: lastY, active };
      if (!reference.active) return;
      scheduleCursor(reference.x, reference.y, false);
    };

    const handleVisibilityChange = () => {
      if (document.hidden) {
        handleInactive();
      }
    };

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("blur", handleInactive);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    document.documentElement.addEventListener("mouseleave", handleInactive);

    return () => {
      handleInactive();
      flushPending();
      clearPending();
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("blur", handleInactive);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      document.documentElement.removeEventListener("mouseleave", handleInactive);
    };
  }, [canvasFrame, canvasViewport, collabSessionForPlan?.roomId, collabSessionForPlan?.selfSessionId]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      const now = Date.now();
      setCursorPresences((prev) => {
        let changed = false;
        const nextRooms = Object.fromEntries(
          Object.entries(prev).flatMap(([roomId, roomCursors]) => {
            const nextRoomCursors = Object.fromEntries(
              Object.entries(roomCursors).filter(([, cursor]) => now - cursor.lastUpdated <= CURSOR_STALE_TIMEOUT_MS),
            );
            if (Object.keys(nextRoomCursors).length !== Object.keys(roomCursors).length) {
              changed = true;
            }
            return Object.keys(nextRoomCursors).length > 0 ? [[roomId, nextRoomCursors]] : [];
          }),
        );
        return changed ? nextRooms : prev;
      });
    }, 10_000);

    return () => window.clearInterval(timer);
  }, []);

  const applyLocalPlanSnapshot = useCallback(
    (
      planId: string,
      nextPlan: Plan,
      nextPositions: PlanPositions,
      nextSelectedCardId: string | null,
      stackBehavior: UndoStackBehavior = "ignore",
    ) => {
      writeClockRef.current.tick();
      const signature = buildPlanSignature(nextPlan, nextPositions);
      if (signature && stackBehavior === "preserve") {
        lastUndoPreservingSignatureRef.current = signature;
      } else if (stackBehavior === "invalidate") {
        invalidateUndoRedoStacks();
      }
      setPlans((prev) => prev.map((candidate) => (candidate.id === planId ? nextPlan : candidate)));
      setPositions((prev) => {
        const prevPlanPositions = prev[planId] ?? EMPTY_PLAN_POSITIONS;
        if (arePositionsEqual(prevPlanPositions, nextPositions)) return prev;
        return { ...prev, [planId]: nextPositions };
      });
      setSelectedCardId(nextSelectedCardId);
      syncLocalSnapshotToCollab(planId, nextPlan, nextPositions);
    },
    [invalidateUndoRedoStacks, syncLocalSnapshotToCollab],
  );

  const pushUndoAction = useCallback((action: UiUndoAction) => {
    setUndoStack((prev) => keepLastUndoActions(prev, action));
    setRedoStack([]);
  }, []);

  /** The write behind `action` failed: take that action back, never a newer one. */
  const takeBackFailedAction = useCallback((action: UiUndoAction) => {
    const next = takeBackAction(undoStackRef.current, action);
    if (next === null) {
      invalidateUndoRedoStacks();
      return;
    }
    setUndoStack((prev) => takeBackAction(prev, action) ?? []);
  }, [invalidateUndoRedoStacks]);

  const onFileClick = useCallback(
    (path: string, change: FileChange, cardId?: string) =>
      setCodeViewer({ path, change, cardId: cardId || selectedCardIdRef.current || "" }),
    [],
  );

  const selectCard = useCallback((id: string | null) => {
    setSelectedCardId(id);
    setHistOpen(false);
    setSelectedHistoryEntryId(null);
    if (!id) setOldCard(null);
  }, []);

  const selectHistoryCard = useCallback(
    (id: string | null) => {
      if (!historySnapshot) {
        setHistCard(null);
        return;
      }
      setSelectedCardId(null);
      setOldCard(null);
      setHistCard(id ? historySnapshot.cards.find((card) => card.id === id) ?? null : null);
    },
    [historySnapshot],
  );

  const onPositionsChange = useCallback(
    (positions: Record<string, { x: number; y: number }>) => {
      const currentPlanId = activePlanIdRef.current;
      if (!currentPlanId) return;
      const currentPlan = plansRef.current.find((candidate) => candidate.id === currentPlanId) ?? null;
      // Moving cards keeps the undo stack: undo merges positions into the
      // current layout instead of restoring an old one.
      const pendingSignature = currentPlan ? markPendingPlanMutation(currentPlanId, currentPlan, positions) : null;
      if (currentPlan) {
        syncLocalSnapshotToCollab(currentPlanId, currentPlan, positions);
      }
      setPositions((prev) => {
        const prevPlanPositions = prev[currentPlanId];
        if (prevPlanPositions && arePositionsEqual(prevPlanPositions, positions)) return prev;
        return { ...prev, [currentPlanId]: positions };
      });
      api
        .savePositions(currentPlanId, positions, apiBaseForPlan(currentPlanId), sessionIdForPlan(currentPlanId))
        .then(() => {
          clearPendingPlanMutation(currentPlanId, pendingSignature);
        })
        .catch(() => {
          clearPendingPlanMutation(currentPlanId, pendingSignature);
        });
    },
    [apiBaseForPlan, clearPendingPlanMutation, markPendingPlanMutation, sessionIdForPlan, syncLocalSnapshotToCollab],
  );

  const importPlan = useCallback(() => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".json";
    input.onchange = async (e: any) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        const data = JSON.parse(text);
        if (!data.title || !Array.isArray(data.steps)) throw new Error("invalid");
        const currentProjectId =
          plansRef.current.find((candidate) => candidate.id === activePlanIdRef.current)?.projectId ?? null;
        const result = await api.importPlan(data, undefined, currentActorId, currentActorAvatarSeed, currentProjectId);
        if (!activePlanIdRef.current) setActivePlanId(result.id);
        showToast("Imported", data.title);
      } catch {
        showToast("Could not import plan", file.name, true);
      }
    };
    input.click();
  }, [currentActorAvatarSeed, currentActorId, showToast]);

  const exportJson = useCallback(() => {
    if (!plan) return;
    const fileName = `${
      plan.title
        .replace(/[^a-zA-Z0-9-_ ]/g, "")
        .replace(/\s+/g, "-")
        .toLowerCase() || "flowplan"
    }.json`;
    const blob = new Blob([JSON.stringify(plan, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    showToast("Exported", `~/Downloads/${fileName}`);
  }, [plan]);

  const exportSvg = useCallback(async () => {
    if (!plan || !exportSvgRef.current) {
      showToast("SVG export failed", "", true);
      return;
    }
    try {
      const svgBlob = await exportSvgRef.current();
      if (!svgBlob) throw new Error("svg export failed");
      const a = document.createElement("a");
      const fileName = `${
        plan.title
          .replace(/[^a-zA-Z0-9-_ ]/g, "")
          .replace(/\s+/g, "-")
          .toLowerCase() || "flowplan"
      }.svg`;
      const url = URL.createObjectURL(svgBlob);
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      showToast("Exported SVG", `~/Downloads/${fileName}`);
    } catch {
      showToast("SVG export failed", "", true);
    }
  }, [plan, showToast]);

  const handleExportSvgReady = useCallback((exporter: (() => Promise<Blob | null>) | null) => {
    exportSvgRef.current = exporter;
  }, []);

  const handleDeletePlan = useCallback(async (id: string) => {
    writeClockRef.current.tick();
    setPlans((prev) => prev.filter((p) => p.id !== id));
    setActivePlanId((prev) => (prev === id ? null : prev));
    setCollabSessions((prev) => {
      const next = { ...prev };
      Object.entries(prev).forEach(([roomId, session]) => {
        if (session.planId !== id) return;
        destroyCollabRoom(roomId);
        delete next[roomId];
      });
      return next;
    });
    api.deletePlan(id, apiBaseForPlan(id), sessionIdForPlan(id)).catch(() => {});
  }, [apiBaseForPlan, destroyCollabRoom, sessionIdForPlan]);

  const handleTogglePin = useCallback(async (id: string) => {
    writeClockRef.current.tick();
    setPlans((prev) => prev.map((p) => (p.id === id ? { ...p, pinned: !p.pinned } : p)));
    api.togglePin(id, apiBaseForPlan(id), sessionIdForPlan(id)).catch(() => {});
  }, [apiBaseForPlan, sessionIdForPlan]);

  const handleNewPlan = useCallback((projectId?: string | null) => {
    setNewPlanProjectId(
      projectId !== undefined
        ? projectId
        : plansRef.current.find((candidate) => candidate.id === activePlanIdRef.current)?.projectId ?? null,
    );
    setNewPlanModal(true);
  }, []);

  const refreshProjectHealth = useCallback(async () => {
    try {
      const next = await api.checkProjects();
      setProjectHealth((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
    } catch {}
  }, []);

  // Folders can be moved or deleted while the app runs: re-check whenever
  // the project list changes and when the window regains focus.
  useEffect(() => {
    void refreshProjectHealth();
  }, [projects, refreshProjectHealth]);
  useEffect(() => {
    const onFocus = () => void refreshProjectHealth();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refreshProjectHealth]);

  const runProjectAction = useCallback(
    async (label: string, action: () => Promise<unknown>) => {
      try {
        await action();
        const s = await api.fetchState();
        setProjects(s.projects ?? []);
        setPlans((prev) =>
          prev.map((candidate) => {
            const fresh = s.plans.find((p) => p.id === candidate.id);
            return fresh ? withLocalProjects(candidate, fresh) : candidate;
          }),
        );
        void refreshProjectHealth();
        return true;
      } catch (error) {
        showToast(label, error instanceof Error ? error.message : String(error), true);
        return false;
      }
    },
    [refreshProjectHealth, showToast],
  );

  /** Asks for a folder and returns its project id, or null if cancelled. */
  const chooseProjectFolder = useCallback(
    async (title?: string, startDir?: string): Promise<string | null> => {
      try {
        const path = await api.pickProjectFolder(title, startDir);
        if (!path) return null;
        const project = await api.addProject(path);
        setProjects((prev) => (prev.some((p) => p.id === project.id) ? prev : [...prev, project]));
        return project.id;
      } catch (error) {
        showToast("Could not open folder", error instanceof Error ? error.message : String(error), true);
        return null;
      }
    },
    [showToast],
  );

  const handleOpenProject = useCallback(async () => {
    const projectId = await chooseProjectFolder("Open project folder");
    if (!projectId) return;
    void refreshProjectHealth();
    const existing = plansRef.current.find((candidate) => candidate.projectId === projectId);
    if (existing) {
      setActivePlanId(existing.id);
    } else {
      handleNewPlan(projectId);
    }
  }, [chooseProjectFolder, handleNewPlan, refreshProjectHealth]);

  const handleMovePlanToProject = useCallback(
    async (planId: string, projectId: string | null) => {
      const ok = await runProjectAction("Could not move plan", () => api.setPlanProject(planId, projectId));
      if (ok) {
        const name = projectId ? projects.find((p) => p.id === projectId)?.name ?? "project" : "Unassigned";
        showToast("Plan moved", name);
      }
    },
    [projects, runProjectAction, showToast],
  );

  const handleMovePlanToNewFolder = useCallback(
    async (planId: string) => {
      const projectId = await chooseProjectFolder("Choose the plan's project folder");
      if (projectId) await handleMovePlanToProject(planId, projectId);
    },
    [chooseProjectFolder, handleMovePlanToProject],
  );

  const handleRelinkProject = useCallback(
    async (projectId: string) => {
      const project = projects.find((candidate) => candidate.id === projectId);
      const parent = project?.path.split("/").slice(0, -1).join("/") || undefined;
      const path = await api.pickProjectFolder(`Find the folder for “${project?.name ?? "project"}”`, parent).catch(() => null);
      if (!path) return;
      const ok = await runProjectAction("Could not relink folder", () => api.relinkProject(projectId, path));
      if (ok) showToast("Folder relinked", path);
    },
    [projects, runProjectAction, showToast],
  );

  const runFlow = useRunFlow({
    plans,
    projects,
    chooseProjectForPlan: async (planId) => {
      const projectId = await chooseProjectFolder("Choose the folder the agent should work in");
      if (!projectId) return false;
      const ok = await runProjectAction("Could not move plan", () => api.setPlanProject(planId, projectId));
      pollNowRef.current();
      return ok;
    },
    relinkProject: handleRelinkProject,
    openTerminal: () => setTerminalOpen(true),
    showCard: (planId, cardId) => {
      setActivePlanId(planId);
      setSelectedCardId(cardId);
    },
    notify: (title, detail, error) => showToast(title, detail, error),
    refresh: () => pollNowRef.current(),
  });
  const planRun = usePlanRun({
    plans,
    notify: (title, detail, error) => showToast(title, detail, error),
    openTerminal: () => setTerminalOpen(true),
    refresh: () => pollNowRef.current(),
  });
  const planRunStateRef = useRef(planRun.state);
  planRunStateRef.current = planRun.state;
  // An empty chat with an agent about one plan; cards clicked while it is
  // open are pasted into it as references.
  const openPlanChat = useCallback(
    async (planId: string, tool: CliTool) => {
      setTerminalOpen(true);
      // One chat per plan: bring back the one that is open.
      const existing = terminals.chatForPlan(planId);
      if (existing && existing.info.tool !== tool) {
        terminals.setActive(existing.info.id);
        showToast("This plan already has a chat", `Its ${TOOL_LABEL[existing.info.tool]} chat is open. Stop it to start another.`);
        return;
      }
      try {
        await terminals.openChat(planId, tool);
      } catch (error) {
        showToast(`Could not start ${TOOL_LABEL[tool]}`, error instanceof Error ? error.message : String(error), true);
      }
    },
    [showToast],
  );

  const defaultAgent = useDefaultAgent();
  // A card goes to its own session while it runs, otherwise to the plan's
  // chat; with no chat open, one starts and gets the card once it is up.
  const handleSendToChat = useCallback(
    async (cardId: string) => {
      const planId = activePlanIdRef.current;
      const steps = plansRef.current.find((candidate) => candidate.id === planId)?.steps ?? [];
      const card = steps.find((step) => step.id === cardId);
      if (!planId || !card) return;
      setTerminalOpen(true);
      let chat = terminals.chatTarget(planId, cardId);
      if (!chat) {
        try {
          chat = await terminals.openChat(planId, getDefaultAgent());
        } catch (error) {
          showToast("Could not start the chat", error instanceof Error ? error.message : String(error), true);
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 2500));
      }
      terminals.setActive(chat.info.id);
      terminals.addCardReference(chat.info.id, card, steps.map((step) => step.id));
    },
    [showToast],
  );

  // A chat in a project with no plan yet: the agent plans the work, and the
  // plan it creates opens here with the chat linked to it.
  const startProjectChat = useCallback(
    async (projectId: string, tool: CliTool, message?: string) => {
      setTerminalOpen(true);
      try {
        await terminals.openProjectChat(projectId, tool, message);
      } catch (error) {
        showToast(`Could not start ${TOOL_LABEL[tool]}`, error instanceof Error ? error.message : String(error), true);
      }
    },
    [showToast],
  );

  const handlePlanWithAgent = useCallback(
    async (projectId?: string | null, tool: CliTool = getDefaultAgent(), message?: string) => {
      // undefined: the open plan's project; null: ask for a folder.
      const fromPlan =
        projectId === undefined ? plansRef.current.find((candidate) => candidate.id === activePlanIdRef.current)?.projectId : null;
      const target = projectId || fromPlan || (await chooseProjectFolder("Choose the project to plan in"));
      if (target) await startProjectChat(target, tool, message);
    },
    [chooseProjectFolder, startProjectChat],
  );

  const knownPlanIdsRef = useRef<Set<string> | null>(null);
  useEffect(() => {
    const known = knownPlanIdsRef.current;
    knownPlanIdsRef.current = new Set(plans.map((candidate) => candidate.id));
    if (!known) return;
    for (const created of plans.filter((candidate) => !known.has(candidate.id))) {
      const chat = terminals.projectChat(created.projectId);
      // Only the chat that made the plan takes it: a plan an outside agent
      // creates in the same folder stays its own. Antigravity carries no
      // session token, so its chat is matched by folder alone.
      if (!chat || (created.createdBy ? created.createdBy !== chat.info.id : chat.info.tool !== "agy")) continue;
      setActivePlanId(created.id);
      setSelectedCardId(null);
      terminals
        .bindPlan(chat.info.id, created.id, created.title)
        .then(() => showToast("Plan created", `${created.title}: the chat is now this plan's chat.`))
        .catch(() => {});
    }
  }, [plans, showToast]);

  // Feedback typed on a card, sent to the plan's chat as a message.
  const handleAskChat = useCallback(
    (cardId: string, type: "question" | "directive" | "issue", text: string, onFailed?: () => void) => {
      const planId = activePlanIdRef.current;
      const card = plansRef.current.find((candidate) => candidate.id === planId)?.steps.find((step) => step.id === cardId);
      if (!planId || !card) return;
      const lead = type === "question" ? "A question about" : type === "directive" ? "An instruction for" : "An issue with";
      setTerminalOpen(true);
      terminals
        .ask(
          planId,
          getDefaultAgent(),
          `${lead} ${cardReference(card, plansRef.current.find((candidate) => candidate.id === planId)?.steps.map((step) => step.id))}: ${text}`,
          cardId,
        )
        .catch((error) => {
          onFailed?.();
          showToast(
            "Saved as a note instead",
            `The agent could not be reached: ${error instanceof Error ? error.message : String(error)}`,
            true,
          );
        });
    },
    [showToast],
  );

  // A card's session ends on its own once the card is settled and nobody is
  // looking at it, so finished runs don't pile up as live agents.
  const settledSinceRef = useRef(new Map<string, number>());
  useEffect(() => {
    const timer = window.setInterval(() => {
      const now = Date.now();
      for (const entry of terminals.list()) {
        const { cardId, planId, id, exitCode } = entry.info;
        if (!cardId) continue;
        const status = plansRef.current.find((candidate) => candidate.id === planId)?.steps.find((step) => step.id === cardId)?.run?.status;
        const settled = exitCode != null || (status !== undefined && status !== "running");
        if (!settled) {
          settledSinceRef.current.delete(id);
          continue;
        }
        const since = settledSinceRef.current.get(id) ?? now;
        settledSinceRef.current.set(id, since);
        if (terminals.active !== id && now - since > 20_000) {
          settledSinceRef.current.delete(id);
          void terminals.retire(id);
        }
      }
    }, 5000);
    return () => window.clearInterval(timer);
  }, []);

  const handleRunCard = useCallback(
    (cardId: string) => {
      const planId = activePlanIdRef.current;
      if (!planId) return;
      // While the whole plan runs, cards start in its order; a card started by
      // hand alongside would race it. Its own live session can still be opened.
      if (planRunStateRef.current?.planId === planId && !terminals.findByCard(cardId)) {
        showToast("The plan is running", "Cards run one after another until it finishes. Stop the plan run to run a card on its own.", true);
        return;
      }
      void runFlow.requestRun(planId, cardId);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [runFlow.requestRun, showToast],
  );

  // Terminals that kept running while the window reloaded.
  useEffect(() => {
    if (!api.isDesktop()) return;
    void terminals.restore().then(() => {
      if (terminals.runningCount() > 0) setTerminalOpen(true);
    });
  }, []);

  // ⌘J shows and hides the terminal, ⌘B the sidebar.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key === "j" && api.isDesktop()) {
        event.preventDefault();
        setTerminalOpen((open) => !open);
      } else if (key === "b") {
        const target = event.target as HTMLElement | null;
        if (target?.closest("input, textarea, [contenteditable='true'], .xterm")) return;
        event.preventDefault();
        toggleSidebar();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggleSidebar]);

  // Quitting with agents still running asks first.
  useEffect(() => {
    if (!api.isDesktop()) return;
    let stop: (() => void) | null = null;
    let cancelled = false;
    void import("@tauri-apps/api/event").then(({ listen }) =>
      listen<number>("confirm-quit", (event) => setQuitPrompt(event.payload)).then((unlisten) => {
        if (cancelled) unlisten();
        else stop = unlisten;
      }),
    );
    return () => {
      cancelled = true;
      stop?.();
    };
  }, []);

  const handleRenameProject = useCallback(
    (projectId: string, name: string) => runProjectAction("Could not rename project", () => api.renameProject(projectId, name)),
    [runProjectAction],
  );

  const handleRemoveProject = useCallback(
    async (projectId: string) => {
      const project = projects.find((candidate) => candidate.id === projectId);
      const ok = await runProjectAction("Could not remove project", () => api.removeProject(projectId));
      if (ok) showToast("Project removed", `${project?.name ?? "Its"} plans are now unassigned. No files were touched.`);
    },
    [projects, runProjectAction, showToast],
  );

  const handleRevealProject = useCallback(
    (projectId: string) => {
      api.revealProject(projectId).catch((error) => showToast("Could not open folder", String(error), true));
    },
    [showToast],
  );

  // Remember which project is in use, so the sidebar lists it first.
  const activeProjectId = plans.find((candidate) => candidate.id === activePlanId)?.projectId ?? null;
  useEffect(() => {
    if (activeProjectId) void api.touchProject(activeProjectId).catch(() => {});
  }, [activeProjectId]);

  const projectNames = useMemo(
    () => Object.fromEntries(projects.map((project) => [project.id, project.name])),
    [projects],
  );
  const handleNewCard = useCallback(() => setNewCardModal(true), []);
  const handleOpenSettings = useCallback(() => {
    setSettingsSection("profile");
    setSettingsOpen(true);
  }, []);
  const handleOpenConnectModal = useCallback(() => {
    setConnectModalOpen(true);
  }, []);
  const applyProfileIdentity = useCallback((nextProfile: CollabProfile) => {
    setProfile(nextProfile);
    setCollabSessions((prev) =>
      Object.fromEntries(
        Object.entries(prev).map(([roomId, session]) => [
          roomId,
          {
            ...session,
            participants: session.participants.map((participant) =>
              participant.isSelf
                ? {
                    ...participant,
                    userId: nextProfile.userId,
                    username: nextProfile.username,
                    avatarSeed: nextProfile.avatarSeed,
                  }
                : participant,
            ),
          },
        ]),
      ),
    );
    Object.values(peerSessionsRef.current).forEach((peerSession) => {
      peerSession.updateSelfProfile(nextProfile);
    });
  }, []);
  const handleSaveProfile = useCallback((nextProfile: CollabProfile) => {
    applyProfileIdentity(nextProfile);
    setSettingsOpen(false);
    showToast("Saved settings", nextProfile.username);
  }, [applyProfileIdentity, showToast]);
  const beginCollabSession = useCallback(async (draft: ConnectPlanDraft) => {
    const currentPlanId = activePlanIdRef.current;
    if (collabSessionsRef.current[draft.roomId.trim()]) {
      setDialog({
        title: "Room Already Connected",
        message: "This room is already active in the current app window.",
      });
      return;
    }
    if (draft.mode === "host" && !currentPlanId) {
      setDialog({
        title: "Select A Plan",
        message: "Choose the plan you want to host before starting a collaboration session.",
      });
      return;
    }
    if (draft.mode === "host" && getCollabSessionForPlanId(currentPlanId)) {
      setDialog({
        title: "Plan Already Connected",
        message: "This plan already has an active collaboration session. Disconnect it first to host a new room.",
      });
      return;
    }
    setCollabBusy(true);
    try {
      const currentPlan =
        draft.mode === "host"
          ? plansRef.current.find((candidate) => candidate.id === currentPlanId) ?? null
          : plansRef.current.find((candidate) => candidate.id === currentPlanId) ?? null;
      const session =
        draft.mode === "host" && currentPlan
          ? {
              ...createHostSession(profile, currentPlan, draft),
              snapshot: {
                plan: cloneValue(currentPlan),
                positions: cloneValue(positionsRef.current[currentPlan.id] ?? EMPTY_PLAN_POSITIONS),
                feedbacks: cloneValue(feedbacksForPlan(currentPlan, feedbacksRef.current)),
              },
            }
          : createJoinSession(profile, null, draft);
      if (session.snapshot) {
        applyCollabSnapshotToLocalState(session, setPlans, setPositions, setFeedbacks);
      }
      setCollabSessions((prev) => ({
        ...prev,
        [session.roomId]: {
          ...session,
          joinSecret: draft.joinSecret,
        },
      }));
      if (session.planId) {
        setActivePlanId(session.planId);
      }
      clearDisconnectedFork(session.roomId);
      setConnectModalOpen(false);
      if (draft.mode === "join") {
        const defaults = loadConnectionDefaults();
        saveConnectionDefaults({
          ...defaults,
          lastJoinRoomId: draft.roomId.trim(),
          lastJoinSecret: draft.joinSecret.trim(),
        });
      }
      showToast(session.status === "hosting" ? "P2P host ready" : "Joining P2P room", session.roomId);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Collaboration connection failed";
      showToast(message, draft.roomId || currentPlanId || "", true);
    } finally {
      setCollabBusy(false);
    }
  }, [clearDisconnectedFork, getCollabSessionForPlanId, profile, showToast]);

  const handleStartCollabSession = useCallback(async (draft: ConnectPlanDraft) => {
    const roomId = draft.roomId.trim();
    if (draft.mode === "join") {
      const fork = disconnectedForksRef.current[roomId];
      if (fork && isDisconnectedForkDirty(fork)) {
        setRejoinPrompt({
          draft: { ...draft, roomId },
          fork,
        });
        return;
      }
    }

    await beginCollabSession(draft);
  }, [beginCollabSession, isDisconnectedForkDirty]);

  const handleResolveForkAndJoin = useCallback(async (strategy: "discard" | "duplicate") => {
    if (!rejoinPrompt) return;
    const { draft, fork } = rejoinPrompt;
    setRejoinPrompt(null);

    if (strategy === "duplicate") {
      const currentPlan = plansRef.current.find((candidate) => candidate.id === fork.planId) ?? null;
      if (currentPlan) {
        try {
          const result = await api.forkPlan(
            fork.planId,
            `${currentPlan.title} local copy`,
            apiBaseForPlan(fork.planId),
            currentActorId,
            currentActorAvatarSeed,
          );
          showToast("Saved local copy", result.title);
        } catch {
          showToast("Could not save local copy", fork.planTitle, true);
          return;
        }
      }
    }

    await beginCollabSession(draft);
  }, [apiBaseForPlan, beginCollabSession, currentActorAvatarSeed, currentActorId, rejoinPrompt, showToast]);

  const handleDisconnectSession = useCallback(async (roomId?: string | null) => {
    const targetRoom = roomId ?? connectModalSession?.roomId ?? collabSessionForPlan?.roomId ?? "";
    const session = collabSessionsRef.current[targetRoom];
    const currentRoom = session?.roomId ?? targetRoom;
    if (!currentRoom) return;
    setCollabBusy(true);
    try {
      if (session?.status === "joined") {
        rememberDisconnectedFork(session);
      }
      destroyCollabRoom(currentRoom);
      setCollabSessions((prev) => {
        if (!prev[currentRoom]) return prev;
        const { [currentRoom]: _removed, ...rest } = prev;
        return rest;
      });
      if (connectModalSession?.roomId === currentRoom) {
        setConnectModalOpen(false);
      }
      showToast("Disconnected", currentRoom);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Disconnect failed";
      showToast(message, currentRoom, true);
    } finally {
      setCollabBusy(false);
    }
  }, [collabSessionForPlan, connectModalSession, destroyCollabRoom, rememberDisconnectedFork, showToast]);

  const persistUndoableAction = useCallback(async (action: UiUndoAction, direction: "undo" | "redo") => {
    const source = direction;
    const base = apiBaseForPlan(action.planId);
    const sessionId = sessionIdForPlan(action.planId);
    const currentPositions = cloneValue(positionsRef.current[action.planId] ?? EMPTY_PLAN_POSITIONS);
    const mergedPositions = mergeUndoPositions(action, direction, currentPositions);
    // Every write of this step shares one transaction: the history shows one row.
    const txId = `tx-${direction}-${crypto.randomUUID()}`;
    // Positions go first so the history snapshot of a restored card has its place.
    const savePositionsIfMoved = async () => {
      if (!arePositionsEqual(currentPositions, mergedPositions)) {
        await api.savePositions(action.planId, mergedPositions, base, sessionId);
      }
    };

    switch (action.kind) {
      case "card_add":
        if (direction === "undo") {
          await api.deleteCard(action.planId, action.card.id, source, base, sessionId, currentActorId, currentActorAvatarSeed, txId);
        } else {
          await savePositionsIfMoved();
          await api.addCard(action.planId, cardToAddPayload(action.card), source, base, sessionId, currentActorId, currentActorAvatarSeed, txId);
        }
        return;

      case "card_delete":
        if (direction === "undo") {
          await savePositionsIfMoved();
          await api.addCard(action.planId, cardToAddPayload(action.card), source, base, sessionId, currentActorId, currentActorAvatarSeed, txId);
          for (const dependencyRestore of action.restoredDependencies) {
            await api.updateCard(
              action.planId,
              dependencyRestore.cardId,
              { dependencies: dependencyRestore.dependencies },
              source,
              base,
              sessionId,
              currentActorId,
              currentActorAvatarSeed,
              txId,
            );
          }
        } else {
          await api.deleteCard(action.planId, action.card.id, source, base, sessionId, currentActorId, currentActorAvatarSeed, txId);
        }
        return;

      case "dependency_add":
      case "dependency_remove":
        await api.updateCard(
          action.planId,
          action.targetId,
          {
            dependencies: direction === "undo" ? action.beforeDependencies : action.afterDependencies,
            // Notes ride along, so undoing an unlink brings its reason back.
            dependencyNotes:
              (direction === "undo" ? action.beforePlan : action.afterPlan).steps.find((card) => card.id === action.targetId)?.dependencyNotes ?? {},
          },
          source,
          base,
          sessionId,
          currentActorId,
          currentActorAvatarSeed,
          txId,
        );
        return;
    }
  }, [apiBaseForPlan, currentActorAvatarSeed, currentActorId, sessionIdForPlan]);

  const applyUndoableSnapshot = useCallback(
    (action: UiUndoAction, direction: "undo" | "redo") => {
      const nextPlan = cloneValue(direction === "undo" ? action.beforePlan : action.afterPlan);
      const currentPositions = cloneValue(positionsRef.current[action.planId] ?? EMPTY_PLAN_POSITIONS);
      const nextPositions = mergeUndoPositions(action, direction, currentPositions);
      const nextSelectedCardId = direction === "undo" ? action.beforeSelectedCardId : action.afterSelectedCardId;
      const signature = markPendingPlanMutation(action.planId, nextPlan, nextPositions);
      applyLocalPlanSnapshot(action.planId, nextPlan, nextPositions, nextSelectedCardId, "preserve");
      return signature;
    },
    [applyLocalPlanSnapshot, markPendingPlanMutation],
  );

  const handleUndo = useCallback(async () => {
    if (historySnapshot || undoRedoBusy) return;
    const action = undoStackRef.current[undoStackRef.current.length - 1];
    if (!action) return;
    if (!isUndoActionSafe(action)) {
      invalidateUndoRedoStacks();
      showToast("Undo unavailable", "Remote collaboration changed this plan", true);
      return;
    }
    setUndoRedoBusy(true);
    const pendingSignature = applyUndoableSnapshot(action, "undo");
    setUndoStack((prev) => prev.slice(0, -1));
    setRedoStack((prev) => keepLastUndoActions(prev, action));
    try {
      await persistUndoableAction(action, "undo");
      clearPendingPlanMutation(action.planId, pendingSignature);
    } catch {
      clearPendingPlanMutation(action.planId, pendingSignature);
      const redoRest = takeBackAction(redoStackRef.current, action);
      if (redoRest === null) {
        // Newer actions were built on this one: neither stack is safe now.
        invalidateUndoRedoStacks();
      } else {
        applyUndoableSnapshot(action, "redo");
        setRedoStack((prev) => takeBackAction(prev, action) ?? []);
        setUndoStack((prev) => keepLastUndoActions(prev, action));
      }
      showToast("Undo failed", action.kind.replace("_", " "), true);
    } finally {
      setUndoRedoBusy(false);
    }
  }, [applyUndoableSnapshot, clearPendingPlanMutation, historySnapshot, invalidateUndoRedoStacks, isUndoActionSafe, persistUndoableAction, showToast, undoRedoBusy]);

  const handleRedo = useCallback(async () => {
    if (historySnapshot || undoRedoBusy) return;
    const action = redoStackRef.current[redoStackRef.current.length - 1];
    if (!action) return;
    if (!isUndoActionSafe(action)) {
      invalidateUndoRedoStacks();
      showToast("Redo unavailable", "Remote collaboration changed this plan", true);
      return;
    }
    setUndoRedoBusy(true);
    const pendingSignature = applyUndoableSnapshot(action, "redo");
    setRedoStack((prev) => prev.slice(0, -1));
    setUndoStack((prev) => keepLastUndoActions(prev, action));
    try {
      await persistUndoableAction(action, "redo");
      clearPendingPlanMutation(action.planId, pendingSignature);
    } catch {
      clearPendingPlanMutation(action.planId, pendingSignature);
      const undoRest = takeBackAction(undoStackRef.current, action);
      if (undoRest === null) {
        // Newer actions were built on this one: neither stack is safe now.
        invalidateUndoRedoStacks();
      } else {
        applyUndoableSnapshot(action, "undo");
        setUndoStack((prev) => takeBackAction(prev, action) ?? []);
        setRedoStack((prev) => keepLastUndoActions(prev, action));
      }
      showToast("Redo failed", action.kind.replace("_", " "), true);
    } finally {
      setUndoRedoBusy(false);
    }
  }, [applyUndoableSnapshot, clearPendingPlanMutation, historySnapshot, invalidateUndoRedoStacks, isUndoActionSafe, persistUndoableAction, showToast, undoRedoBusy]);

  const handleToggleHistory = useCallback(() => {
    setHistOpen((h) => !h);
    setSelectedCardId(null);
    setSelectedHistoryEntryId(null);
    setOldCard(null);
    setHistCard(null);
  }, []);

  const handleHistorySelect = useCallback(
    (entryId: string | null) => {
      setSelectedHistoryEntryId(entryId);
      setOldCard(null);
      setHistCard(null);
      setSelectedCardId(null);
      if (entryId === null) return;
    },
    [],
  );
  const handleEditCard = useCallback((cardId: string) => setSelectedCardId(cardId), []);

  const handleDeleteCard = useCallback(async (cardId: string) => {
    const currentAId = activePlanIdRef.current;
    if (!currentAId) return;

    const currentPlan = plansRef.current.find((candidate) => candidate.id === currentAId);
    if (!currentPlan) return;
    const removedCard = currentPlan.steps.find((card) => card.id === cardId);
    if (!removedCard) return;

    const beforePlan = cloneValue(currentPlan);
    const beforePositions = cloneValue(positionsRef.current[currentAId] ?? EMPTY_PLAN_POSITIONS);
    const afterPlan: Plan = {
      ...cloneValue(beforePlan),
      steps: beforePlan.steps
        .filter((card) => card.id !== cardId)
        .map((card) =>
          card.dependencies.includes(cardId)
            ? { ...card, dependencies: card.dependencies.filter((dependency) => dependency !== cardId) }
            : cloneValue(card),
        ),
    };
    const { [cardId]: _removedPosition, ...remainingPositions } = beforePositions;
    const afterPositions = remainingPositions;
    const removedFeedbacks = feedbacksRef.current.filter((feedback) => feedback.cardId === cardId);
    const action: UiUndoAction = {
      kind: "card_delete",
      planId: currentAId,
      card: cloneValue(removedCard),
      restoredDependencies: beforePlan.steps
        .filter((card) => card.dependencies.includes(cardId))
        .map((card) => ({ cardId: card.id, dependencies: cloneValue(card.dependencies) })),
      beforePlan,
      afterPlan,
      beforePositions,
      afterPositions,
      beforeSelectedCardId: selectedCardIdRef.current,
      afterSelectedCardId: selectedCardIdRef.current === cardId ? null : selectedCardIdRef.current,
      ...buildUndoGuardContext(currentAId),
    };

    const pendingSignature = markPendingPlanMutation(currentAId, afterPlan, afterPositions);
    applyLocalPlanSnapshot(currentAId, cloneValue(afterPlan), cloneValue(afterPositions), action.afterSelectedCardId, "preserve");
    setFeedbacks((prev) => prev.filter((feedback) => feedback.cardId !== cardId));
    pushUndoAction(action);
    try {
      await api.deleteCard(
        currentAId,
        cardId,
        "rest",
        apiBaseForPlan(currentAId),
        sessionIdForPlan(currentAId),
        currentActorId,
        currentActorAvatarSeed,
      );
      clearPendingPlanMutation(currentAId, pendingSignature);
    } catch {
      clearPendingPlanMutation(currentAId, pendingSignature);
      applyLocalPlanSnapshot(currentAId, cloneValue(beforePlan), cloneValue(beforePositions), action.beforeSelectedCardId, "preserve");
      setFeedbacks((prev) => [...prev, ...removedFeedbacks]);
      takeBackFailedAction(action);
      showToast("Delete failed", removedCard.title, true);
    }
  }, [apiBaseForPlan, applyLocalPlanSnapshot, buildUndoGuardContext, clearPendingPlanMutation, currentActorAvatarSeed, currentActorId, markPendingPlanMutation, pushUndoAction, sessionIdForPlan, showToast, takeBackFailedAction]);

  const handleConnectCards = useCallback(async (sourceId: string, targetId: string) => {
    const currentAId = activePlanIdRef.current;
    if (!currentAId) return;
    const currentPlan = plansRef.current.find((candidate) => candidate.id === currentAId);
    if (!currentPlan) return;
    const targetCard = currentPlan.steps.find((card) => card.id === targetId);
    if (!targetCard || targetCard.dependencies.includes(sourceId)) return;

    const beforePlan = cloneValue(currentPlan);
    const beforePositions = cloneValue(positionsRef.current[currentAId] ?? EMPTY_PLAN_POSITIONS);
    const afterDependencies = [...new Set([...targetCard.dependencies, sourceId])];
    const afterPlan: Plan = {
      ...cloneValue(beforePlan),
      steps: beforePlan.steps.map((card) =>
        card.id === targetId ? { ...card, dependencies: cloneValue(afterDependencies) } : cloneValue(card),
      ),
    };
    const action: UiUndoAction = {
      kind: "dependency_add",
      planId: currentAId,
      sourceId,
      targetId,
      beforeDependencies: cloneValue(targetCard.dependencies),
      afterDependencies: cloneValue(afterDependencies),
      beforePlan,
      afterPlan,
      beforePositions,
      afterPositions: beforePositions,
      beforeSelectedCardId: selectedCardIdRef.current,
      afterSelectedCardId: selectedCardIdRef.current,
      ...buildUndoGuardContext(currentAId),
    };

    const pendingSignature = markPendingPlanMutation(currentAId, afterPlan, beforePositions);
    applyLocalPlanSnapshot(currentAId, cloneValue(afterPlan), cloneValue(beforePositions), action.afterSelectedCardId, "preserve");
    pushUndoAction(action);
    try {
      await api.updateCard(
        currentAId,
        targetId,
        { dependencies: afterDependencies },
        "rest",
        apiBaseForPlan(currentAId),
        sessionIdForPlan(currentAId),
        currentActorId,
        currentActorAvatarSeed,
      );
      clearPendingPlanMutation(currentAId, pendingSignature);
    } catch {
      clearPendingPlanMutation(currentAId, pendingSignature);
      applyLocalPlanSnapshot(currentAId, cloneValue(beforePlan), cloneValue(beforePositions), action.beforeSelectedCardId, "preserve");
      takeBackFailedAction(action);
      showToast("Dependency add failed", targetCard.title, true);
    }
  }, [apiBaseForPlan, applyLocalPlanSnapshot, buildUndoGuardContext, clearPendingPlanMutation, currentActorAvatarSeed, currentActorId, markPendingPlanMutation, pushUndoAction, sessionIdForPlan, showToast, takeBackFailedAction]);

  const handleDisconnectCards = useCallback(async (sourceId: string, targetId: string) => {
    const currentAId = activePlanIdRef.current;
    if (!currentAId) return;
    const currentPlan = plansRef.current.find((candidate) => candidate.id === currentAId);
    if (!currentPlan) return;
    const targetCard = currentPlan.steps.find((card) => card.id === targetId);
    if (!targetCard || !targetCard.dependencies.includes(sourceId)) return;

    const beforePlan = cloneValue(currentPlan);
    const beforePositions = cloneValue(positionsRef.current[currentAId] ?? EMPTY_PLAN_POSITIONS);
    const afterDependencies = targetCard.dependencies.filter((dependency) => dependency !== sourceId);
    const afterPlan: Plan = {
      ...cloneValue(beforePlan),
      steps: beforePlan.steps.map((card) =>
        card.id === targetId
          ? {
              ...card,
              dependencies: cloneValue(afterDependencies),
              dependencyNotes: Object.fromEntries(Object.entries(card.dependencyNotes ?? {}).filter(([id]) => id !== sourceId)),
            }
          : cloneValue(card),
      ),
    };
    const action: UiUndoAction = {
      kind: "dependency_remove",
      planId: currentAId,
      sourceId,
      targetId,
      beforeDependencies: cloneValue(targetCard.dependencies),
      afterDependencies: cloneValue(afterDependencies),
      beforePlan,
      afterPlan,
      beforePositions,
      afterPositions: beforePositions,
      beforeSelectedCardId: selectedCardIdRef.current,
      afterSelectedCardId: selectedCardIdRef.current,
      ...buildUndoGuardContext(currentAId),
    };

    const pendingSignature = markPendingPlanMutation(currentAId, afterPlan, beforePositions);
    applyLocalPlanSnapshot(currentAId, cloneValue(afterPlan), cloneValue(beforePositions), action.afterSelectedCardId, "preserve");
    pushUndoAction(action);
    try {
      await api.updateCard(
        currentAId,
        targetId,
        { dependencies: afterDependencies },
        "rest",
        apiBaseForPlan(currentAId),
        sessionIdForPlan(currentAId),
        currentActorId,
        currentActorAvatarSeed,
      );
      clearPendingPlanMutation(currentAId, pendingSignature);
    } catch {
      clearPendingPlanMutation(currentAId, pendingSignature);
      applyLocalPlanSnapshot(currentAId, cloneValue(beforePlan), cloneValue(beforePositions), action.beforeSelectedCardId, "preserve");
      takeBackFailedAction(action);
      showToast("Dependency remove failed", targetCard.title, true);
    }
  }, [apiBaseForPlan, applyLocalPlanSnapshot, buildUndoGuardContext, clearPendingPlanMutation, currentActorAvatarSeed, currentActorId, markPendingPlanMutation, pushUndoAction, sessionIdForPlan, showToast, takeBackFailedAction]);

  const canvasCards = historySnapshot?.cards ?? steps;
  const canvasFeedbackCounts = historySnapshot ? EMPTY_FEEDBACK_COUNTS : feedbackCountMap;
  const canvasFeedbackTypes = historySnapshot ? EMPTY_FEEDBACK_TYPES : feedbackTypeMap;
  const canvasPositions = historySnapshot?.positions ?? savedPositions;
  const canvasPlanTitle = historySnapshot?.title ?? plan?.title ?? "";
  const canvasPlanId = historySnapshot?.id ?? plan?.id ?? "";
  // Feedback the user changed: saved, kept in the local list, and shared
  // with the room.
  const commitFeedbacks = (nextFeedbacks: Feedback[]) => {
    setFeedbacks(nextFeedbacks);
    if (plan) {
      syncLocalSnapshotToCollab(plan.id, plan, positionsRef.current[plan.id] ?? EMPTY_PLAN_POSITIONS, feedbacksForPlan(plan, nextFeedbacks));
    }
  };

  const patchFeedback = async (id: string, changes: { resolved?: boolean; sentToAgent?: boolean }) => {
    try {
      await api.updateFeedback(id, changes);
      commitFeedbacks(feedbacksRef.current.map((feedback) => (feedback.id === id ? { ...feedback, ...changes } : feedback)));
    } catch (error) {
      showToast("Could not update the feedback", error instanceof Error ? error.message : String(error), true);
    }
  };

  // Typed into the agent session now; the feedback stays on the card too, so
  // it is not lost if the session is gone.
  const deliverToAgent = (feedback: Pick<Feedback, "id" | "cardId" | "type" | "text">) => {
    void patchFeedback(feedback.id, { sentToAgent: true });
    handleAskChat(feedback.cardId, feedback.type, feedback.text, () => {
      void patchFeedback(feedback.id, { sentToAgent: false });
    });
  };

  const handleSendToAgent = async (c: string, t: Feedback["type"], x: string) => {
    const id = await handleAddFeedback(c, t, x);
    if (id) deliverToAgent({ id, cardId: c, type: t, text: x });
  };

  // A resend carries the person's latest words, not the thread's first line.
  const handleResendToAgent = async (feedback: Feedback) => deliverToAgent({ ...feedback, text: replyForAgent(feedback) });

  const handleReplyFeedback = async (feedback: Feedback, text: string, send: boolean): Promise<boolean> => {
    try {
      await api.replyFeedback(feedback.id, text);
    } catch (error) {
      showToast("Could not save the reply", error instanceof Error ? error.message : String(error), true);
      return false;
    }
    const next: Feedback = {
      ...feedback,
      replies: [...(feedback.replies ?? []), { author: "user", text, timestamp: Date.now() }],
      read: false,
      resolved: false,
      sentToAgent: false,
    };
    commitFeedbacks(feedbacksRef.current.map((candidate) => (candidate.id === feedback.id ? next : candidate)));
    if (send) deliverToAgent({ ...next, text: replyForAgent(next) });
    return true;
  };

  const handleAddFeedback = async (c: string, t: string, x: string): Promise<string | null> => {
    try {
      const result = await api.addFeedback(
        c,
        t as any,
        x,
        profile.userId,
        profile.username,
        profile.avatarSeed,
      );
      const nextFeedback: Feedback = {
        id: result.id,
        cardId: c,
        type: t as Feedback["type"],
        text: x,
        answer: null,
        timestamp: Date.now(),
        read: false,
        ownerUserId: profile.userId,
        ownerUsername: profile.username,
        ownerAvatarSeed: profile.avatarSeed,
      };
      const nextFeedbacks = [...feedbacksRef.current, nextFeedback];
      feedbacksRef.current = nextFeedbacks;
      commitFeedbacks(nextFeedbacks);
      return result.id;
    } catch (error) {
      showToast("Could not save the feedback", error instanceof Error ? error.message : String(error), true);
      return null;
    }
  };

  const canvasReadOnly = !!historySnapshot;
  // Cards run on the machine that owns the plan: not in the browser, and not
  // for someone who joined another person's room.
  const canRunCards = api.isDesktop() && (!collabSessionForPlan || collabSessionForPlan.status === "hosting");
  const canvasReadOnlyLabel =
    historySnapshot && activeHistoryEntry ? `History snapshot · r${activeHistoryEntry.revision}` : undefined;
  const canToolbarUndo = !canvasReadOnly && !undoRedoBusy && isUndoActionSafe(undoStack[undoStack.length - 1]);
  const canToolbarRedo = !canvasReadOnly && !undoRedoBusy && isUndoActionSafe(redoStack[redoStack.length - 1]);
  const undoDisabledReason =
    !canvasReadOnly && !undoRedoBusy && undoStack.length > 0 && !isUndoActionSafe(undoStack[undoStack.length - 1])
      ? "Remote changes invalidated your undo stack"
      : undefined;
  const redoDisabledReason =
    !canvasReadOnly && !undoRedoBusy && redoStack.length > 0 && !isUndoActionSafe(redoStack[redoStack.length - 1])
      ? "Remote changes invalidated your undo stack"
      : undefined;
  const presenceStatusLabel = collabSessionForPlan
    ? collabSessionForPlan.status === "hosting"
      ? "Hosting"
      : "Joined"
    : "Local";

  return (
    <div
      className={`fp-shell font-sans text-fp-text ${sidebarResizing ? "cursor-col-resize select-none" : ""}`}
      style={{ "--fp-sidebar-w": `${sidebarCollapsed ? 0 : sidebarWidth}px` } as React.CSSProperties}
    >
      {CUSTOM_CHROME && <WindowControls />}
      <aside
        className="fp-sidebar"
        style={{ width: sidebarCollapsed ? 0 : sidebarWidth, transition: sidebarResizing ? "none" : undefined }}
        aria-hidden={sidebarCollapsed}
        inert={sidebarCollapsed}
      >
        <div className="fp-sidebar-inner" style={{ width: sidebarWidth }}>
        <Sidebar
          plans={plans}
          projects={projects}
          projectHealth={projectHealth}
          activeId={activePlanId}
          onSelect={setActivePlanId}
          onOpenProject={handleOpenProject}
          onRenameProject={handleRenameProject}
          onRelinkProject={handleRelinkProject}
          onRemoveProject={handleRemoveProject}
          onRevealProject={handleRevealProject}
          onDelete={handleDeletePlan}
          onTogglePin={handleTogglePin}
          onImport={importPlan}
          onNewPlan={handleNewPlan}
          onPlanWithAgent={api.isDesktop() ? () => void handlePlanWithAgent() : undefined}
          onOpenSettings={handleOpenSettings}
          connected={connected}
          onConnectPlan={handleOpenConnectModal}
          onDisconnectPlan={collabSessionForPlan ? () => void handleDisconnectSession(collabSessionForPlan.roomId) : undefined}
          collabSession={collabSessionForPlan}
          collabTransportState={collabTransportForPlan}
          collabSessionCount={collabSessionList.length}
          collabStatusByPlan={collabStatusByPlan}
          onToggleSidebar={toggleSidebar}
        />
        </div>
        {!sidebarCollapsed && (
          <div
            className="fp-sidebar-resizer"
            data-active={sidebarResizing}
            onPointerDown={startSidebarResize}
            onDoubleClick={() => {
              setSidebarWidth(260);
              localStorage.setItem("flowplan.sidebar.width", "260");
            }}
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize sidebar"
          />
        )}
      </aside>

      <main
        className="fp-main"
        style={
          {
            "--fp-agent-w": `${api.isDesktop() && terminalOpen ? agentWidth : 0}px`,
            // Everything lying over the canvas's right edge: agent, history, card.
            "--fp-agent-over": `${
              (api.isDesktop() && terminalOpen ? agentWidth : 0) +
              (histOpen ? 320 + (histCard || oldCard ? 450 : 0) : selectedCard ? 450 : 0)
            }px`,
          } as React.CSSProperties
        }
      >
        <div className="fp-stage">
      <div className="absolute inset-0">
        {!plan ? (
          <div className="absolute inset-y-0 right-0" style={{ left: "var(--fp-sidebar-w, 0px)" }}>
          <EmptyStart
            connected={connected}
            desktop={api.isDesktop()}
            projects={projects}
            defaultAgent={defaultAgent}
            onStart={(projectId, tool, message) => void handlePlanWithAgent(projectId, tool, message)}
            onChooseFolder={() => chooseProjectFolder("Choose the project to plan in")}
            onNewPlan={(projectId) => handleNewPlan(projectId)}
            onConnectAgent={() => {
              setSettingsSection("mcp");
              setSettingsOpen(true);
            }}
            onInstallAgent={() => {
              setSettingsSection("agents");
              setSettingsOpen(true);
            }}
            onShowChat={(sessionId) => {
              terminals.setActive(sessionId);
              setTerminalOpen(true);
            }}
          />
          </div>
        ) : (
          <div className="absolute inset-0">
            <div className="absolute inset-0">
            <FlowCanvas
              cards={canvasCards}
              onSelectCard={canvasReadOnly ? selectHistoryCard : selectCard}
              feedbackCounts={canvasFeedbackCounts}
              feedbackTypes={canvasFeedbackTypes}
              planTitle={canvasPlanTitle}
              planId={canvasPlanId}
              onFileClick={onFileClick}
              highlightMap={highlightMap}
              savedPositions={canvasPositions}
              onPositionsChange={canvasReadOnly ? () => {} : onPositionsChange}
              onAddCard={handleNewCard}
              onEditCard={canvasReadOnly ? undefined : handleEditCard}
              onDeleteCard={canvasReadOnly ? undefined : handleDeleteCard}
              onConnectCards={canvasReadOnly ? undefined : handleConnectCards}
              onDisconnectCards={canvasReadOnly ? undefined : handleDisconnectCards}
              onExportSvgReady={handleExportSvgReady}
              readOnly={canvasReadOnly}
              readOnlyLabel={canvasReadOnlyLabel}
              onRunCard={canRunCards ? handleRunCard : undefined}
              onSendToChat={canRunCards && !canvasReadOnly ? handleSendToChat : undefined}
              onFrameChange={setCanvasFrame}
              onViewportChange={setCanvasViewport}
              projectNames={projectNames}
            />
            </div>
            {plan.steps.length === 0 && !canvasReadOnly && (
              <div className="pointer-events-none absolute inset-y-0 right-0" style={{ left: "var(--fp-sidebar-w, 0px)" }}>
                <EmptyStart
                  connected={connected}
                  desktop={api.isDesktop()}
                  projects={projects}
                  defaultAgent={defaultAgent}
                  plan={{ id: plan.id, title: plan.title, projectName: projects.find((candidate) => candidate.id === plan.projectId)?.name ?? null }}
                  onStart={(_projectId, tool, message) => {
                    setTerminalOpen(true);
                    terminals
                      .ask(plan.id, tool, message)
                      .catch((error) => showToast("Could not reach the chat", error instanceof Error ? error.message : String(error), true));
                  }}
                  onChooseFolder={() => Promise.resolve(null)}
                  onNewPlan={() => {}}
                  onAddCard={handleNewCard}
                  onConnectAgent={() => {
                    setSettingsSection("mcp");
                    setSettingsOpen(true);
                  }}
                  onInstallAgent={() => {
                    setSettingsSection("agents");
                    setSettingsOpen(true);
                  }}
                  onShowChat={(sessionId) => {
                    terminals.setActive(sessionId);
                    setTerminalOpen(true);
                  }}
                />
              </div>
            )}
          </div>
        )}
      </div>
          {/* The toolbar shares the title bar row and floats over the canvas: no bar of its own. */}
          <header
            className="fp-titlebar"
            data-tauri-drag-region="deep"
            data-titlebar
            style={{
              paddingLeft: sidebarCollapsed ? (OVERLAY_TITLEBAR ? 84 : 12) : sidebarWidth + 12,
              // Panels lie under the toolbar on macOS; on Linux and Windows they
              // start below it (see .fp-custom-chrome), so it keeps its width.
              paddingRight: "calc(var(--fp-toolbar-over, var(--fp-agent-over, 0px)) + var(--fp-toolbar-wc, 0px) + 12px)",
            }}
          >
        {sidebarCollapsed && (
          <div className="fp-tool-group"><button type="button" className="fp-tool-btn" aria-label="Show sidebar" title="Show sidebar (⌘B)" onClick={toggleSidebar}>
            <SidebarSimple size={16} />
          </button></div>
        )}
          {plan ? (
          <Toolbar
            presence={
              <div
                className="inline-flex shrink-0 items-center gap-2"
                title={`${presenceStatusLabel} · ${activeUsers.length} active${collabSessionForPlan ? ` · ${collabSessionForPlan.roomId}` : ""}`}
              >
                {collabSessionForPlan && (
                  <span
                    className={`h-2 w-2 rounded-full ${collabSessionForPlan.status === "hosting" ? "bg-fp-accent" : "bg-fp-info"}`}
                    aria-label={presenceStatusLabel}
                  />
                )}
                <AvatarGroup users={activeUsers} />
              </div>
            }
            plan={plan}
            onToggleHistory={handleToggleHistory}
            historyOpen={histOpen}
            terminalOpen={terminalOpen}
            onToggleTerminal={api.isDesktop() ? () => setTerminalOpen((open) => !open) : undefined}
            planRun={
              api.isDesktop() && !canvasReadOnly
                ? {
                    running: planRun.state?.planId === plan.id,
                    settled: planRun.progress.settled,
                    total: planRun.progress.total,
                    blocked:
                      plan.steps.length === 0
                        ? "Add cards to run the plan"
                        : plan.steps.some((step) => step.run?.status === "running")
                          ? "A card is running. Run the plan once it finishes."
                          : null,
                    onStart: (tool) => {
                      if (planRun.state) {
                        showToast("A plan is already running", "Stop it before running another one.", true);
                        return;
                      }
                      if (!plan.projectId || projectHealth[plan.projectId]?.exists === false) {
                        showToast("Choose a project folder first", "The agent needs the folder this plan works in. Pick it from the folder button.", true);
                        return;
                      }
                      planRun.start(plan.id, tool);
                    },
                    onStop: planRun.stop,
                    onOpenChat: (tool) => {
                      if (!plan.projectId || projectHealth[plan.projectId]?.exists === false) {
                        showToast("Choose a project folder first", "The agent needs the folder this plan works in. Pick it from the folder button.", true);
                        return;
                      }
                      void openPlanChat(plan.id, tool);
                    },
                  }
                : undefined
            }
            onExportSvg={exportSvg}
            onExportJson={exportJson}
            onAddCard={handleNewCard}
            canUndo={canToolbarUndo}
            canRedo={canToolbarRedo}
            onUndo={handleUndo}
            onRedo={handleRedo}
            undoDisabledReason={undoDisabledReason}
            redoDisabledReason={redoDisabledReason}
            planTitle={plan.title}
            planId={plan.id}
            projects={projects}
            projectHealth={projectHealth}
            onMoveToProject={(projectId) => void handleMovePlanToProject(plan.id, projectId)}
            onMoveToNewFolder={() => void handleMovePlanToNewFolder(plan.id)}
            onRelinkProject={handleRelinkProject}
            onRevealProject={handleRevealProject}
          />
          ) : (
            <span className="text-[13px] font-semibold text-white/70">FlowPlan</span>
          )}
          </header>
        </div>

      {histOpen && (histCard || oldCard) && (
        <div
          className="fp-dock-right fp-dock-glass fp-dock-compare w-[var(--spacing-fp-drawer)]"
          style={{ right: "calc(var(--fp-agent-w, 0px) + var(--spacing-fp-history))" }}
        >
          <CardCompare
            before={oldCard}
            after={histCard}
            label={activeHistoryEntry ? `Revision ${activeHistoryEntry.revision}` : "History"}
            allCards={historySnapshot?.cards ?? steps}
            onFileClick={onFileClick}
            onClose={() => {
              setHistCard(null);
              setOldCard(null);
            }}
          />
        </div>
      )}

      {histOpen && (
        <div
          className="fp-dock-right fp-dock-glass fp-dock-history w-[var(--spacing-fp-history)]"
        >
          <HistoryPanel
            entries={history}
            pageLimit={HISTORY_PAGE_LIMIT}
            selectedEntryId={selectedHistoryEntryId}
            profile={profile}
            onSelect={handleHistorySelect}
            onCardClick={(change) => {
              setSelectedCardId(null);
              setHistCard(change.after || null);
              setOldCard(change.before || null);
            }}
            onClose={() => {
              setHistOpen(false);
              setSelectedHistoryEntryId(null);
              setOldCard(null);
              setHistCard(null);
            }}
            onClear={async () => {
              if (activePlanId) {
                historyLoadGenerationRef.current += 1;
                try {
                  await api.clearHistory(
                    activePlanId,
                    apiBaseForPlan(activePlanId),
                    sessionIdForPlan(activePlanId),
                  );
                } catch {
                  showToast("Clear history failed", "", true);
                  return;
                }
                historyLoadGenerationRef.current += 1;
                setHistory([]);
                setSelectedHistoryEntryId(null);
                setOldCard(null);
                setHistCard(null);
              }
            }}
          />
        </div>
      )}

      {!histOpen && selectedCard && (
        <div
          className="fp-dock-right fp-dock-glass fp-dock-card w-[var(--spacing-fp-drawer)]"
        >
          <DetailDrawer
            key={[
              selectedCard.id,
              selectedCard.title,
              selectedCard.description,
              selectedCard.type,
              selectedCard.projectId ?? "",
              selectedCard.files.join("|"),
              selectedCard.dependencies.join("|"),
            ].join("::")}
            card={selectedCard}
            projects={projects}
            planProjectId={plan?.projectId ?? null}
            onSendToAgent={canRunCards && plan && !canvasReadOnly ? (c, t, x) => void handleSendToAgent(c, t, x) : undefined}
            onResendToAgent={canRunCards && plan && !canvasReadOnly ? (fb) => void handleResendToAgent(fb) : undefined}
            onReplyFeedback={canvasReadOnly ? undefined : handleReplyFeedback}
            onResolveFeedback={(id, resolved) => void patchFeedback(id, { resolved })}
            chatLive={!!terminals.chatTarget(plan?.id, selectedCard.id)}
            chatAgentLabel={TOOL_LABEL[(terminals.chatTarget(plan?.id, selectedCard.id)?.info.tool as CliTool | undefined) ?? defaultAgent]}
            runSection={
              plan && (canRunCards || (selectedCard.run && selectedCard.run.status !== "pending")) ? (
                <RunSection
                  card={selectedCard}
                  planId={plan.id}
                  canRun={canRunCards && !canvasReadOnly}
                  planRunning={planRun.state?.planId === plan.id}
                  onRun={() => handleRunCard(selectedCard.id)}
                  onSetStatus={(planId, cardId, status) => void runFlow.setStatus(planId, cardId, status)}
                />
              ) : undefined
            }
            feedbacks={feedbacks.filter((f) => f.cardId === selectedCard.id)}
            onClose={() => setSelectedCardId(null)}
            onAddFeedback={(c, t, x) => void handleAddFeedback(c, t, x)}
            onDeleteFeedback={async (id) => {
              try {
                await api.deleteFeedback(id);
                const nextFeedbacks = feedbacksRef.current.filter((feedback) => feedback.id !== id);
                setFeedbacks(nextFeedbacks);
                if (plan) {
                  syncLocalSnapshotToCollab(
                    plan.id,
                    plan,
                    positionsRef.current[plan.id] ?? EMPTY_PLAN_POSITIONS,
                    feedbacksForPlan(plan, nextFeedbacks),
                  );
                }
              } catch {}
            }}
            planTitle={plan?.title || ""}
            planId={plan?.id || ""}
            onFileClick={onFileClick}
            allCards={steps}
            onSelectCard={(id) => {
              setSelectedCardId(id);
            }}
            onEditCard={async (pid, cid, updates) => {
              const currentPlan = plansRef.current.find((candidate) => candidate.id === pid);
              if (!currentPlan) return;
              const currentCard = currentPlan.steps.find((candidate) => candidate.id === cid);
              if (!currentCard) return;

              const beforePlan = cloneValue(currentPlan);
              const currentPositions = cloneValue(positionsRef.current[pid] ?? EMPTY_PLAN_POSITIONS);
              const nextCard: Card = {
                ...cloneValue(currentCard),
                ...(updates.title !== undefined ? { title: updates.title } : {}),
                ...(updates.description !== undefined ? { description: updates.description } : {}),
                ...(updates.type !== undefined ? { type: updates.type } : {}),
                ...(updates.projectId !== undefined ? { projectId: updates.projectId || null } : {}),
                ...(updates.files !== undefined ? { files: cloneValue(updates.files) } : {}),
                ...(updates.dependencies !== undefined ? { dependencies: cloneValue(updates.dependencies) } : {}),
                ...(updates.dependencyNotes !== undefined ? { dependencyNotes: cloneValue(updates.dependencyNotes) } : {}),
              };
              const optimisticPlan: Plan = {
                ...cloneValue(beforePlan),
                steps: beforePlan.steps.map((candidate) => (candidate.id === cid ? nextCard : cloneValue(candidate))),
              };
              const pendingSignature = markPendingPlanMutation(pid, optimisticPlan, currentPositions);
              applyLocalPlanSnapshot(pid, optimisticPlan, currentPositions, cid, "invalidate");
              try {
                await api.updateCard(
                  pid,
                  cid,
                  updates,
                  "rest",
                  apiBaseForPlan(pid),
                  sessionIdForPlan(pid),
                  currentActorId,
                  currentActorAvatarSeed,
                );
                clearPendingPlanMutation(pid, pendingSignature);
              } catch {
                clearPendingPlanMutation(pid, pendingSignature);
                applyLocalPlanSnapshot(pid, beforePlan, currentPositions, cid, "ignore");
              }
            }}
          />
        </div>
      )}

            {api.isDesktop() && (
              <TerminalPanel
                width={agentWidth}
                onResize={setAgentWidth}
                findCard={(planId, cardId) => plans.find((candidate) => candidate.id === planId)?.steps.find((step) => step.id === cardId)}
                open={terminalOpen}
                onClose={() => setTerminalOpen(false)}
                project={projects.find((candidate) => candidate.id === plan?.projectId) ?? null}
                planId={plan?.id ?? null}
                onShowCard={(planId, cardId) => {
                  setActivePlanId(planId);
                  setSelectedCardId(cardId);
                }}
                onError={(title, detail) => showToast(title, detail, true)}
              />
            )}
      </main>

      <CollabCursorLayer cursors={activeCollabCursors} frame={canvasFrame} viewport={canvasViewport} />

      {codeViewer && (
        <CodeViewer
          key={`${codeViewer.cardId}:${codeViewer.path}`}
          path={codeViewer.path}
          change={codeViewer.change}
          planId={activePlanId ?? undefined}
          cardId={codeViewer.cardId || undefined}
          onAskForCode={
            canvasReadOnly
              ? undefined
              : (filePath, change) => {
                  void handleAddFeedback(
                    codeViewer.cardId,
                    "directive",
                    `Write the code for \`${filePath}\`${change.summary ? ` (${change.summary})` : ""}. Use set_file_change with before/after hunks copied from the current file, or the full content for a new file.`,
                  ).then(() => showToast("Asked the agent", filePath));
                  setCodeViewer(null);
                }
          }
          onClose={() => setCodeViewer(null)}
          onSave={async (filePath, newContent) => {
            if (!activePlanId || !codeViewer.cardId) throw new Error("Missing active plan");
            const currentPlan = plansRef.current.find((candidate) => candidate.id === activePlanId);
            if (!currentPlan) throw new Error("Plan not found");
            const card = steps.find((s) => s.id === codeViewer.cardId);
            if (!card) throw new Error("Card not found");
            const updatedFileChanges = {
              ...card.fileChanges,
              [filePath]: { ...codeViewer.change, content: newContent },
            };
            const beforePlan = cloneValue(currentPlan);
            const currentPositions = cloneValue(positionsRef.current[activePlanId] ?? EMPTY_PLAN_POSITIONS);
            const optimisticPlan: Plan = {
              ...cloneValue(beforePlan),
              steps: beforePlan.steps.map((step) =>
                step.id === codeViewer.cardId
                  ? { ...cloneValue(step), fileChanges: updatedFileChanges }
                  : cloneValue(step),
              ),
            };
            const pendingSignature = markPendingPlanMutation(activePlanId, optimisticPlan, currentPositions);
            applyLocalPlanSnapshot(activePlanId, optimisticPlan, currentPositions, codeViewer.cardId, "invalidate");
            try {
              await api.updateCard(
                activePlanId,
                codeViewer.cardId,
                { fileChanges: updatedFileChanges },
                "rest",
                apiBaseForPlan(activePlanId),
                sessionIdForPlan(activePlanId),
                currentActorId,
                currentActorAvatarSeed,
              );
              clearPendingPlanMutation(activePlanId, pendingSignature);
              showToast("Saved", filePath);
            } catch (error) {
              clearPendingPlanMutation(activePlanId, pendingSignature);
              applyLocalPlanSnapshot(activePlanId, beforePlan, currentPositions, codeViewer.cardId, "ignore");
              showToast("Save failed", filePath, true);
              throw error;
            }
          }}
        />
      )}

      {newPlanModal && (
        <NewPlanModal
          projects={projects}
          defaultProjectId={newPlanProjectId}
          onChooseFolder={() => chooseProjectFolder("Choose the plan's project folder")}
          actorId={currentActorId}
          actorAvatarSeed={currentActorAvatarSeed}
          onClose={() => setNewPlanModal(false)}
          onCreated={(newPlan) => {
            setPlans((prev) => [newPlan, ...prev]);
            setPositions((prev) => ({ ...prev, [newPlan.id]: EMPTY_PLAN_POSITIONS }));
            setActivePlanId(newPlan.id);
            setNewPlanModal(false);
            showToast("Plan created", newPlan.title);
          }}
        />
      )}

      {newCardModal && plan && (
        <NewCardModal
          planId={plan.id}
          planProjectId={plan.projectId ?? null}
          projects={projects}
          existingCards={steps}
          apiBase={apiBaseForPlan(plan.id)}
          sessionId={sessionIdForPlan(plan.id)}
          actorId={currentActorId}
          actorAvatarSeed={currentActorAvatarSeed}
          onClose={() => setNewCardModal(false)}
          onCreated={(card) => {
            const currentPlan = plansRef.current.find((candidate) => candidate.id === plan.id);
            if (currentPlan) {
              const beforePlan = cloneValue(currentPlan);
              const beforePositions = cloneValue(positionsRef.current[plan.id] ?? EMPTY_PLAN_POSITIONS);
              const afterPlan: Plan = {
                ...cloneValue(beforePlan),
                steps: [...beforePlan.steps.map((step) => cloneValue(step)), cloneValue(card)],
              };
              const action: UiUndoAction = {
                kind: "card_add",
                planId: plan.id,
                card: cloneValue(card),
                beforePlan,
                afterPlan,
                beforePositions,
                afterPositions: beforePositions,
                beforeSelectedCardId: selectedCardIdRef.current,
                afterSelectedCardId: card.id,
                ...buildUndoGuardContext(plan.id),
              };
              applyLocalPlanSnapshot(plan.id, cloneValue(afterPlan), cloneValue(beforePositions), card.id, "preserve");
              pushUndoAction(action);
            } else {
              setSelectedCardId(card.id);
            }
            setNewCardModal(false);
            showToast("Card added", "");
          }}
        />
      )}

      {settingsOpen && (
        <SettingsModal
          profile={profile}
          onClose={() => setSettingsOpen(false)}
          onSave={handleSaveProfile}
          onOpenTerminal={() => setTerminalOpen(true)}
          projects={projects}
          initialSection={settingsSection}
        />
      )}

      {connectModalOpen && (
        <ConnectPlanModal
          plan={plan}
          session={connectModalSession}
          onClose={() => setConnectModalOpen(false)}
          onConnect={handleStartCollabSession}
          busy={collabBusy}
        />
      )}

      {rejoinPrompt && (
        <div
          className="fixed inset-0 fp-scrim z-[1200] flex items-center justify-center animate-modal-overlay"
          onClick={() => setRejoinPrompt(null)}
        >
          <Sheet
            className="relative w-[420px] flex flex-col animate-modal-in rounded-[22px] overflow-hidden p-6"
            onClick={(event) => event.stopPropagation()}
          >
            <h1 className="text-[16px] font-semibold text-fp-text mb-3">Host Has The Latest Shared Version</h1>
            <p className="text-[13px] text-white/50 leading-relaxed whitespace-pre-line mb-5">
              You edited this plan after the host session ended. Rejoining will use the host&apos;s current shared state.
              {"\n\n"}
              Choose what to do with your local changes first.
            </p>
            <div className="rounded-[18px] border border-white/[0.06] bg-white/[0.025] px-4 py-3.5 mb-5">
              <div className="text-[11px] uppercase tracking-[0.12em] text-white/28 font-mono">Room</div>
              <div className="mt-1 text-[13px] font-medium text-white/78">{rejoinPrompt.fork.roomId}</div>
              <div className="mt-2 text-[11px] text-white/34">Shared plan: {rejoinPrompt.fork.planTitle}</div>
            </div>
            <div className="flex flex-col gap-2">
              <Button
                variant="accent"
                size="md"
                onClick={() => void handleResolveForkAndJoin("discard")}
                disabled={collabBusy}
                className="w-full"
              >
                Sync To Host
              </Button>
              <Button
                variant="secondary"
                size="md"
                onClick={() => void handleResolveForkAndJoin("duplicate")}
                disabled={collabBusy}
                className="w-full"
              >
                Duplicate Local Copy, Then Sync
              </Button>
              <Button variant="ghost" size="md" onClick={() => setRejoinPrompt(null)} disabled={collabBusy} className="w-full">
                Cancel
              </Button>
            </div>
          </Sheet>
        </div>
      )}

      {dialog && (
        <div
          className="fixed inset-0 fp-scrim z-[1200] flex items-center justify-center animate-modal-overlay"
          onClick={() => setDialog(null)}
        >
          <Sheet
            className="relative w-[380px] flex flex-col animate-modal-in rounded-[22px] overflow-hidden p-6 text-center"
            onClick={(e) => e.stopPropagation()}
          >
            <h1 className="text-[16px] font-semibold text-fp-text mb-3">{dialog.title}</h1>
            <p className="text-[13px] text-white/50 leading-relaxed whitespace-pre-line mb-5">{dialog.message}</p>
            <Button variant="secondary" size="md" onClick={() => setDialog(null)} className="w-full">
              OK
            </Button>
          </Sheet>
        </div>
      )}

      {runFlow.element}


      {quitPrompt !== null && (
        <ConfirmDialog
          title={quitPrompt === 1 ? "A terminal is still running" : `${quitPrompt} terminals are still running`}
          onCancel={() => setQuitPrompt(null)}
          actions={[
            {
              label: "Quit and stop them",
              variant: "danger",
              onClick: () => {
                setQuitPrompt(null);
                void api.quitApp();
              },
            },
            {
              label: "Show terminals",
              onClick: () => {
                setQuitPrompt(null);
                setTerminalOpen(true);
              },
            },
          ]}
        >
          Quitting stops them. Cards that were running go back to not started; files the agents already changed stay
          as they are.
        </ConfirmDialog>
      )}

      {toast && (
        <Sheet
          role={toast.error ? "alert" : "status"}
          className="animate-toast fixed bottom-4 right-4 z-[1100] flex w-[320px] items-start gap-2.5 rounded-[14px] py-3 pl-3.5 pr-3"
        >
          <span className={`mt-[5px] h-2 w-2 shrink-0 rounded-full ${toast.error ? "bg-[#ff6b61]" : "bg-[#30d158]"}`} aria-hidden />
          <div className="min-w-0 flex-1">
            <div className={`text-[12.5px] font-semibold leading-snug ${toast.error ? "text-[#ff8a80]" : "text-white/92"}`}>{toast.text}</div>
            {toast.file && (
              <div
                className={`mt-0.5 line-clamp-3 break-words text-[11.5px] leading-snug text-white/50 ${/\s/.test(toast.file) ? "" : "font-mono text-[11px]"}`}
                title={toast.file}
              >
                {toast.file}
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={() => setToast(null)}
            aria-label="Dismiss"
            className="-mr-0.5 -mt-0.5 grid h-5 w-5 shrink-0 cursor-pointer place-items-center rounded-full border-none bg-transparent p-0 text-white/35 transition-colors hover:bg-white/[0.08] hover:text-white/80"
          >
            <X size={11} weight="bold" />
          </button>
        </Sheet>
      )}
    </div>
  );
}
