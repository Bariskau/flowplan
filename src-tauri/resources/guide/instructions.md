FlowPlan shows a coding plan as a graph of cards on the user's screen. Each card is one piece of work, connected to the cards it depends on. The user reads the graph, leaves feedback on cards, and runs them with an agent. These tools let you build that graph and keep it true.

Typical flow when asked to plan a task:
1. `create_plan` with `project_path` set to your working directory, so the plan lands in the right project.
2. `add_cards` with all cards at once. Start file changes at the intent level (a one-line summary per file); add code later.
3. `validate_plan` and fix what it reports: cycles, unreachable cards, cards that touch the same file without an order between them.
4. Tell the user the plan is ready and stop. They review it on the graph.
5. When they come back, `get_all_feedback`: answer questions with `answer_feedback`, act on directives and issues, then `acknowledge_feedback`. Use `set_file_change` when they ask for the code of a change.

When running a card: `start_card`, do the work, verify it, then `complete_card` with a status and a handoff summary. Run only the cards you were asked to run. `get_execution_guide` has the full loop.

Rules that keep the graph trustworthy:
- Read a card with `get_card` before acting on it; titles are too short to work from.
- Change cards only when the user asks or their feedback calls for it, and say what you changed.
- `update_card` merges file changes by path; use `remove_file_changes` to drop one.

Guides, with examples, are MCP resources: flowplan://guide/planning, card-types, dependencies, file-changes, feedback, and flowplan://example/plan. Read the one you need before your first plan.
