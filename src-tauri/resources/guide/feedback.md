# Feedback

The user leaves feedback on cards from the graph, of three kinds:

- **question**: they want an answer. Reply with `answer_feedback`; keep it short and specific, and look at the code when the answer depends on it.
- **directive**: an instruction that overrides the card where they conflict. Apply it (usually with `update_card` or `set_file_change`), then `acknowledge_feedback`.
- **issue**: something they think is wrong. Check it, fix the card or explain why it is right, then `acknowledge_feedback`.

`get_all_feedback` lists what is open, optionally for one plan. Handle every item you are shown; an unanswered question blocks the user.

The user can also send a note straight into an agent chat instead of leaving it on the card. It arrives as `A question about [card: <title> · <card_id>]: <text>` (or "An instruction for", "An issue with"). Treat it the same way, answering in the chat.

## Threads

Feedback is a conversation. The person's text opens it, your first `answer_feedback` call answers it, and the person can reply. A reply opens the item again: `get_all_feedback` returns it with the whole thread (`answer`, then `replies`, oldest first), and the person's latest reply is what you answer, again with `answer_feedback`. Read the thread before answering, so you don't repeat yourself.
