---
name: flowplan-plan-task
description: "Use when the user asks to plan a coding task in FlowPlan, to turn an idea into a plan, to break work into cards, or to add cards to a FlowPlan plan. Covers interviewing the user before planning, sizing and writing cards, linking dependencies, describing file changes at the intent level, and checking the graph with validate_plan before handing it to the user."
---

# Planning a task in FlowPlan

A FlowPlan plan is reviewed by the user before anything runs, then run card by card, often by an agent that sees only one card. Write each card so it stands on its own.

1. **Look at the code first.** Cards that name real files and functions can be run; cards that guess cannot. Never ask the user what the code can tell you.
2. **Interview the user when the request is open.** Ask in rounds of at most five short numbered questions (`❓ **Q1 - Title**: question`, then `➡️ recommended answer`, a `---` between questions), each recommendation worded so "yes" accepts it (a look-and-feel decision is not asked but left to a throwaway "Prototype: …" card the user picks from), about what changes the plan: scope in and out, behaviour, data, edge cases, constraints, and how done is checked. Then write a short brief (goal, scope, decisions, done when) and get it confirmed. Every request that adds or changes behaviour gets at least one round; skip only a mechanical change with nothing to decide. Create nothing before the brief is confirmed.
3. **Create the plan** with `create_plan`, `project_path` set to your working directory.
4. **Add every card in one `add_cards` call.** For each card: a title that says what is true when it is done; a description of what to do, why and how to verify it; a `card_type` (research, planning, create, edit, test); the files it reads; and its file changes, each with a one-line `summary` only. Point at earlier cards in the same call with `$0`, `$1`, ….
5. **Link only real needs.** A card depends on another when it needs that card's code, decision or answer. Two cards that change the same file need an order between them.
6. **Check it** with `validate_plan` and fix what it reports.
7. **Stop.** Tell the user the plan is ready and what it covers. Do not run cards in the same turn.

The resources flowplan://guide/planning and flowplan://example/plan have more detail and a full example.
