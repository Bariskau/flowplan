import { useCallback, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import type { Card, Feedback, FileChange, Plan } from "../types";
import * as api from "../lib/api";
import {
  EMPTY_PLAN_POSITIONS,
  arePositionsEqual,
  cloneValue,
  type PlanPositions,
  type PositionsByPlan,
} from "../lib/planSignature";
import type { PendingPlanMutations } from "./useStatePolling";
import type { UiUndoAction, useUndoRedo } from "./useUndoRedo";

type UndoApi = Pick<
  ReturnType<typeof useUndoRedo>,
  "applyLocalPlanSnapshot" | "pushUndoAction" | "takeBackFailedAction" | "buildUndoGuardContext"
>;

type PlanEditsInputs = {
  pending: PendingPlanMutations;
  undo: UndoApi;
  activePlanIdRef: MutableRefObject<string | null>;
  selectedCardIdRef: MutableRefObject<string | null>;
  plansRef: MutableRefObject<Plan[]>;
  positionsRef: MutableRefObject<PositionsByPlan>;
  feedbacksRef: MutableRefObject<Feedback[]>;
  setPositions: Dispatch<SetStateAction<PositionsByPlan>>;
  setFeedbacks: Dispatch<SetStateAction<Feedback[]>>;
  setSelectedCardId: Dispatch<SetStateAction<string | null>>;
  syncLocalSnapshotToCollab: (planId: string, nextPlan: Plan, nextPositions: PlanPositions) => void;
  apiBaseForPlan: (planId: string | null | undefined) => string;
  sessionIdForPlan: (planId: string | null | undefined) => string | undefined;
  currentActorId: string;
  currentActorAvatarSeed: string;
  showToast: (text: string, file: string, error?: boolean) => void;
};

/**
 * Edits made to a plan in this window. Each shows at once, marks the plan as
 * waiting for its write (so a poll does not undo it), records an undo action
 * where it has one, and is taken back if the write fails.
 */
export function usePlanEdits(inputs: PlanEditsInputs) {
  const { pending, undo, apiBaseForPlan, sessionIdForPlan, currentActorId, currentActorAvatarSeed, showToast } = inputs;
  const { applyLocalPlanSnapshot, pushUndoAction, takeBackFailedAction, buildUndoGuardContext } = undo;
  const { markPendingPlanMutation, clearPendingPlanMutation } = pending;
  const inputsRef = useRef(inputs);
  inputsRef.current = inputs;

  const onPositionsChange = useCallback(
    (positions: Record<string, { x: number; y: number }>) => {
      const { activePlanIdRef, plansRef, setPositions, syncLocalSnapshotToCollab } = inputsRef.current;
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
    [apiBaseForPlan, clearPendingPlanMutation, markPendingPlanMutation, sessionIdForPlan],
  );

  const handleDeleteCard = useCallback(async (cardId: string) => {
    const { activePlanIdRef, plansRef, positionsRef, feedbacksRef, selectedCardIdRef, setFeedbacks } = inputsRef.current;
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

  /** Adds or removes the link `sourceId` → `targetId` as one undoable step. */
  const changeDependency = useCallback(async (sourceId: string, targetId: string, kind: "dependency_add" | "dependency_remove") => {
    const { activePlanIdRef, plansRef, positionsRef, selectedCardIdRef } = inputsRef.current;
    const currentAId = activePlanIdRef.current;
    if (!currentAId) return;
    const currentPlan = plansRef.current.find((candidate) => candidate.id === currentAId);
    if (!currentPlan) return;
    const targetCard = currentPlan.steps.find((card) => card.id === targetId);
    const adding = kind === "dependency_add";
    if (!targetCard || targetCard.dependencies.includes(sourceId) === adding) return;

    const beforePlan = cloneValue(currentPlan);
    const beforePositions = cloneValue(positionsRef.current[currentAId] ?? EMPTY_PLAN_POSITIONS);
    const afterDependencies = adding
      ? [...new Set([...targetCard.dependencies, sourceId])]
      : targetCard.dependencies.filter((dependency) => dependency !== sourceId);
    const afterPlan: Plan = {
      ...cloneValue(beforePlan),
      steps: beforePlan.steps.map((card) => {
        if (card.id !== targetId) return cloneValue(card);
        if (adding) return { ...card, dependencies: cloneValue(afterDependencies) };
        return {
          ...card,
          dependencies: cloneValue(afterDependencies),
          dependencyNotes: Object.fromEntries(Object.entries(card.dependencyNotes ?? {}).filter(([id]) => id !== sourceId)),
        };
      }),
    };
    const action: UiUndoAction = {
      kind,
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
      showToast(adding ? "Dependency add failed" : "Dependency remove failed", targetCard.title, true);
    }
  }, [apiBaseForPlan, applyLocalPlanSnapshot, buildUndoGuardContext, clearPendingPlanMutation, currentActorAvatarSeed, currentActorId, markPendingPlanMutation, pushUndoAction, sessionIdForPlan, showToast, takeBackFailedAction]);

  const handleConnectCards = useCallback(
    (sourceId: string, targetId: string) => changeDependency(sourceId, targetId, "dependency_add"),
    [changeDependency],
  );
  const handleDisconnectCards = useCallback(
    (sourceId: string, targetId: string) => changeDependency(sourceId, targetId, "dependency_remove"),
    [changeDependency],
  );

  /** The card drawer saved fields of a card. Not undoable: it drops the stacks. */
  const handleEditCardFields = useCallback(async (pid: string, cid: string, fieldUpdates: Record<string, any>) => {
    const { plansRef, positionsRef } = inputsRef.current;
    const currentPlan = plansRef.current.find((candidate) => candidate.id === pid);
    if (!currentPlan) return;
    const currentCard = currentPlan.steps.find((candidate) => candidate.id === cid);
    if (!currentCard) return;

    const updates = fieldUpdates;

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
  }, [apiBaseForPlan, applyLocalPlanSnapshot, clearPendingPlanMutation, currentActorAvatarSeed, currentActorId, markPendingPlanMutation, sessionIdForPlan]);

  /** The code viewer saved a file of a card (looked up in `cards`, the cards on screen). Not undoable: it drops the stacks. Throws if the save failed. */
  const saveFileChange = useCallback(
    async (planId: string, cardId: string, cards: Card[], filePath: string, change: FileChange, newContent: string) => {
      const { plansRef, positionsRef } = inputsRef.current;
      const currentPlan = plansRef.current.find((candidate) => candidate.id === planId);
      if (!currentPlan) throw new Error("Plan not found");
      const card = cards.find((candidate) => candidate.id === cardId);
      if (!card) throw new Error("Card not found");
      const updatedFileChanges = {
        ...card.fileChanges,
        [filePath]: { ...change, content: newContent },
      };
      const beforePlan = cloneValue(currentPlan);
      const currentPositions = cloneValue(positionsRef.current[planId] ?? EMPTY_PLAN_POSITIONS);
      const optimisticPlan: Plan = {
        ...cloneValue(beforePlan),
        steps: beforePlan.steps.map((step) =>
          step.id === card.id ? { ...cloneValue(step), fileChanges: updatedFileChanges } : cloneValue(step),
        ),
      };
      const pendingSignature = markPendingPlanMutation(planId, optimisticPlan, currentPositions);
      applyLocalPlanSnapshot(planId, optimisticPlan, currentPositions, card.id, "invalidate");
      try {
        await api.updateCard(
          planId,
          card.id,
          { fileChanges: updatedFileChanges },
          "rest",
          apiBaseForPlan(planId),
          sessionIdForPlan(planId),
          currentActorId,
          currentActorAvatarSeed,
        );
        clearPendingPlanMutation(planId, pendingSignature);
        showToast("Saved", filePath);
      } catch (error) {
        clearPendingPlanMutation(planId, pendingSignature);
        applyLocalPlanSnapshot(planId, beforePlan, currentPositions, card.id, "ignore");
        showToast("Save failed", filePath, true);
        throw error;
      }
    },
    [apiBaseForPlan, applyLocalPlanSnapshot, clearPendingPlanMutation, currentActorAvatarSeed, currentActorId, markPendingPlanMutation, sessionIdForPlan, showToast],
  );

  /** The new-card modal created `card` (already saved): show it and record it for undo. */
  const recordCardAdded = useCallback((planId: string, card: Card) => {
    const { plansRef, positionsRef, selectedCardIdRef, setSelectedCardId } = inputsRef.current;
    const currentPlan = plansRef.current.find((candidate) => candidate.id === planId);
    if (!currentPlan) {
      setSelectedCardId(card.id);
      return;
    }
    const beforePlan = cloneValue(currentPlan);
    const beforePositions = cloneValue(positionsRef.current[planId] ?? EMPTY_PLAN_POSITIONS);
    const afterPlan: Plan = {
      ...cloneValue(beforePlan),
      steps: [...beforePlan.steps.map((step) => cloneValue(step)), cloneValue(card)],
    };
    const action: UiUndoAction = {
      kind: "card_add",
      planId,
      card: cloneValue(card),
      beforePlan,
      afterPlan,
      beforePositions,
      afterPositions: beforePositions,
      beforeSelectedCardId: selectedCardIdRef.current,
      afterSelectedCardId: card.id,
      ...buildUndoGuardContext(planId),
    };
    applyLocalPlanSnapshot(planId, cloneValue(afterPlan), cloneValue(beforePositions), card.id, "preserve");
    pushUndoAction(action);
  }, [applyLocalPlanSnapshot, buildUndoGuardContext, pushUndoAction]);

  return {
    onPositionsChange,
    handleDeleteCard,
    handleConnectCards,
    handleDisconnectCards,
    handleEditCardFields,
    saveFileChange,
    recordCardAdded,
  };
}
