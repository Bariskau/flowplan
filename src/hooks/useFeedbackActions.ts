import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import type { CollabProfile, Feedback, Plan } from "../types";
import * as api from "../lib/api";
import { EMPTY_PLAN_POSITIONS, feedbacksForPlan, replyForAgent, type PlanPositions, type PositionsByPlan } from "../lib/planSignature";

/**
 * Feedback on the cards of the plan on screen: adding, replying, resolving,
 * deleting, and sending it to the agent. Every change is saved, kept in the
 * local list and shared with the plan's room.
 */
export function useFeedbackActions({
  plan,
  profile,
  feedbacksRef,
  positionsRef,
  setFeedbacks,
  syncLocalSnapshotToCollab,
  askChat,
  showToast,
}: {
  plan: Plan | null;
  profile: CollabProfile;
  feedbacksRef: MutableRefObject<Feedback[]>;
  positionsRef: MutableRefObject<PositionsByPlan>;
  setFeedbacks: Dispatch<SetStateAction<Feedback[]>>;
  syncLocalSnapshotToCollab: (planId: string, nextPlan: Plan, nextPositions: PlanPositions, nextFeedbacks?: Feedback[]) => void;
  /** Types feedback into the plan's chat; `onFailed` runs if the agent cannot be reached. */
  askChat: (cardId: string, type: Feedback["type"], text: string, onFailed?: () => void) => void;
  showToast: (text: string, file: string, error?: boolean) => void;
}) {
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
    askChat(feedback.cardId, feedback.type, feedback.text, () => {
      void patchFeedback(feedback.id, { sentToAgent: false });
    });
  };

  const handleAddFeedback = async (c: string, t: string, x: string): Promise<string | null> => {
    try {
      const result = await api.addFeedback(
        c,
        t as Feedback["type"],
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

  const handleDeleteFeedback = async (id: string) => {
    try {
      await api.deleteFeedback(id);
      commitFeedbacks(feedbacksRef.current.filter((feedback) => feedback.id !== id));
    } catch {}
  };

  return {
    handleAddFeedback,
    handleSendToAgent,
    handleResendToAgent,
    handleReplyFeedback,
    patchFeedback,
    handleDeleteFeedback,
  };
}
