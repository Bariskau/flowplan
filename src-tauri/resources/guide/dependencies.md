# Dependencies

A dependency says "this card cannot start until that one is done", because it needs that card's result: code that must exist, a decision that must be made, an answer from research.

- Link only real needs. Two cards that merely belong to the same feature are not dependent, and false links stop cards from running in parallel.
- Two cards that change the same file need an order between them, or one agent overwrites the other's work. `validate_plan` reports these pairs.
- No cycles. If A needs B and B needs A, they are one card, or one of them is really two.
- Every card except the first ones should be reachable from a starting card. A card nothing leads to is usually missing a link.
- Pass dependencies in `add_cards` as `$0`, `$1`, … to point at cards in the same call by index, or as existing card ids.

## Kinds and reasons

Each dependency can carry a note in `dependency_notes`: `{ "card": "$0", "kind": "blocks", "reason": "needs the parser" }`. The person sees the kind as the line's style and the reason when they point at it, so write the reason as a short clause about what is needed.

- `blocks` (the default, and what a dependency without a note means): this card needs the other's result and waits until it is finished.
- `informs`: this card reads what the other learned (research, a decision), but can start without it. It does not wait.
- `same_file`: both change the same file, so they run one after the other. Use it to settle what `validate_plan` reports as `same_file_unordered`.

A card that can start right away, with nothing before it, passes `independent: true` in `add_cards`. Any other card added to a plan that already has cards needs at least one dependency.

`validate_plan` also returns `waves` (groups of cards that can run side by side) and `criticalPath` (the longest chain that must run in order). A long critical path with thin waves usually means links that are not real needs.
