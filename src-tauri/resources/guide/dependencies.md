# Dependencies

A dependency says "this card cannot start until that one is done", because it needs that card's result: code that must exist, a decision that must be made, an answer from research.

- Link only real needs. Two cards that merely belong to the same feature are not dependent, and false links stop cards from running in parallel.
- Two cards that change the same file need an order between them, or one agent overwrites the other's work. `validate_plan` reports these pairs.
- No cycles. If A needs B and B needs A, they are one card, or one of them is really two.
- Every card except the first ones should be reachable from a starting card. A card nothing leads to is usually missing a link.
- Pass dependencies in `add_cards` as `$0`, `$1`, … to point at cards in the same call by index, or as existing card ids.
