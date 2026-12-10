import type { Feedback, FeedbackReply } from "../types";

/** The person spoke last, so the agent owes an answer. */
export function awaitsAgent(feedback: Feedback): boolean {
  const last = feedback.replies?.[feedback.replies.length - 1];
  return last ? last.author === "user" : !feedback.answer;
}

/** The agent's answer and everything after it, oldest first. */
export function feedbackThread(feedback: Feedback): FeedbackReply[] {
  const thread: FeedbackReply[] = [];
  if (feedback.answer) thread.push({ author: "agent", text: feedback.answer, timestamp: feedback.timestamp });
  return thread.concat(feedback.replies ?? []);
}

/** What the agent should read now: the latest reply, or the item itself. */
export function latestUserText(feedback: Feedback): string {
  const replies = feedback.replies ?? [];
  for (let i = replies.length - 1; i >= 0; i--) {
    if (replies[i].author === "user") return replies[i].text;
  }
  return feedback.text;
}
