import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import type { CollabSession, Feedback, HistoryEntry, Plan, Project } from "../types";
import type { SharedPlanSnapshot } from "../lib/p2p";
import * as api from "../lib/api";
import { createWriteClock } from "../lib/undoStack";
import {
  EMPTY_PLAN_POSITIONS,
  buildPlanSignature,
  mergePositions,
  withLocalProjects,
  type PlanPositions,
  type PositionsByPlan,
} from "../lib/planSignature";

const STATE_POLL_INTERVAL_MS = 2500;
const HISTORY_POLL_INTERVAL_MS = 3000;

/**
 * Local writes the server may not hold yet. A write marks the plan with the
 * signature it will produce; until a poll reads that signature back (or the
 * write settles), polled state for the plan is not allowed to replace it.
 */
export type PendingPlanMutations = {
  /** Call before a local write changes what the server holds. */
  tick: () => void;
  /** Ticks, marks `planId` as waiting for this state and returns the mark. */
  markPendingPlanMutation: (planId: string, nextPlan: Plan, nextPositions: PlanPositions) => string | null;
  /** Clears the pending mark this write set, but not one a newer write set since. */
  clearPendingPlanMutation: (planId: string, expectedSignature: string | null) => void;
  /** Starts a poll; the returned function says if its result is stale. */
  startRead: () => () => boolean;
  pendingSignaturesRef: MutableRefObject<Record<string, string>>;
};

export function usePendingPlanMutations(): PendingPlanMutations {
  const writeClockRef = useRef(createWriteClock());
  const pendingSignaturesRef = useRef<Record<string, string>>({});

  const tick = useCallback(() => writeClockRef.current.tick(), []);
  const startRead = useCallback(() => writeClockRef.current.start(), []);

  const markPendingPlanMutation = useCallback((planId: string, nextPlan: Plan, nextPositions: PlanPositions) => {
    writeClockRef.current.tick();
    const signature = buildPlanSignature(nextPlan, nextPositions);
    if (!signature) return null;
    pendingSignaturesRef.current[planId] = signature;
    return signature;
  }, []);

  const clearPendingPlanMutation = useCallback((planId: string, expectedSignature: string | null) => {
    // The write has settled: a poll still in flight may have been served before
    // it landed, so it must not be applied (nor read as an outside change).
    writeClockRef.current.tick();
    const currentSignature = pendingSignaturesRef.current[planId];
    if (!currentSignature || currentSignature !== expectedSignature) return;
    delete pendingSignaturesRef.current[planId];
  }, []);

  return useMemo(
    () => ({ tick, startRead, markPendingPlanMutation, clearPendingPlanMutation, pendingSignaturesRef }),
    [tick, startRead, markPendingPlanMutation, clearPendingPlanMutation],
  );
}

type StatePollingInputs = {
  pending: PendingPlanMutations;
  plansRef: MutableRefObject<Plan[]>;
  positionsRef: MutableRefObject<PositionsByPlan>;
  activePlanIdRef: MutableRefObject<string | null>;
  collabSessionsRef: MutableRefObject<Record<string, CollabSession>>;
  getCollabSessionForPlanId: (planId?: string | null) => CollabSession | null;
  /** Called with what the poll is about to show for the active (non-shared) plan. */
  onPolledActivePlan: (planId: string, nextPlan: Plan | null, nextPositions: PlanPositions) => void;
  setPlans: Dispatch<SetStateAction<Plan[]>>;
  setProjects: Dispatch<SetStateAction<Project[]>>;
  setFeedbacks: Dispatch<SetStateAction<Feedback[]>>;
  setPositions: Dispatch<SetStateAction<PositionsByPlan>>;
  setConnected: Dispatch<SetStateAction<boolean>>;
  setActivePlanId: Dispatch<SetStateAction<string | null>>;
};

/**
 * Polls the app state every few seconds and merges it into local state:
 * shared (collab) plans come from their room snapshot, plans with a pending
 * local write keep the local copy. Returns `pollNow` to poll at once.
 */
export function useStatePolling(inputs: StatePollingInputs) {
  const openedOnceRef = useRef(false);
  const inputsRef = useRef(inputs);
  inputsRef.current = inputs;
  const pollNowRef = useRef<() => void>(() => {});
  // Polls can overlap (an interval poll and a pollNow); a result older than the
  // newest one applied would put older state back.
  const pollSequenceRef = useRef(0);
  const lastAppliedSequenceRef = useRef(0);

  useEffect(() => {
    let alive = true;
    const poll = async () => {
      const {
        pending,
        plansRef,
        positionsRef,
        activePlanIdRef,
        collabSessionsRef,
        getCollabSessionForPlanId,
        onPolledActivePlan,
        setPlans,
        setProjects,
        setFeedbacks,
        setPositions,
        setConnected,
        setActivePlanId,
      } = inputsRef.current;
      const sequence = ++pollSequenceRef.current;
      try {
        const isStale = pending.startRead();
        const s = await api.fetchState();
        if (!alive) return;
        // Overtaken by a newer poll that was already applied.
        if (sequence < lastAppliedSequenceRef.current) {
          setConnected(true);
          return;
        }
        // Read before a local write landed: it would put the old state back.
        if (isStale()) {
          setConnected(true);
          return;
        }
        lastAppliedSequenceRef.current = sequence;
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
        const pendingSignatures = pending.pendingSignaturesRef.current;
        const adjustedPositions = { ...nextPositions };
        const adjustedPlans = nextPlans.map((nextPlan) => {
          const pendingSignature = pendingSignatures[nextPlan.id];
          if (!pendingSignature) return nextPlan;
          const fetchedPositions = adjustedPositions[nextPlan.id] ?? EMPTY_PLAN_POSITIONS;
          const fetchedSignature = buildPlanSignature(nextPlan, fetchedPositions);
          if (fetchedSignature === pendingSignature) {
            delete pendingSignatures[nextPlan.id];
            return nextPlan;
          }
          adjustedPositions[nextPlan.id] = positionsRef.current[nextPlan.id] ?? EMPTY_PLAN_POSITIONS;
          return plansRef.current.find((candidate) => candidate.id === nextPlan.id) ?? nextPlan;
        });

        const currentActivePlanId = activePlanIdRef.current;
        if (currentActivePlanId && !getCollabSessionForPlanId(currentActivePlanId)) {
          const nextActivePlan = adjustedPlans.find((candidate) => candidate.id === currentActivePlanId) ?? null;
          const nextActivePositions = adjustedPositions[currentActivePlanId] ?? EMPTY_PLAN_POSITIONS;
          onPolledActivePlan(currentActivePlanId, nextActivePlan, nextActivePositions);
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
        // The first plan opens on launch, and another one takes the place of
        // a plan that is gone. No plan at all after that is the start screen
        // ("What should we plan?"), which the person opened on purpose.
        const currentId = activePlanIdRef.current;
        const firstLoad = !openedOnceRef.current;
        openedOnceRef.current = true;
        if (adjustedPlans.length) {
          const missing = currentId ? !adjustedPlans.some((p) => p.id === currentId) : firstLoad;
          if (missing) setActivePlanId(adjustedPlans[0].id);
        } else {
          setActivePlanId(null);
        }
      } catch {
        if (alive && sequence >= lastAppliedSequenceRef.current) setConnected(false);
      }
    };
    pollNowRef.current = () => void poll();
    poll();
    const iv = setInterval(poll, STATE_POLL_INTERVAL_MS);
    return () => {
      alive = false;
      clearInterval(iv);
    };
  }, []);

  const pollNow = useCallback(() => pollNowRef.current(), []);
  return { pollNow };
}

function sameEntries(prev: HistoryEntry[], next: HistoryEntry[]) {
  if (prev === next) return true;
  if (prev.length !== next.length) return false;
  if (prev.some((entry, index) => entry.id !== next[index].id)) return false;
  return JSON.stringify(prev) === JSON.stringify(next);
}

const EMPTY_HISTORY: HistoryEntry[] = [];

/**
 * Polls a plan's history while the history panel is open. The list is only
 * replaced when the polled entries changed, so an open panel does not
 * re-render every few seconds.
 */
export function useHistoryPolling({
  open,
  planId,
  pageLimit,
  apiBase,
}: {
  open: boolean;
  planId: string | null;
  pageLimit: number;
  apiBase: string;
}) {
  const [history, setHistory] = useState<HistoryEntry[]>(EMPTY_HISTORY);
  const [selectedHistoryEntryId, setSelectedHistoryEntryId] = useState<string | null>(null);
  const historyLoadGenerationRef = useRef(0);

  useEffect(() => {
    if (!open || !planId) {
      setHistory(EMPTY_HISTORY);
      setSelectedHistoryEntryId(null);
      return;
    }
    let alive = true;
    const load = async () => {
      const generation = historyLoadGenerationRef.current;
      try {
        const h = await api.fetchHistory(planId, {
          limit: pageLimit,
          base: apiBase,
        });
        // Dropped if the history was cleared while this read was in flight.
        if (!alive || generation !== historyLoadGenerationRef.current) return;
        const entries = h.entries || [];
        setHistory((prev) => (sameEntries(prev, entries) ? prev : entries));
        setSelectedHistoryEntryId((prev) => (prev && !entries.some((entry) => entry.id === prev) ? null : prev));
      } catch {
        if (alive) {
          setHistory(EMPTY_HISTORY);
          setSelectedHistoryEntryId(null);
        }
      }
    };
    load();
    const iv = setInterval(load, HISTORY_POLL_INTERVAL_MS);
    return () => {
      alive = false;
      clearInterval(iv);
    };
  }, [open, planId, pageLimit, apiBase]);

  /** Clears the plan's history on the server; reads in flight are dropped. Resolves false on failure. */
  const clearHistory = useCallback(async (targetPlanId: string, sessionId?: string | null) => {
    historyLoadGenerationRef.current += 1;
    try {
      await api.clearHistory(targetPlanId, apiBase, sessionId);
    } catch {
      return false;
    }
    historyLoadGenerationRef.current += 1;
    setHistory(EMPTY_HISTORY);
    setSelectedHistoryEntryId(null);
    return true;
  }, [apiBase]);

  return { history, selectedHistoryEntryId, setSelectedHistoryEntryId, clearHistory };
}
