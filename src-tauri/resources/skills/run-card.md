---
name: flowplan-run-card
description: "Use when asked to run, implement or finish a FlowPlan card, or when a message holds a card reference such as [card: <title> · <card_id>]. Covers reading the card, marking it running, verifying the work and reporting the result to the FlowPlan graph with start_card and complete_card. Use it even for a small card: the graph only shows progress when these calls are made."
---

# Running a FlowPlan card

The user watches the card on FlowPlan's graph while you work. The `flowplan` MCP tools are how the graph learns what you did.

1. **Read the card** with `get_card` (plan_id and card_id from the reference or the request). Its description, files and file changes are the brief. Read the summaries of the cards it depends on in `get_plan`; they say what was done before you.
2. **Mark it running** with `start_card`. Pass plan_id and card_id unless FlowPlan gave this session a token.
3. **Do the work** in the project folder, and only what the card describes. If you notice other work, put it in the summary; another card may already cover it.
4. **Verify** with the tests, type check or build that fit the change. Do not report done because the code looks right.
5. **Report** with `complete_card`: `done`, `failed` (what blocked you and what you tried) or `skipped` (why it was not needed), and a summary under about 120 words: what changed, how you verified it, what the next card needs to know.
6. **Stop** and tell the user in a sentence or two. Do not start another card on your own.

Ask before you start when the card is ambiguous, conflicts with the code, or depends on cards that are not done. Ask before anything destructive, even when the card seems to call for it.
