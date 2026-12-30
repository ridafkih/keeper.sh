import { isDeepStrictEqual } from "node:util";
import { describe, expect, it } from "vitest";
import type { MaterializedSyncableEvent, SyncWindow } from "@keeper.sh/calendar";
import type { RunCapture } from "../../../src/dry-run/contract";
import type { ComparedRow, PlannedCatalog, World } from "../support/destination-world";
import {
  compareCapture,
  createWorld,
  HOUR_MS,
  labelCounts,
  nonZeroCounts,
  REQUESTED_WINDOW,
  stableId,
} from "../support/destination-world";

const DESTINATIONS = 2000;
const SEED = 20_261_225;
const UNSIGNED_RANGE = 2 ** 32;
const EXPLAINED_LABELS = new Set([
  "same", "drift_only", "drift_blocks_source_edit", "lost_edit", "live_bookkeeping", "set_aside",
]);
const NARROW_WINDOW: SyncWindow = {
  timeMax: new Date("2026-11-01T00:00:00.000Z"),
  timeMin: new Date("2026-06-20T00:00:00.000Z"),
};

const createRandom = (seed: number) => {
  let state = seed;
  const next = (): number => {
    state = Math.imul(state, 1_664_525) + 1_013_904_223;
    const unsigned = ((state % UNSIGNED_RANGE) + UNSIGNED_RANGE) % UNSIGNED_RANGE;
    return Math.floor(unsigned / 256) / (UNSIGNED_RANGE / 256);
  };
  const below = (limit: number): number => Math.floor(next() * limit);
  const pick = <Item>(items: readonly Item[]): Item => {
    const item = items[below(items.length)];
    if (!item) {
      throw new Error("nothing to pick from");
    }
    return item;
  };
  return { below, chance: (share: number): boolean => next() < share, pick };
};

type Random = ReturnType<typeof createRandom>;
type Mirrored = ReturnType<World["addMirrored"]>;

const moveBy = (event: MaterializedSyncableEvent, hours: number) => ({
  endTime: new Date(event.endTime.getTime() + hours * HOUR_MS),
  startTime: new Date(event.startTime.getTime() + hours * HOUR_MS),
});

const changesToMirrored: Record<string, (world: World, held: Mirrored, name: string) => void> = {
  "content drift": (world, { copy }) => world.editCopy(copy, { editableContentHash: "drifted" }),
  "copy missing": (world, { copy }) => world.copies.delete(copy.deleteId),
  "drift and edit": (world, { copy, event }) => {
    world.editCopy(copy, { editableContentHash: "drifted" });
    world.editEvent(event, { summary: "Edited" });
  },
  edit: (world, { event }) => world.editEvent(event, { summary: "Edited" }),
  move: (world, { event }) => world.editEvent(event, moveBy(event, 30)),
  "move far": (world, { event }) => world.editEvent(event, moveBy(event, 24 * 60)),
  "no stored hash": (world, { mapping }) => world.editMapping(mapping, { syncEventHash: null }),
  reidentify: (world, { event }, name) =>
    world.editEvent(event, { id: stableId(`again ${name}`) }),
  "reidentify and edit": (world, { event }, name) =>
    world.editEvent(event, { id: stableId(`again ${name}`), startTimeZone: "Europe/Paris" }),
  "reidentify and move": (world, { event }, name) =>
    world.editEvent(event, { ...moveBy(event, 30), id: stableId(`again ${name}`) }),
  remove: (world, { event }) => world.removeEvent(event),
  steady: () => null,
  "time drift": (world, { copy, event }) => world.editCopy(copy, moveBy(event, 5)),
};

const createRandomWorld = (random: Random, prefix: string): World => {
  const secondWindow = random.pick([[REQUESTED_WINDOW], [NARROW_WINDOW], []]);
  const world = createWorld({
    provider: random.pick(["google", "outlook", "caldav"]),
    sources: [
      { id: "source-1", window: random.pick([REQUESTED_WINDOW, NARROW_WINDOW]) },
      { id: "source-2", window: secondWindow[0] ?? null },
    ],
  });
  const startsAt = REQUESTED_WINDOW.timeMin.getTime() - 72 * HOUR_MS;
  for (let index = 0; index < 1 + random.below(7); index += 1) {
    const name = `${prefix} ${index}`;
    const event = {
      calendarId: random.pick(["source-1", "source-2", "source-1", "source-gone"]),
      startTime: new Date(startsAt + random.below(4600) * HOUR_MS),
    };
    const kind = random.below(10);
    if (kind === 0) {
      world.addEvent(name, event);
    } else if (kind === 1) {
      const strayed = world.addEvent(name, event);
      world.editCopy(world.addCopy(strayed), { isKeeperEvent: random.chance(0.7) });
      world.removeEvent(strayed);
    } else {
      const change = changesToMirrored[random.pick(Object.keys(changesToMirrored))];
      change?.(world, world.addMirrored(name, event), name);
    }
  }
  return world;
};

const isWrittenByLiveInALaterRun = (row: ComparedRow): boolean =>
  row.x === "kit_only"
  && row.k === "m"
  && (!row.f?.includes("copy_covered") || !row.f.includes("in_source"));

const isRewrittenByLiveWithoutSeeingTheCopy = (row: ComparedRow): boolean =>
  row.x === "live_only"
  && row.lp === "write"
  && row.lr?.join(",") === "reidentified"
  && row.sb === row.so
  && !("ns" in row)
  && !row.f?.includes("copy_covered");

const isDeletedNowAndCreatedNextRunByLive = (row: ComparedRow): boolean =>
  row.x === "different_action"
  && row.lp === "delete"
  && row.lr?.join(",") === "left_window"
  && row.kp === "update"
  && row.f?.includes("source_present") === true;

const isExplained = (row: ComparedRow): boolean =>
  EXPLAINED_LABELS.has(row.x ?? "same")
  || isWrittenByLiveInALaterRun(row)
  || isRewrittenByLiveWithoutSeeingTheCopy(row)
  || isDeletedNowAndCreatedNextRunByLive(row);

const isIdle = (catalog: PlannedCatalog): boolean =>
  [catalog.creations, catalog.updates, catalog.replacements, catalog.deletions, catalog.retirements]
    .every((entries) => entries.length === 0);

const addedEventIds = ({ decision }: RunCapture): string[] =>
  (decision?.operations ?? []).map((operation) => {
    if (operation.type !== "add") {
      return operation.type;
    }
    return operation.event.id;
  }).toSorted();

const seeds = Array.from({ length: DESTINATIONS }, (_unused, index) => SEED + index * 7919);

describe("two thousand generated destinations", () => {
  it("leaves no unexplained difference and no unsafe delete", async () => {
    const unexplained: unknown[] = [];
    const seenLabels = new Set<string>();
    for (const seed of seeds) {
      const random = createRandom(seed);
      const world = createRandomWorld(random, String(seed));
      const targeted = random.chance(0.4);
      const { rows, summary } = compareCapture(await world.runLive({ targeted }));
      const checks = nonZeroCounts(summary, "dry_run.checks.");
      const surprising = rows.filter((row) => !isExplained(row));
      for (const label of Object.keys(labelCounts(summary))) {
        seenLabels.add(label);
      }
      if (
        surprising.length > 0
        || summary["dry_run.sum_ok"] !== true
        || summary["dry_run.live_plan_unaccounted"] !== 0
        || summary["dry_run.kit_plan_unaccounted"] !== 0
        || "live.unsafe_delete" in checks
        || "kit.unsafe_delete" in checks
      ) {
        unexplained.push({ checks, seed, surprising, targeted });
      }
    }
    expect(unexplained.slice(0, 3), `${unexplained.length} destinations`).toEqual([]);
    expect([...seenLabels]).toEqual(expect.arrayContaining([
      "same", "drift_only", "lost_edit", "live_bookkeeping", "kit_only",
    ]));
  }, 60_000);

  it("settles after one run, except where live needs a second to recreate a copy", async () => {
    const unsettled: unknown[] = [];
    for (const seed of seeds.slice(0, 500)) {
      const live = createRandomWorld(createRandom(seed), String(seed));
      const recreated = compareCapture(await live.runLive()).rows
        .filter((row) => isDeletedNowAndCreatedNextRunByLive(row))
        .map((row) => row.ev);
      const again = await live.runLive();
      const third = await live.runLive();
      if (
        !isDeepStrictEqual(addedEventIds(again), recreated.toSorted())
        || third.decision?.operations.length !== 0
      ) {
        unsettled.push({ engine: "live", operations: again.decision?.operations, seed });
      }

      const kit = createRandomWorld(createRandom(seed), String(seed));
      const untouched = createRandomWorld(createRandom(seed), String(seed));
      kit.applyKitPlan(compareCapture(await untouched.runLive()).catalog);
      const { catalog } = compareCapture(await kit.runLive());
      if (!isIdle(catalog)) {
        unsettled.push({ catalog, engine: "kit", seed });
      }
    }
    expect(unsettled.slice(0, 2), `${unsettled.length} runs`).toEqual([]);
  }, 60_000);
});
