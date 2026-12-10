import { useCallback, useEffect, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import type { Card, CollabSession, Plan } from "../types";
import * as api from "../lib/api";
import { takeBackAction } from "../lib/undoStack";
import {
  EMPTY_PLAN_POSITIONS,
  arePositionsEqual,
  buildPlanContentSignature,
  buildPlanSignature,
  cardToAddPayload,
  cloneValue,
  type PlanPositions,
  type PositionsByPlan,
} from "../lib/planSignature";
import type { PendingPlanMutations } from "./useStatePolling";

const UI_UNDO_STACK_LIMIT = 10;

/**
 * What a local snapshot does to the undo stacks: "preserve" marks it as a state
 * undo produced or knows about (a poll reading it back is not an outside
 * change), "invalidate" drops both stacks, "ignore" leaves them alone.
 */
export type UndoStackBehavior = "preserve" | "invalidate" | "ignore";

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

export type UiUndoAction =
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

/** Undo never restores an old layout: it adds or removes the one card's place in the current one. */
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

type UndoRedoInputs = {
  activePlanId: string | null;
  /** The plan on screen and its layout. */
  plan: Plan | null;
  planPositions: PlanPositions;
  /** A history snapshot is on screen: undo and redo are off. */
  readOnly: boolean;
  pending: PendingPlanMutations;
  plansRef: MutableRefObject<Plan[]>;
  positionsRef: MutableRefObject<PositionsByPlan>;
  collabSessionsRef: MutableRefObject<Record<string, CollabSession>>;
  collabRevisionsRef: MutableRefObject<Record<string, number>>;
  setPlans: Dispatch<SetStateAction<Plan[]>>;
  setPositions: Dispatch<SetStateAction<PositionsByPlan>>;
  setSelectedCardId: Dispatch<SetStateAction<string | null>>;
  syncLocalSnapshotToCollab: (planId: string, nextPlan: Plan, nextPositions: PlanPositions) => void;
  apiBaseForPlan: (planId: string | null | undefined) => string;
  sessionIdForPlan: (planId: string | null | undefined) => string | undefined;
  currentActorId: string;
  currentActorAvatarSeed: string;
  showToast: (text: string, file: string, error?: boolean) => void;
};

/**
 * The undo and redo stacks of the plan on screen: recording actions, applying
 * local plan snapshots, undo/redo with their writes, and dropping the stacks
 * when the plan changes under them (another plan, an outside edit, a peer).
 */
export function useUndoRedo(inputs: UndoRedoInputs) {
  const { activePlanId, plan, planPositions, readOnly, pending } = inputs;
  const inputsRef = useRef(inputs);
  inputsRef.current = inputs;

  const [undoStack, setUndoStack] = useState<UiUndoAction[]>([]);
  const [redoStack, setRedoStack] = useState<UiUndoAction[]>([]);
  const [undoRedoBusy, setUndoRedoBusy] = useState(false);
  const undoStackRef = useRef<UiUndoAction[]>([]);
  const redoStackRef = useRef<UiUndoAction[]>([]);
  const lastUndoPreservingSignatureRef = useRef<string | null>(null);

  useEffect(() => {
    undoStackRef.current = undoStack;
  }, [undoStack]);

  useEffect(() => {
    redoStackRef.current = redoStack;
  }, [redoStack]);

  // Another plan: its stacks start empty.
  useEffect(() => {
    setUndoStack([]);
    setRedoStack([]);
    lastUndoPreservingSignatureRef.current = null;
  }, [activePlanId]);

  // Once the screen shows the state undo preserved, the mark has done its job.
  useEffect(() => {
    const signature = buildPlanSignature(plan, planPositions);
    if (signature && signature === lastUndoPreservingSignatureRef.current) {
      lastUndoPreservingSignatureRef.current = null;
    }
  }, [plan, planPositions]);

  const invalidateUndoRedoStacks = useCallback(() => {
    lastUndoPreservingSignatureRef.current = null;
    if (undoStackRef.current.length === 0 && redoStackRef.current.length === 0) return;
    setUndoStack([]);
    setRedoStack([]);
  }, []);

  /**
   * `nextPlan` is about to replace the local copy of `nextPlanId` (a poll or a
   * peer): drops the stacks if it is a change this window did not make.
   * Positions alone never count: undo merges into the current layout, so a
   * moved card (here or elsewhere) cannot conflict with it.
   */
  const invalidateUndoRedoIfExternalPlanChange = useCallback((
    nextPlanId: string | null | undefined,
    nextPlan: Plan | null,
    nextPositions: PlanPositions,
  ) => {
    if (!nextPlanId) return;
    const { plansRef, positionsRef, pending } = inputsRef.current;
    const currentPlan = plansRef.current.find((candidate) => candidate.id === nextPlanId) ?? null;
    const currentPositions = positionsRef.current[nextPlanId] ?? EMPTY_PLAN_POSITIONS;
    const currentSignature = buildPlanSignature(currentPlan, currentPositions);
    const nextSignature = buildPlanSignature(nextPlan, nextPositions);
    if (!currentSignature || !nextSignature || currentSignature === nextSignature) return;
    const pendingSignatures = pending.pendingSignaturesRef.current;
    const pendingSignature = pendingSignatures[nextPlanId];
    if (pendingSignature) {
      if (nextSignature === pendingSignature) {
        delete pendingSignatures[nextPlanId];
      }
      return;
    }
    if (nextSignature === lastUndoPreservingSignatureRef.current) return;
    if (buildPlanContentSignature(currentPlan) === buildPlanContentSignature(nextPlan)) return;
    invalidateUndoRedoStacks();
  }, [invalidateUndoRedoStacks]);

  /** Ties an action to the collab revision it was made at, if the plan is shared. */
  const buildUndoGuardContext = useCallback((planId: string) => {
    const { collabSessionsRef, collabRevisionsRef } = inputsRef.current;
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
    const { collabSessionsRef, collabRevisionsRef } = inputsRef.current;
    const session = collabSessionsRef.current[action.collabRoomId];
    if (!session) return true;
    if (session.planId && session.planId !== action.planId) return false;
    const currentRevision = collabRevisionsRef.current[action.collabRoomId] ?? 0;
    const actionRevision = action.collabRevision ?? 0;
    return currentRevision === actionRevision;
  }, []);

  /** Shows `nextPlan` for `planId` at once (and shares it with the plan's room). */
  const applyLocalPlanSnapshot = useCallback(
    (
      planId: string,
      nextPlan: Plan,
      nextPositions: PlanPositions,
      nextSelectedCardId: string | null,
      stackBehavior: UndoStackBehavior = "ignore",
    ) => {
      const { pending, setPlans, setPositions, setSelectedCardId, syncLocalSnapshotToCollab } = inputsRef.current;
      pending.tick();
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
    [invalidateUndoRedoStacks],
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

  const persistUndoableAction = useCallback(async (action: UiUndoAction, direction: "undo" | "redo") => {
    const { apiBaseForPlan, sessionIdForPlan, positionsRef, currentActorId, currentActorAvatarSeed } = inputsRef.current;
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
  }, []);

  const applyUndoableSnapshot = useCallback(
    (action: UiUndoAction, direction: "undo" | "redo") => {
      const { positionsRef } = inputsRef.current;
      const nextPlan = cloneValue(direction === "undo" ? action.beforePlan : action.afterPlan);
      const currentPositions = cloneValue(positionsRef.current[action.planId] ?? EMPTY_PLAN_POSITIONS);
      const nextPositions = mergeUndoPositions(action, direction, currentPositions);
      const nextSelectedCardId = direction === "undo" ? action.beforeSelectedCardId : action.afterSelectedCardId;
      const signature = pending.markPendingPlanMutation(action.planId, nextPlan, nextPositions);
      applyLocalPlanSnapshot(action.planId, nextPlan, nextPositions, nextSelectedCardId, "preserve");
      return signature;
    },
    [applyLocalPlanSnapshot, pending],
  );

  const handleUndo = useCallback(async () => {
    if (readOnly || undoRedoBusy) return;
    const { showToast } = inputsRef.current;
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
      pending.clearPendingPlanMutation(action.planId, pendingSignature);
    } catch {
      pending.clearPendingPlanMutation(action.planId, pendingSignature);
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
  }, [applyUndoableSnapshot, invalidateUndoRedoStacks, isUndoActionSafe, pending, persistUndoableAction, readOnly, undoRedoBusy]);

  const handleRedo = useCallback(async () => {
    if (readOnly || undoRedoBusy) return;
    const { showToast } = inputsRef.current;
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
      pending.clearPendingPlanMutation(action.planId, pendingSignature);
    } catch {
      pending.clearPendingPlanMutation(action.planId, pendingSignature);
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
  }, [applyUndoableSnapshot, invalidateUndoRedoStacks, isUndoActionSafe, pending, persistUndoableAction, readOnly, undoRedoBusy]);

  const topUndo = undoStack[undoStack.length - 1];
  const topRedo = redoStack[redoStack.length - 1];
  const idle = !readOnly && !undoRedoBusy;
  const remoteReason = "Remote changes invalidated your undo stack";

  return {
    canUndo: idle && isUndoActionSafe(topUndo),
    canRedo: idle && isUndoActionSafe(topRedo),
    undoDisabledReason: idle && undoStack.length > 0 && !isUndoActionSafe(topUndo) ? remoteReason : undefined,
    redoDisabledReason: idle && redoStack.length > 0 && !isUndoActionSafe(topRedo) ? remoteReason : undefined,
    handleUndo,
    handleRedo,
    invalidateUndoRedoIfExternalPlanChange,
    applyLocalPlanSnapshot,
    pushUndoAction,
    takeBackFailedAction,
    buildUndoGuardContext,
  };
}
