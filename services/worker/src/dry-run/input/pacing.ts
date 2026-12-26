import type { DryRunWork } from "../contract";

const rowsPerStep = 250;

const visitPaced = function* visitPaced<Item>(
  items: Iterable<Item>,
  visit: (item: Item, index: number) => void,
): DryRunWork<void> {
  let index = 0;
  for (const item of items) {
    visit(item, index);
    index += 1;
    if (index % rowsPerStep === 0) {
      yield;
    }
  }
};

export { rowsPerStep, visitPaced };
