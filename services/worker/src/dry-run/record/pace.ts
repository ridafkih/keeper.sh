import type { DryRunWork } from "../contract";

const ITEMS_PER_SLICE = 250;

const visitPaced = function* visitPaced<Item>(
  items: Iterable<Item>,
  visit: (item: Item) => void,
): DryRunWork<void> {
  let visited = 0;
  for (const item of items) {
    visit(item);
    visited += 1;
    if (visited % ITEMS_PER_SLICE === 0) {
      yield;
    }
  }
  yield;
};

export { ITEMS_PER_SLICE, visitPaced };
