import { describe, expect, it } from "vitest";
import type { SyncWindow } from "@keeper.sh/calendar";
import type { Comparison, World, WorldShape } from "../support/destination-world";
import {
  compareCapture,
  createWorld,
  HOUR_MS,
  labelCounts,
  nonZeroCounts,
  REQUESTED_WINDOW,
  stableId,
} from "../support/destination-world";

type LiveOptions = Parameters<World["runLive"]>[0];

interface Scenario {
  readonly name: string;
  readonly labels: Record<string, number>;
  readonly live: readonly string[];
  readonly kit: readonly string[];
  readonly arrange: (world: World) => void;
  readonly checks?: Record<string, number>;
  readonly options?: LiveOptions;
  readonly shape?: WorldShape;
}

const at = (iso: string): Date => new Date(iso);
const later = (date: Date, hours: number): Date => new Date(date.getTime() + hours * HOUR_MS);

const EARLY = at("2026-07-01T09:00:00.000Z");
const MOVED = { endTime: at("2026-07-03T12:00:00.000Z"), startTime: at("2026-07-03T11:00:00.000Z") };
const BEFORE_WINDOW = {
  endTime: at("2026-05-20T10:00:00.000Z"),
  startTime: at("2026-05-20T09:00:00.000Z"),
};
const NARROW_WINDOW: SyncWindow = {
  timeMax: at("2026-11-01T00:00:00.000Z"),
  timeMin: at("2026-06-20T00:00:00.000Z"),
};
const BEHIND_COVERAGE = {
  endTime: at("2026-06-10T10:00:00.000Z"),
  startTime: at("2026-06-10T09:00:00.000Z"),
};
const PAST_COVERAGE = {
  endTime: at("2026-11-20T10:00:00.000Z"),
  startTime: at("2026-11-20T09:00:00.000Z"),
};
const narrowSource: WorldShape = { sources: [{ id: "source-1", window: NARROW_WINDOW }] };

const reidentify = (world: World, changes: { summary?: string; startTime?: Date; endTime?: Date }) => {
  const { copy, event } = world.addMirrored("series");
  world.editEvent(event, { id: stableId("event series again"), ...changes });
  return copy;
};

const scenarios: Scenario[] = [
  {
    name: "steady",
    labels: { same: 1 }, live: ["none"], kit: ["none"],
    arrange: (world) => world.addMirrored("a"),
  },
  {
    name: "new event",
    labels: { same: 1 }, live: ["create"], kit: ["create"],
    arrange: (world) => world.addEvent("a"),
  },
  {
    name: "edited event",
    labels: { same: 1 }, live: ["write"], kit: ["update"],
    arrange: (world) => world.editEvent(world.addMirrored("a").event, { summary: "Edited" }),
  },
  {
    name: "moved event",
    labels: { same: 1 }, live: ["write"], kit: ["update"],
    arrange: (world) => world.editEvent(world.addMirrored("a").event, MOVED),
  },
  {
    name: "removed event",
    labels: { same: 1 }, live: ["delete"], kit: ["delete"],
    arrange: (world) => world.removeEvent(world.addMirrored("a").event),
  },
  {
    name: "null stored hash",
    labels: { same: 1 }, live: ["write"], kit: ["update"],
    arrange: (world) => world.editMapping(world.addMirrored("a").mapping, { syncEventHash: null }),
  },
  {
    name: "mapping without an owner",
    labels: { same: 2 }, live: ["create", "delete"], kit: ["create", "delete"],
    arrange: (world) => world.editMapping(world.addMirrored("a").mapping, {
      eventStateId: null,
      syncEventId: stableId("gone"),
    }),
  },
  {
    name: "copy missing on a full read",
    labels: { same: 1 }, live: ["write"], kit: ["recreate"],
    arrange: (world) => world.copies.delete(world.addMirrored("a").copy.deleteId),
  },
  {
    name: "copy missing and covered on a targeted read",
    labels: { same: 1 }, live: ["write"], kit: ["recreate"],
    options: { targeted: true },
    arrange: (world) => world.copies.delete(world.addMirrored("a").copy.deleteId),
  },
  {
    name: "copy left the requested window",
    labels: { same: 1 }, live: ["delete"], kit: ["delete"],
    arrange: (world) => world.addMirrored("a", BEFORE_WINDOW),
  },
  {
    name: "source no longer mapped",
    labels: { same: 1 }, live: ["delete"], kit: ["delete"],
    arrange: (world) => world.addMirrored("a", { calendarId: "source-gone" }),
  },
  {
    name: "mapping with a null source",
    labels: { same: 1 }, live: ["delete"], kit: ["delete"],
    arrange: (world) => {
      const { event, mapping } = world.addMirrored("a");
      world.removeEvent(event);
      world.editMapping(mapping, { sourceCalendarId: null });
    },
  },
  {
    name: "zero sources",
    labels: { same: 1 }, live: ["delete"], kit: ["delete"],
    shape: { sources: [] },
    arrange: (world) => world.addMirrored("a"),
  },
  {
    name: "unmapped copy inside coverage",
    labels: { same: 1 }, live: ["delete"], kit: ["delete"],
    shape: narrowSource,
    arrange: (world) => {
      const event = world.addEvent("a");
      world.addCopy(event);
      world.removeEvent(event);
    },
  },
  {
    name: "unmapped copy behind coverage with an unclaimed uid",
    labels: { same: 1 }, live: ["delete"], kit: ["delete"],
    shape: narrowSource,
    arrange: (world) => {
      const event = world.addEvent("a", BEHIND_COVERAGE);
      world.addCopy(event);
      world.removeEvent(event);
    },
  },
  {
    name: "unmapped copy behind coverage with a claimed uid",
    labels: { same: 2 }, live: ["none", "none"], kit: ["none", "none"],
    shape: narrowSource,
    arrange: (world) => {
      const { copy } = world.addMirrored("a");
      const event = world.addEvent("b", BEHIND_COVERAGE);
      world.editCopy(world.addCopy(event), { uid: copy.uid });
      world.removeEvent(event);
    },
  },
  {
    name: "unmapped copy past the end of coverage",
    labels: { same: 1 }, live: ["none"], kit: ["none"],
    shape: narrowSource,
    arrange: (world) => {
      const event = world.addEvent("a", PAST_COVERAGE);
      world.addCopy(event);
      world.removeEvent(event);
    },
  },
  {
    name: "one source unverified, another verified",
    labels: { same: 3 }, live: ["delete", "none", "write"], kit: ["delete", "none", "update"],
    shape: {
      sources: [
        { id: "source-1", window: REQUESTED_WINDOW },
        { id: "source-2", window: null },
      ],
    },
    arrange: (world) => {
      world.removeEvent(world.addMirrored("gone").event);
      world.editEvent(world.addMirrored("edited", { startTime: later(EARLY, 24) }).event, {
        summary: "Edited",
      });
      world.addMirrored("unverified", { calendarId: "source-2", startTime: later(EARLY, 48) });
    },
  },
  {
    name: "over-budget series beside ordinary events",
    labels: { same: 3 }, live: ["create", "none", "write"], kit: ["create", "unresolved", "update"],
    arrange: (world) => {
      const { event } = world.addMirrored("series");
      world.overBudgetStateIds.add(event.eventStateId ?? "");
      world.editEvent(world.addMirrored("edited", { startTime: later(EARLY, 24) }).event, {
        summary: "Edited",
      });
      world.addEvent("new", { startTime: later(EARLY, 48) });
    },
  },
  {
    name: "two mappings in one slot",
    labels: { set_aside: 2 }, live: ["none", "none"], kit: ["none", "none"],
    arrange: (world) => {
      const { event } = world.addMirrored("a");
      world.mirror("a twice", event);
    },
  },
  {
    name: "copy content drifted",
    labels: { drift_only: 1 }, live: ["write"], kit: ["conflict"],
    arrange: (world) => world.editCopy(world.addMirrored("a").copy, { editableContentHash: "x" }),
  },
  {
    name: "copy content drifted with no recorded baseline",
    labels: { drift_only: 1 }, live: ["write"], kit: ["conflict"],
    arrange: (world) => {
      const { copy, mapping } = world.addMirrored("a");
      world.editMapping(mapping, { remoteAvailability: null, remoteContentHash: null });
      world.editCopy(copy, { editableContentHash: "x" });
    },
  },
  {
    name: "copy time drifted",
    labels: { drift_only: 1 }, live: ["write"], kit: ["conflict"],
    arrange: (world) => world.editCopy(world.addMirrored("a").copy, MOVED),
  },
  {
    name: "copy availability drifted",
    labels: { drift_only: 1 }, live: ["write"], kit: ["conflict"],
    arrange: (world) => world.editCopy(world.addMirrored("a").copy, { editableAvailability: "free" }),
  },
  {
    name: "copy drifted and source edited",
    labels: { same: 1 }, live: ["write"], kit: ["update"],
    arrange: (world) => {
      const { copy, event } = world.addMirrored("a");
      world.editCopy(copy, { editableContentHash: "x" });
      world.editEvent(event, { summary: "Edited" });
    },
  },
  {
    name: "copy drifted and event moved",
    labels: { drift_blocks_source_edit: 1 }, live: ["write"], kit: ["conflict"],
    arrange: (world) => {
      const { copy, event } = world.addMirrored("a");
      world.editCopy(copy, { editableContentHash: "x" });
      world.editEvent(event, MOVED);
    },
  },
  {
    name: "occurrence re-identified and moved, copy drifted",
    labels: { drift_blocks_source_edit: 1, same: 1 }, live: ["none", "write"], kit: ["conflict", "none"],
    arrange: (world) => world.editCopy(reidentify(world, MOVED), { editableContentHash: "x" }),
  },
  {
    name: "re-identified in the same slot, unchanged",
    labels: { live_bookkeeping: 1, same: 1 }, live: ["bookkeeping", "none"], kit: ["none", "none"],
    arrange: (world) => reidentify(world, {}),
  },
  {
    name: "re-identified in the same slot, edited in a field live does not compare",
    labels: { lost_edit: 1, same: 1 }, live: ["bookkeeping", "none"], kit: ["none", "update"],
    checks: { "live.missed_edit": 1 },
    arrange: (world) => {
      const { event } = world.addMirrored("series");
      world.editEvent(event, { id: stableId("event series again"), startTimeZone: "Europe/Paris" });
    },
  },
  {
    name: "re-identified in the same slot, unchanged, on a targeted read that cannot see the copy",
    labels: { live_only: 1, same: 1 }, live: ["none", "write"], kit: ["none", "none"],
    options: { targeted: true },
    arrange: (world) => reidentify(world, {}),
  },
  {
    name: "copy behind the requested window, event moved inside it",
    labels: { different_action: 1 }, live: ["delete"], kit: ["update"],
    arrange: (world) => world.editEvent(world.addMirrored("a", BEFORE_WINDOW).event, MOVED),
  },
  {
    name: "re-identified in the same slot, edited in its title",
    labels: { lost_edit: 1, same: 1 }, live: ["bookkeeping", "none"], kit: ["none", "update"],
    checks: { "live.missed_edit": 1 },
    arrange: (world) => reidentify(world, { summary: "Edited" }),
  },
  {
    name: "re-identified in the same slot, edited in its title, on CalDAV without a stored text hash",
    labels: { same: 2 }, live: ["none", "write"], kit: ["none", "update"],
    shape: { provider: "caldav" },
    arrange: (world) => {
      const { event, mapping } = world.addMirrored("series");
      world.editMapping(mapping, { remoteContentHash: null });
      world.editEvent(event, { id: stableId("event series again"), summary: "Edited" });
    },
  },
  {
    name: "delete id learned from a legacy uid match",
    labels: { live_bookkeeping: 1 }, live: ["bookkeeping"], kit: ["none"],
    arrange: (world) => {
      const { copy, mapping } = world.addMirrored("a");
      world.editMapping(mapping, { deleteIdentifier: copy.uid });
    },
  },
  {
    name: "events at the window edges",
    labels: { same: 3 }, live: ["create", "none", "none"], kit: ["create", "none", "unresolved"],
    shape: narrowSource,
    arrange: (world) => {
      const edge = NARROW_WINDOW.timeMin;
      world.addMirrored("ends at the edge", { endTime: edge, startTime: later(edge, -1) });
      world.addMirrored("zero length", { endTime: edge, startTime: edge });
      world.addEvent("inverted", { endTime: later(edge, -1), startTime: later(edge, 2) });
    },
  },
  {
    name: "many new events beside an orphaned mapping",
    labels: { same: 521 },
    live: [...Array.from({ length: 520 }, () => "create"), "delete"],
    kit: [...Array.from({ length: 520 }, () => "create"), "delete"],
    arrange: (world) => {
      world.removeEvent(world.addMirrored("orphan").event);
      for (let index = 0; index < 520; index += 1) {
        world.addEvent(`new ${index}`, { startTime: later(EARLY, index) });
      }
    },
  },
  {
    name: "mapping outside its source window, event moved inside it",
    labels: { kit_only: 1 }, live: ["none"], kit: ["update"],
    checks: { "live.missed_edit": 1 },
    shape: narrowSource,
    arrange: (world) => world.editEvent(world.addMirrored("a", BEHIND_COVERAGE).event, MOVED),
  },
];

const availabilityScenarios = ["google", "outlook", "caldav", "icloud", "fastmail"].flatMap(
  (provider) => (["oof", "workingElsewhere"] as const).flatMap((availability): Scenario[] => [
    {
      name: `${availability} kept steady on ${provider}`,
      labels: { same: 1 }, live: ["none"], kit: ["none"],
      shape: { provider },
      arrange: (world) => world.addMirrored("a", { availability }),
    },
    {
      name: `${availability} edited in title only on ${provider}`,
      labels: { same: 1 }, live: ["write"], kit: ["update"],
      shape: { provider },
      arrange: (world) => world.editEvent(world.addMirrored("a", { availability }).event, {
        summary: "Edited",
      }),
    },
  ]),
);

const plannedBy = (comparison: Comparison, key: "kp" | "lp"): string[] =>
  comparison.rows.map((row) => row[key] ?? "none").toSorted();

const runScenario = async (scenario: Scenario): Promise<Comparison> => {
  const world = createWorld(scenario.shape);
  scenario.arrange(world);
  return compareCapture(await world.runLive(scenario.options));
};

describe("both engines over the same destination", () => {
  it.each([...scenarios, ...availabilityScenarios])("$name", async (scenario) => {
    const comparison = await runScenario(scenario);
    const { summary } = comparison;

    expect(labelCounts(summary)).toEqual(scenario.labels);
    expect(plannedBy(comparison, "lp")).toEqual(scenario.live);
    expect(plannedBy(comparison, "kp")).toEqual(scenario.kit);
    expect(nonZeroCounts(summary, "dry_run.checks.")).toEqual(scenario.checks ?? {});
    expect(summary["dry_run.sum_ok"]).toBe(true);
    expect(summary["dry_run.complete"]).toBe(true);
    expect(summary["dry_run.live_plan_unaccounted"]).toBe(0);
    expect(summary["dry_run.kit_plan_unaccounted"]).toBe(0);
    expect(summary["dry_run.status"]).toBe("compared");
  });

  it("counts a foreign event without a row", async () => {
    const world = createWorld();
    const event = world.addEvent("a");
    world.editCopy(world.addCopy(event), { isKeeperEvent: false });
    world.removeEvent(event);
    const { rows, summary } = compareCapture(await world.runLive());

    expect(rows).toEqual([]);
    expect(summary["dry_run.counts.foreign_remote"]).toBe(1);
  });
});

describe("how far the live run got", () => {
  it("marks what a cut-short run never sent, while the plans still agree", async () => {
    const world = createWorld();
    for (let index = 0; index < 60; index += 1) {
      world.addEvent(`new ${index}`, { startTime: later(EARLY, index) });
    }
    const { rows, summary } = compareCapture(await world.runLive({ currentChecksBeforeLoss: 1 }));

    expect(labelCounts(summary)).toEqual({ same: 60 });
    expect(rows.filter((row) => row.lf === "done")).toHaveLength(50);
    expect(rows.filter((row) => row.lf === "not_attempted")).toHaveLength(10);
  });

  it("sees a half-finished replacement as no copy", async () => {
    const world = createWorld();
    world.editEvent(world.addMirrored("a").event, { summary: "Edited" });
    const { rows } = compareCapture(await world.runLive({ addFails: true, updateFails: true }));
    expect(rows.map((row) => row.lf)).toEqual(["no_copy"]);
  });

  it("sees an unrecorded copy that could not be undone as a possible duplicate", async () => {
    const world = createWorld();
    world.addEvent("a");
    const { rows } = compareCapture(await world.runLive({ deleteFails: true, flushFails: true }));
    expect(rows.map((row) => row.lf)).toEqual(["duplicate_possible"]);
  });
});

describe("a targeted read that did not cover the copy", () => {
  const compareUncovered = async (changes: { summary?: string }): Promise<Comparison> => {
    const world = createWorld();
    const { copy, event } = world.addMirrored("a");
    world.editEvent(event, changes);
    world.copies.delete(copy.deleteId);
    return compareCapture(await world.runLive({ coversNothing: true, targeted: true }));
  };

  it("leaves an unchanged event alone in both engines", async () => {
    const comparison = await compareUncovered({});
    expect(labelCounts(comparison.summary)).toEqual({ same: 1 });
    expect(plannedBy(comparison, "kp")).toEqual(["none"]);
  });

  it("lets only the kit write a source edit, and says live missed it", async () => {
    const { summary } = await compareUncovered({ summary: "Edited" });
    expect(labelCounts(summary)).toEqual({ kit_only: 1 });
    expect(nonZeroCounts(summary, "dry_run.checks.")).toEqual({ "live.missed_edit": 1 });
  });
});
