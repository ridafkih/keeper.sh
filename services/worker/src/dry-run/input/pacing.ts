import type { DryRunWork } from "../contract";
import { TEXT_PER_STEP } from "../event-text";

const rowsPerStep = 250;

const visitPaced = function* visitPaced<Item>(
  items: Iterable<Item>,
  visit: (item: Item, index: number) => void,
  textHashedFor: (item: Item) => number = () => 0,
): DryRunWork<void> {
  let index = 0;
  let textSinceRest = 0;
  for (const item of items) {
    visit(item, index);
    index += 1;
    textSinceRest += textHashedFor(item);
    if (index % rowsPerStep === 0 || textSinceRest >= TEXT_PER_STEP) {
      textSinceRest = 0;
      yield;
    }
  }
};

export { rowsPerStep, visitPaced };
