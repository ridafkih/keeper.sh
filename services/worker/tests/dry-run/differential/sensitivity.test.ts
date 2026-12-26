import { describe, expect, it } from "vitest";
import type { LogFields } from "../../../src/dry-run/contract";
import type { PlannedCatalog, World } from "../support/destination-world";
import {
  compareCapture,
  composeRecord,
  createWorld,
  labelCounts,
  nonZeroCounts,
} from "../support/destination-world";

const summaryOfAltered = async (
  world: World,
  alter: (catalog: PlannedCatalog) => PlannedCatalog,
): Promise<LogFields> => {
  const capture = await world.runLive();
  const { catalog, mapped, summary } = compareCapture(capture);
  expect(labelCounts(summary)).toEqual({ same: summary["dry_run.rows_considered"] });
  expect(nonZeroCounts(summary, "dry_run.checks.")).toEqual({});
  return composeRecord(capture, mapped, { kind: "planned", catalog: alter(catalog) }).summary;
};

describe("a wrong kit plan is exposed by a label and by a check", () => {
  it("shows a deletion that was left out", async () => {
    const world = createWorld();
    world.removeEvent(world.addMirrored("a").event);
    const summary = await summaryOfAltered(world, (catalog) => ({ ...catalog, deletions: [] }));

    expect(labelCounts(summary)).toEqual({ live_only: 1 });
    expect(nonZeroCounts(summary, "dry_run.checks.")).toEqual({ "kit.missed_delete": 1 });
  });

  it("shows a create that was dropped", async () => {
    const world = createWorld();
    world.addEvent("a");
    const summary = await summaryOfAltered(world, (catalog) => ({ ...catalog, creations: [] }));

    expect(labelCounts(summary)).toEqual({ live_only: 1 });
    expect(nonZeroCounts(summary, "dry_run.checks.")).toEqual({ "kit.missed_create": 1 });
  });

  it("shows a copy inside the window retired as if it were outside", async () => {
    const outside = createWorld();
    outside.addMirrored("a", {
      endTime: new Date("2026-05-20T10:00:00.000Z"),
      startTime: new Date("2026-05-20T09:00:00.000Z"),
    });
    const { retirements } = compareCapture(await outside.runLive()).catalog;
    expect(retirements).toHaveLength(1);

    const world = createWorld();
    world.addMirrored("a");
    const summary = await summaryOfAltered(world, (catalog) => ({ ...catalog, retirements }));

    expect(labelCounts(summary)).toEqual({ kit_only: 1 });
    expect(nonZeroCounts(summary, "dry_run.checks.")).toEqual({ "kit.unsafe_delete": 1 });
  });

  it("shows two copies written from each other's event", async () => {
    const world = createWorld();
    world.editEvent(world.addMirrored("a").event, { summary: "Edited a" });
    world.editEvent(world.addMirrored("b", {
      startTime: new Date("2026-07-05T09:00:00.000Z"),
    }).event, { summary: "Edited b" });
    const summary = await summaryOfAltered(world, (catalog) => {
      const explanations = catalog.updates.map((update) => update.explanation);
      return {
        ...catalog,
        updates: catalog.updates.map((update, index) => {
          const own = explanations[index];
          const other = explanations[1 - index];
          if (!own || !other) {
            throw new Error("the updates were not explained");
          }
          return { ...update, explanation: { ...own, sourceId: other.sourceId } };
        }),
      };
    });

    expect(labelCounts(summary)).toEqual({ different_pairing: 2 });
    expect(nonZeroCounts(summary, "dry_run.checks.")).not.toEqual({});
  });
});
