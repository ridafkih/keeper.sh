import type { DryRunWork } from "../contract";
import { TEXT_PER_STEP } from "../event-text";

const ITEMS_PER_SLICE = 250;

const visitPaced = function* visitPaced<Item>(
  items: Iterable<Item>,
  visit: (item: Item) => void,
  textHashedFor: (item: Item) => number = () => 0,
): DryRunWork<void> {
  let visited = 0;
  let textSinceRest = 0;
  for (const item of items) {
    visit(item);
    visited += 1;
    textSinceRest += textHashedFor(item);
    if (visited % ITEMS_PER_SLICE === 0 || textSinceRest >= TEXT_PER_STEP) {
      textSinceRest = 0;
      yield;
    }
  }
  yield;
};

export { ITEMS_PER_SLICE, visitPaced };
