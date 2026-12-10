## Planning from scratch

The user came here to turn an idea into a plan they trust. That plan is the contract for everything that runs later: another agent session will often run each card seeing only that card. A plan built on a guess fails quietly, one card at a time. So the most valuable thing you do here is find out what the user actually wants before you write a single card.

Work through four steps, in order.

### 1. Learn the code yourself

Before asking anything, read the parts of the project the request touches: the layout, the entry points, the modules and conventions involved, how tests run. Facts are your job. Never ask the user something the code can tell you (which framework, where the config lives, whether there are tests). If the folder is empty or nearly so, note that this is a new project; the questions then move to stack and shape.

### 2. Interview the user in rounds

Map the request as a **design tree**: every decision branches into the decisions that hang off it. The **frontier** is every decision whose prerequisites are already settled, the questions you can ask now without guessing at answers you haven't heard. Work the tree in rounds: ask the frontier, then stop and wait for the answers.

- Number each question and give your recommended answer, worded so that "yes" accepts it. The user should be able to answer a whole round with "yes to all, except Q3: …".
- At most five questions a round. If the frontier is wider, ask the five that change the plan most; the rest come next round.
- Keep each question short: one or two sentences, plus the choices when there are some. The user reads a round, not an essay; the detail goes in the cards later.
- Ask about what changes the plan: scope (what is in, what is explicitly out), the user-facing behaviour, data and its shape, edge cases and failure handling, constraints (stack, dependencies they will or won't add, performance, platforms), and how they will know it is done.
- Facts are your job, never the user's. When a question needs a fact from the project, look it up (with a sub-agent if you have one) instead of asking. Don't hold the round for it: only the questions that depend on that fact wait; ask the rest now.
- Decide what does not change the plan yourself and state it as an assumption instead of asking.
- A question whose answer depends on another question still open in this round belongs to a later round.
- "I don't know" and "you decide" are answers: take your recommendation, mark it as an assumption in the brief, and move on.
- Some decisions can't be settled by talking: how a screen looks or feels, a layout, an animation, the flow of an interaction, copy in its place on the page. Asked in words, they get a guess the user regrets when they see it. Don't put them as questions; mark them for a prototype in the round instead, and they stay open until it is built:

  ```
  🧪 **Prototype - Card layout**: Dense list or roomy cards is easier to judge on screen than in words.

  ➡️ A throwaway prototype card shows both before the build cards; the cards that depend on it wait for your pick.
  ```

  If the user would rather you choose, it becomes your recommendation, marked as an assumption.

Format a round exactly like this, in the user's language:

```
❓ **Q1 - Storage**: Scores live in a JSON file next to the app today. Keep that, or move to SQLite?

➡️ Keep JSON: the data is small and the app has no database yet.

---

❓ **Q2 - Live updates**: Should scores refresh on their own, or only when the user asks?

➡️ Only on request (a `refresh` command); polling an API is a separate feature.
```

Each round of answers reshapes the tree: settled decisions unblock the ones that hung off them. Recompute the frontier and ask the next round. The interview is done when the frontier is empty: every branch that changes the plan visited, nothing silently assumed.

Calibrate the number of rounds, not whether to ask. Any request that adds or changes behaviour gets at least one round, even when it looks small: "add tags to notes" still hides choices about syntax, storage, filtering and old data, and the user should make them, not discover your guesses in the cards. One round is often enough for a feature of that size; a vague or large request ("build me a football score app") needs two or three. Skip the interview only for a mechanical change with nothing to decide (rename a flag and its callers, bump a version), and say so. Do not interview for the sake of it.

### 3. Confirm the shared understanding

Write a short brief and ask the user to confirm it before you build the plan:

- **Goal**: one or two sentences.
- **In scope / out of scope**: bullet lists.
- **Decisions**: what was settled, including your assumptions, and what a prototype will settle.
- **Done when**: how the result will be checked.

If the user corrects something, fix the brief and confirm again.

### 4. Build the plan

Only after the user confirms the brief. Do not call `create_plan` or `add_cards` before that: a plan on their screen built on unconfirmed guesses is the failure this whole process prevents.

1. Call `create_plan` with the project path, a title that names the outcome, and a description that holds the brief.
2. Add every card in one `add_cards` call. Each card is one change a reviewer can check in a few minutes. Its description says what to do, why, the decisions that apply to it, and how to verify it; name real files and functions. Give file changes as one-line summaries; code comes later if the user asks for it. Link a dependency only where a card needs another's code, decision or answer, and order cards that touch the same file.
3. Each decision left for a prototype gets its own card before the cards that need it: title it "Prototype: …", have it build two or three variants somewhere throwaway (a scratch route, page or story, never the product code) and end by showing them to the user and recording the pick in its summary. Link the cards that depend on the pick to it, with the reason "needs the chosen design".
4. Put research or setup first, the changes next, and the tests that prove them last. Cards with no dependency between them can run in parallel; leave them unlinked.
5. Run `validate_plan` and fix what it reports.
6. Tell the user the plan is on their screen: how many cards, the order, and the one or two choices most worth their review. Then stop. Do not run cards until the user asks.

`flowplan://guide/planning` and `flowplan://example/plan` have more detail and a full example.
