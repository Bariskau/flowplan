# Planning with FlowPlan

A FlowPlan plan is read by a person before anything runs, and later run card by card, often by a different agent session that sees only one card and the summaries of the cards before it. Write every card so it can be understood, and done, on its own.

## Before you plan

Read the code the request touches; facts are yours to find. If the request leaves open choices that would change the plan (scope, behaviour, data, edge cases, constraints, how done is checked), ask the user before writing cards: rounds of at most five short numbered questions (`❓ **Q1 - Title**: question`, then `➡️ recommended answer`, a `---` between questions), each recommendation worded so "yes" accepts it; look facts up yourself instead of asking. A decision about how something looks or feels is not asked: mark it for a prototype, and give it a "Prototype: …" card that builds throwaway variants for the user to pick from, before the cards that need the pick. Then confirm a short brief (goal, in and out of scope, decisions, done when). Every request that adds or changes behaviour gets at least one round, however small it looks; skip the interview only for a mechanical change with nothing to decide. Create the plan only after the brief is confirmed.

## Sizing cards

A good card is one change a reviewer could check in a few minutes: one feature slice, one refactor, one test suite. Split a card when its description needs "and then"; merge cards when one cannot be checked without the other. Most tasks need 3 to 10 cards. A plan of 30 tiny cards is as hard to read as one huge card.

## Writing a card

- **title**: what is true when the card is done, in a few words. "Retry failed uploads", not "Uploader".
- **description**: what to do and why, the decisions already made, and how to verify it. Name functions and files. Two to six sentences.
- **card_type**: research, planning, create, edit or test (see flowplan://guide/card-types).
- **files**: files the card will read for context.
- **file_changes**: files it will change, each with a summary (see flowplan://guide/file-changes).
- **dependencies**: cards that must be done first (see flowplan://guide/dependencies).

## Order

Put research and planning cards first, then the changes, then the tests that prove them. Cards that do not depend on each other can run in parallel; say so by not linking them.

## After you build it

Run `validate_plan`. Then stop and tell the user the plan is ready. Do not start running cards in the same turn: the point of the graph is that the person reviews it first.
