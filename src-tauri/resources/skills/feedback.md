---
name: flowplan-feedback
description: "Use when the user asks you to go through FlowPlan feedback, or when a message reads 'A question about [card: …]', 'An instruction for [card: …]' or 'An issue with [card: …]'. Covers answering questions, applying directives and issues to the card, and acknowledging them so the graph shows they were handled."
---

# Handling FlowPlan feedback

Feedback is the user talking to the plan. Every item needs a visible answer, or it stays open on the graph.

- **Questions**: read the card with `get_card`, look at the code if the answer depends on it, and answer briefly. Left on the card, answer with `answer_feedback`; sent into the chat, answer in the chat.
- **Instructions (directives)**: they override the card where they conflict. Change the card with `update_card` or `set_file_change`, say what you changed, then `acknowledge_feedback`.
- **Issues**: check whether the user is right. Fix the card, or explain why it is right, then `acknowledge_feedback`.

`get_all_feedback` lists open items; pass plan_id to limit it to one plan. Finish with a short list of what you changed.
