---
name: flowplan-plan-task
description: "Use when the user asks to plan a coding task in FlowPlan, to break work into cards, or to add cards to a FlowPlan plan. Covers sizing and writing cards, linking dependencies, describing file changes at the intent level, and checking the graph with validate_plan before handing it to the user."
---

# Planning a task in FlowPlan

A FlowPlan plan is reviewed by the user before anything runs, then run card by card, often by an agent that sees only one card. Write each card so it stands on its own.

1. **Look at the code first.** Cards that name real files and functions can be run; cards that guess cannot.
2. **Create the plan** with `create_plan`, `project_path` set to your working directory.
3. **Add every card in one `add_cards` call.** For each card: a title that says what is true when it is done; a description of what to do, why and how to verify it; a `card_type` (research, planning, create, edit, test); the files it reads; and its file changes, each with a one-line `summary` only. Point at earlier cards in the same call with `$0`, `$1`, ….
4. **Link only real needs.** A card depends on another when it needs that card's code, decision or answer. Two cards that change the same file need an order between them.
5. **Check it** with `validate_plan` and fix what it reports.
6. **Stop.** Tell the user the plan is ready and what it covers. Do not run cards in the same turn.

The resources flowplan://guide/planning and flowplan://example/plan have more detail and a full example.
