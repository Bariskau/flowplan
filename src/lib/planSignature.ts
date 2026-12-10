import type { Card, Feedback, Plan } from "../types";
import type { SharedPlanSnapshot } from "./p2p";
import { latestUserText } from "./feedback";

export type PlanPositions = Record<string, { x: number; y: number }>;
export type PositionsByPlan = Record<string, PlanPositions>;

export const EMPTY_PLAN_POSITIONS: PlanPositions = {};

export function cloneValue<T>(value: T): T {
  return structuredClone(value);
}

export function arePositionsEqual(prev: PlanPositions, next: PlanPositions) {
  const prevIds = Object.keys(prev);
  const nextIds = Object.keys(next);
  if (prevIds.length !== nextIds.length) return false;
  return prevIds.every((id) => {
    const prevPos = prev[id];
    const nextPos = next[id];
    return !!nextPos && prevPos.x === nextPos.x && prevPos.y === nextPos.y;
  });
}

/** Keeps the previous object for every plan whose positions did not change. */
export function mergePositions(prev: PositionsByPlan, next: PositionsByPlan) {
  const nextPlanIds = Object.keys(next);
  let changed = nextPlanIds.length !== Object.keys(prev).length;
  const merged: PositionsByPlan = {};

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

function runStamp(card: Card | undefined) {
  return Math.max(card?.run?.startedAt ?? 0, card?.run?.finishedAt ?? 0);
}

/** Collab snapshots carry no project folders (they are machine-local), so a
 *  shared plan keeps this machine's project assignment; so is a run this
 *  machine started. */
export function withLocalProjects(shared: Plan, local: Plan | undefined): Plan {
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

/** The comparable form of a plan: its steps with dependencies, dependency notes and file changes. */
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

/** A plan and its layout as one comparable string. */
export function buildPlanSignature(plan: Plan | null, positions: PlanPositions) {
  if (!plan) return null;
  return JSON.stringify({
    plan: normalizePlan(plan),
    positions: normalizePositions(positions),
  });
}

/** A plan without its layout, for checks that card moves must not trip. */
export function buildPlanContentSignature(plan: Plan | null) {
  if (!plan) return null;
  return JSON.stringify(normalizePlan(plan));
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

export function feedbacksForPlan(plan: Plan | null, feedbacks: Feedback[]) {
  if (!plan) return [];
  const planCardIds = new Set(plan.steps.map((card) => card.id));
  return feedbacks
    .filter((feedback) => planCardIds.has(feedback.cardId))
    .sort((left, right) => left.timestamp - right.timestamp || left.id.localeCompare(right.id));
}

export function mergeFeedbacksForPlan(prev: Feedback[], nextPlan: Plan, nextFeedbacks: Feedback[], previousPlan?: Plan | null) {
  const planCardIds = new Set([
    ...nextPlan.steps.map((card) => card.id),
    ...(previousPlan?.steps.map((card) => card.id) ?? []),
  ]);
  return [...prev.filter((feedback) => !planCardIds.has(feedback.cardId)), ...nextFeedbacks];
}

export function buildSharedSnapshotSignature(snapshot: SharedPlanSnapshot | null) {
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
export function replyForAgent(feedback: Feedback): string {
  const latest = latestUserText(feedback);
  if (latest === feedback.text) return feedback.text;
  const start = feedback.text.length > 120 ? `${feedback.text.slice(0, 117)}…` : feedback.text;
  return `following up on "${start}": ${latest}`;
}

export function cardToAddPayload(card: Card) {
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
