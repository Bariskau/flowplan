import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import type {
  CollabProfile,
  CollabSession,
  CollabTransportState,
  ConnectPlanDraft,
  Feedback,
  Plan,
} from "../types";
import * as api from "../lib/api";
import {
  createHostSession,
  createJoinSession,
  loadConnectionDefaults,
  saveConnectionDefaults,
} from "../lib/collab";
import { FlowPlanCollabDoc } from "../lib/collabDoc";
import { FlowPlanPeerSession, type SharedPlanSnapshot } from "../lib/p2p";
import {
  EMPTY_PLAN_POSITIONS,
  buildPlanSignature,
  buildSharedSnapshotSignature,
  cloneValue,
  feedbacksForPlan,
  mergeFeedbacksForPlan,
  type PlanPositions,
  type PositionsByPlan,
} from "../lib/planSignature";

const CURSOR_STALE_TIMEOUT_MS = 30_000;

type CollabSessionMap = Record<string, CollabSession>;
type CollabTransportStateMap = Record<string, CollabTransportState>;
type CursorPresence = { x: number; y: number; active: boolean; lastUpdated: number };
type CursorPresenceMap = Record<string, Record<string, CursorPresence>>;
export type CollabCursor = { sessionId: string; username: string; avatarSeed: string; x: number; y: number };
export type DisconnectedFork = {
  roomId: string;
  planId: string;
  planTitle: string;
  baselineSignature: string | null;
  disconnectedAt: number;
};
export type RejoinPrompt = { draft: ConnectPlanDraft; fork: DisconnectedFork };

function isTerminalCollabError(message: string) {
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
}

function describeCollabError(message: string) {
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
}

function applyCollabSnapshotToLocalState(
  session: CollabSession,
  setPlans: Dispatch<SetStateAction<Plan[]>>,
  setPositions: Dispatch<SetStateAction<PositionsByPlan>>,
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

/** The session map with `roomId`'s snapshot (and the plan it binds) replaced. */
function withRoomSnapshot(prev: CollabSessionMap, roomId: string, snapshot: SharedPlanSnapshot): CollabSessionMap {
  return prev[roomId]
    ? {
        ...prev,
        [roomId]: {
          ...prev[roomId],
          planId: snapshot.plan.id,
          planTitle: snapshot.plan.title,
          snapshot,
        },
      }
    : prev;
}

function withoutRoom<T>(prev: Record<string, T>, roomId: string): Record<string, T> {
  if (!prev[roomId]) return prev;
  const { [roomId]: _removed, ...rest } = prev;
  return rest;
}

type CollabRoomsInputs = {
  profile: CollabProfile;
  /** The plan on screen, its layout and its feedback: shared with its room as they change. */
  plan: Plan | null;
  planPositions: PlanPositions;
  planFeedbacks: Feedback[];
  plansRef: MutableRefObject<Plan[]>;
  positionsRef: MutableRefObject<PositionsByPlan>;
  feedbacksRef: MutableRefObject<Feedback[]>;
  activePlanIdRef: MutableRefObject<string | null>;
  setPlans: Dispatch<SetStateAction<Plan[]>>;
  setPositions: Dispatch<SetStateAction<PositionsByPlan>>;
  setFeedbacks: Dispatch<SetStateAction<Feedback[]>>;
  setActivePlanId: Dispatch<SetStateAction<string | null>>;
  /** A peer's snapshot is about to replace a plan: lets undo drop what it no longer matches. */
  onPeerPlanChange: (planId: string, nextPlan: Plan, nextPositions: PlanPositions) => void;
  showToast: (text: string, file: string, error?: boolean) => void;
  showDialog: (title: string, message: string) => void;
  /** Like showDialog, and also hides a toast that is up. */
  showCollabDialog: (title: string, message: string) => void;
  closeConnectModal: () => void;
  apiBaseForPlan: (planId: string | null | undefined) => string;
  currentActorId: string;
  currentActorAvatarSeed: string;
};

/**
 * Collaboration rooms: starting, joining and leaving them, the shared doc and
 * peer connection of each, cursor presence, and keeping the plan on screen in
 * step with its room.
 */
export function useCollabRooms(inputs: CollabRoomsInputs) {
  const { profile, plan, planPositions, planFeedbacks } = inputs;
  const inputsRef = useRef(inputs);
  inputsRef.current = inputs;

  const [collabSessions, setCollabSessions] = useState<CollabSessionMap>({});
  const [collabTransportStates, setCollabTransportStates] = useState<CollabTransportStateMap>({});
  const [cursorPresences, setCursorPresences] = useState<CursorPresenceMap>({});
  const [disconnectedForks, setDisconnectedForks] = useState<Record<string, DisconnectedFork>>({});
  const [collabBusy, setCollabBusy] = useState(false);
  const [rejoinPrompt, setRejoinPrompt] = useState<RejoinPrompt | null>(null);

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

  const buildPeerSnapshot = useCallback((planId?: string | null): SharedPlanSnapshot | null => {
    const { activePlanIdRef, plansRef, positionsRef, feedbacksRef } = inputsRef.current;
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
    setCollabTransportStates((prev) => withoutRoom(prev, roomId));
    setCursorPresences((prev) => withoutRoom(prev, roomId));
  }, []);

  const clearDisconnectedFork = useCallback((roomId: string) => {
    setDisconnectedForks((prev) => withoutRoom(prev, roomId));
  }, []);

  const rememberDisconnectedFork = useCallback((session: CollabSession) => {
    if (session.status !== "joined" || !session.planId) return;
    const { plansRef, positionsRef } = inputsRef.current;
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
    const { plansRef, positionsRef } = inputsRef.current;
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
    const { plansRef, setPlans, setPositions, setFeedbacks, setActivePlanId, onPeerPlanChange } = inputsRef.current;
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
    onPeerPlanChange(snapshot.plan.id, snapshot.plan, snapshot.positions);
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
    setCollabSessions((prev) => withRoomSnapshot(prev, roomId, snapshot));
    // Only switch the view when the room first binds; later edits must not pull
    // the user away from whatever plan they are looking at.
    if (isFirstBinding) setActivePlanId(snapshot.plan.id);
    window.setTimeout(() => {
      delete applyingPeerSnapshotRoomsRef.current[roomId];
    }, 0);
  }, []);

  /** Shares a local edit of `planId` with its room, if it has one. */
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
      feedbacks: cloneValue(nextFeedbacks ?? feedbacksForPlan(nextPlan, inputsRef.current.feedbacksRef.current)),
    };
    const signature = buildSharedSnapshotSignature(snapshot);
    lastLocalCollabSyncSignaturesRef.current[roomId] = signature;
    setCollabSessions((prev) => withRoomSnapshot(prev, roomId, snapshot));
    collabDocsRef.current[roomId]?.syncFromSnapshot(snapshot, { kind: "local-ui" });
  }, [getCollabSessionForPlanId]);

  // One shared doc and one peer connection per room; rooms that are gone are torn down.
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

          setCollabSessions((prev) => withRoomSnapshot(prev, roomId, snapshot));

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
            const { showToast } = inputsRef.current;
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
            setCollabSessions((prev) => withoutRoom(prev, roomId));
            inputsRef.current.showToast(
              latestSession?.status === "joined" ? "Collaboration ended · editing local copy" : "Collaboration ended",
              roomId,
              true,
            );
          },
          onError: (message) => {
            if (isTerminalCollabError(message)) {
              destroyCollabRoom(roomId);
              setCollabSessions((prev) => withoutRoom(prev, roomId));
              const details = describeCollabError(message);
              inputsRef.current.showCollabDialog(details.title, details.message);
              return;
            }
            inputsRef.current.showToast(message, roomId, true);
          },
        });
        peerSessionsRef.current[roomId] = peer;
        peer.connect();
      }
    });
  }, [applyPeerSnapshot, buildPeerSnapshot, collabSessions, destroyCollabRoom, rememberDisconnectedFork, resolveParticipantAvatarSeed, resolveParticipantLabel]);

  useEffect(() => {
    return () => {
      Object.keys(peerSessionsRef.current).forEach((roomId) => destroyCollabRoom(roomId));
    };
  }, [destroyCollabRoom]);

  // Cursors that stopped moving long ago are dropped.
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
  const activeCollabCursors = useMemo<CollabCursor[]>(() => {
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
      .filter((cursor): cursor is CollabCursor & { lastUpdated: number } => !!cursor)
      .sort((left, right) => left.lastUpdated - right.lastUpdated)
      .map(({ lastUpdated: _lastUpdated, ...cursor }) => cursor);
  }, [collabSessionForPlan, cursorPresences]);

  // Local edits to the plan on screen go to its room (unless they came from it).
  const collabPlanSignature = useMemo(
    () =>
      collabSessionForPlan && plan
        ? buildSharedSnapshotSignature({
            plan,
            positions: planPositions,
            feedbacks: planFeedbacks,
          })
        : null,
    [collabSessionForPlan, planFeedbacks, plan, planPositions],
  );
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
      positions: cloneValue(planPositions),
      feedbacks: cloneValue(planFeedbacks),
    };
    lastPeerSnapshotSignaturesRef.current[roomId] = collabPlanSignature;
    setCollabSessions((prev) => withRoomSnapshot(prev, roomId, snapshot));
    collabDocsRef.current[roomId]?.syncFromSnapshot(snapshot, { kind: "local-ui" });
  }, [collabPlanSignature, collabSessionForPlan, planFeedbacks, plan, planPositions]);

  /** Sends this window's cursor to a room. */
  const broadcastCursor = useCallback(
    (roomId: string, cursor: { x: number; y: number; active: boolean }, selfSessionId: string) => {
      peerSessionsRef.current[roomId]?.broadcastCursor(cursor, selfSessionId);
    },
    [],
  );

  /** The plan was deleted: its rooms close. */
  const closeRoomsForPlan = useCallback((planId: string) => {
    setCollabSessions((prev) => {
      const next = { ...prev };
      Object.entries(prev).forEach(([roomId, session]) => {
        if (session.planId !== planId) return;
        destroyCollabRoom(roomId);
        delete next[roomId];
      });
      return next;
    });
  }, [destroyCollabRoom]);

  /** The profile changed: every room shows the new name and avatar for this window. */
  const updateSelfProfile = useCallback((nextProfile: CollabProfile) => {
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

  const beginCollabSession = useCallback(async (draft: ConnectPlanDraft) => {
    const { activePlanIdRef, plansRef, positionsRef, feedbacksRef, setPlans, setPositions, setFeedbacks, setActivePlanId, showDialog, showToast, closeConnectModal } =
      inputsRef.current;
    const currentPlanId = activePlanIdRef.current;
    if (collabSessionsRef.current[draft.roomId.trim()]) {
      showDialog("Room Already Connected", "This room is already active in the current app window.");
      return;
    }
    if (draft.mode === "host" && !currentPlanId) {
      showDialog("Select A Plan", "Choose the plan you want to host before starting a collaboration session.");
      return;
    }
    if (draft.mode === "host" && getCollabSessionForPlanId(currentPlanId)) {
      showDialog(
        "Plan Already Connected",
        "This plan already has an active collaboration session. Disconnect it first to host a new room.",
      );
      return;
    }
    setCollabBusy(true);
    try {
      const currentPlan = plansRef.current.find((candidate) => candidate.id === currentPlanId) ?? null;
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
      closeConnectModal();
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
  }, [clearDisconnectedFork, getCollabSessionForPlanId, profile]);

  /** Joining a room this window left after editing its copy asks first. */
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
    const { plansRef, apiBaseForPlan, currentActorId, currentActorAvatarSeed, showToast } = inputsRef.current;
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
  }, [beginCollabSession, rejoinPrompt]);

  const handleDisconnectSession = useCallback(async (roomId?: string | null) => {
    const { showToast, closeConnectModal } = inputsRef.current;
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
      setCollabSessions((prev) => withoutRoom(prev, currentRoom));
      if (connectModalSession?.roomId === currentRoom) {
        closeConnectModal();
      }
      showToast("Disconnected", currentRoom);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Disconnect failed";
      showToast(message, currentRoom, true);
    } finally {
      setCollabBusy(false);
    }
  }, [collabSessionForPlan, connectModalSession, destroyCollabRoom, rememberDisconnectedFork]);

  const dismissRejoinPrompt = useCallback(() => setRejoinPrompt(null), []);

  return {
    collabSessionsRef,
    collabRevisionsRef,
    collabSessionList,
    collabStatusByPlan,
    collabSessionForPlan,
    collabTransportForPlan,
    connectModalSession,
    activeCollabCursors,
    collabBusy,
    rejoinPrompt,
    dismissRejoinPrompt,
    getCollabSessionForPlanId,
    syncLocalSnapshotToCollab,
    broadcastCursor,
    closeRoomsForPlan,
    updateSelfProfile,
    handleStartCollabSession,
    handleResolveForkAndJoin,
    handleDisconnectSession,
  };
}
