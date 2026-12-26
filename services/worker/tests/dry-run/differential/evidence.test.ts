import { describe, expect, it } from "vitest";
import type { DestinationReadContext } from "@keeper.sh/sync";
import type { KitRun, RunCapture } from "../../../src/dry-run/contract";
import { dryRunEngine } from "../../../src/dry-run/runtime/engine";
import type { Comparison, PlannedCatalog, World } from "../support/destination-world";
import {
  AS_OF,
  compareCapture,
  composeRecord,
  createWorld,
  drain,
  labelCounts,
  nonZeroCounts,
  REQUESTED_WINDOW,
  rowsOf,
  stableId,
} from "../support/destination-world";

const at = (iso: string): Date => new Date(iso);
const secondsOf = (time: Date): number => time.getTime() / 1000;
const slotOn = (day: string) => ({
  endTime: at(`2026-07-${day}T10:00:00.000Z`),
  startTime: at(`2026-07-${day}T09:00:00.000Z`),
});
const AGED_OUT = {
  endTime: at("2026-05-20T10:00:00.000Z"),
  startTime: at("2026-05-20T09:00:00.000Z"),
};
const NEVER_RECORDED = {
  remoteAvailability: null,
  remoteContentHash: null,
  remoteEndTime: null,
  remoteStartTime: null,
};

const mappingRowsOf = ({ rows }: Pick<Comparison, "rows">) => rows.filter((row) => row.k === "m");
const checksOf = ({ summary }: Pick<Comparison, "summary">) =>
  nonZeroCounts(summary, "dry_run.checks.");

const contextOf = (capture: RunCapture): DestinationReadContext => {
  if (!capture.context) {
    throw new Error("the live run was not read");
  }
  return capture.context;
};

const withContext = (
  capture: RunCapture,
  changes: Partial<DestinationReadContext>,
): RunCapture => ({ ...capture, context: { ...contextOf(capture), ...changes } });

const withDiagnostics = (
  capture: RunCapture,
  changes: Partial<DestinationReadContext["eventReadDiagnostics"]>,
): RunCapture =>
  withContext(capture, {
    eventReadDiagnostics: { ...contextOf(capture).eventReadDiagnostics, ...changes },
  });

const recordWith = (comparison: Comparison, capture: RunCapture, catalog: PlannedCatalog) => {
  const kit: KitRun = { ...comparison.kit, catalog };
  const record = composeRecord(capture, comparison.mapped, kit);
  return { rows: rowsOf(record), summary: record.summary };
};

const reidentifySeries = (world: World, days: readonly string[]) => {
  const eventStateId = stableId("series");
  const mirrored = days.map((day) =>
    world.addMirrored(`old ${day}`, { eventStateId, summary: "Standup", ...slotOn(day) }));
  for (const { event } of mirrored) {
    world.removeEvent(event);
  }
  for (const day of days) {
    world.addEvent(`new ${day}`, { eventStateId, summary: "Standup", ...slotOn(day) });
  }
  return mirrored;
};

describe("which copy a kit conflict is attributed to", () => {
  it.each([0, 1, 2])("names the drifted copy at slot %i of a re-identified series", async (slot) => {
    const world = createWorld();
    const mirrored = reidentifySeries(world, ["01", "02", "03"]);
    const drifted = mirrored[slot];
    if (!drifted) {
      throw new Error("the drifted copy is missing");
    }
    world.editCopy(drifted.copy, { editableContentHash: "edited by hand" });
    const comparison = compareCapture(await world.runLive());

    const conflicted = mappingRowsOf(comparison).filter((row) => row.kp === "conflict");
    expect(conflicted.map((row) => [row.m, row.x])).toEqual([[drifted.mapping.id, "drift_only"]]);
    expect(checksOf(comparison)).toEqual({});
  });
});

describe("a mapping without a recorded baseline", () => {
  it.each([
    ["renamed and moved", { ...slotOn("03"), summary: "Renamed" }],
    ["renamed", { summary: "Renamed" }],
    ["moved", slotOn("03")],
  ])("is not read as a hand edit when the source was %s", async (_name, changes) => {
    const world = createWorld();
    const { event, mapping } = world.addMirrored("a", slotOn("01"));
    world.editMapping(mapping, NEVER_RECORDED);
    world.editEvent(event, changes);
    const comparison = compareCapture(await world.runLive());

    expect(labelCounts(comparison.summary)).toEqual({ same: 1 });
    expect(comparison.rows[0]?.kp).toBe("update");
    expect(comparison.rows[0]?.f).toContain("baseline_unknown");
    expect(comparison.rows[0]).not.toHaveProperty("dr");
  });

  it("still sees a hand edit when the event at that slot is unchanged", async () => {
    const world = createWorld();
    const [mirrored] = reidentifySeries(world, ["01"]);
    if (!mirrored) {
      throw new Error("the series is empty");
    }
    world.editMapping(mirrored.mapping, NEVER_RECORDED);
    world.editCopy(mirrored.copy, { editableContentHash: "edited by hand" });
    const comparison = compareCapture(await world.runLive());

    expect(mappingRowsOf(comparison).map((row) => [row.dr, row.x])).toEqual([
      [["content"], "drift_only"],
    ]);
  });

  it("says when the mapping holds no source hash, and claims no missed edit", async () => {
    const world = createWorld();
    const { mapping } = world.addMirrored("a");
    world.editMapping(mapping, { syncEventHash: null });
    const comparison = compareCapture(await world.runLive());

    expect(comparison.rows[0]?.lp).toBe("write");
    expect(comparison.rows[0]?.f).toContain("source_hash_unknown");
    expect(checksOf(comparison)).toEqual({});
  });
});

describe("a kit plan that writes at another time", () => {
  const movedByTheKit = async () => {
    const world = createWorld();
    world.addEvent("a", slotOn("01"));
    const capture = await world.runLive();
    const comparison = compareCapture(capture);
    const planned = slotOn("01");
    const shifted = slotOn("02");
    const laterBy = new Map<unknown, string>([
      [planned.startTime.toISOString(), shifted.startTime.toISOString()],
      [planned.endTime.toISOString(), shifted.endTime.toISOString()],
    ]);
    const serialized = JSON.stringify(
      comparison.catalog,
      (_key, value: unknown) => laterBy.get(value) ?? value,
    );
    const moved = recordWith(comparison, capture, JSON.parse(serialized) as PlannedCatalog);
    return { comparison, moved };
  };

  it("is never called the same as live", async () => {
    const { comparison, moved } = await movedByTheKit();

    expect(labelCounts(comparison.summary)).toEqual({ same: 1 });
    expect(comparison.summary["dry_run.digest.kit"]).toBe(comparison.summary["dry_run.digest.live"]);
    expect(labelCounts(moved.summary)).toEqual({ different_time: 1 });
    expect(checksOf(moved)).toEqual({ "kit.wrong_time": 1 });
    expect(moved.summary["dry_run.digest.kit"]).not.toBe(moved.summary["dry_run.digest.live"]);
  });

  it("logs the time the kit planned", async () => {
    const { comparison, moved } = await movedByTheKit();

    expect(comparison.rows[0]).not.toHaveProperty("kt");
    expect(moved.rows[0]?.kt).toEqual([
      secondsOf(slotOn("02").startTime),
      secondsOf(slotOn("02").endTime),
    ]);
  });
});

describe("what the copy looked like when nobody read it", () => {
  it("does not claim that a deleted copy outside the listing was already gone", async () => {
    const world = createWorld();
    world.addMirrored("old", AGED_OUT);
    const { rows, summary } = compareCapture(await world.runLive());

    expect(rows[0]).toMatchObject({ lf: "done", lp: "delete", lr: ["left_window"] });
    expect(rows[0]?.f).not.toContain("copy_covered");
    expect(summary["dry_run.covered_mapping_count"]).toBe(0);
  });

  it("keeps saying so for a listed copy", async () => {
    const world = createWorld();
    const { event } = world.addMirrored("a");
    world.removeEvent(event);
    const { rows, summary } = compareCapture(await world.runLive());

    expect(rows[0]?.f).toEqual(expect.arrayContaining(["copy_covered", "copy_present"]));
    expect(summary["dry_run.covered_mapping_count"]).toBe(1);
  });
});

describe("why a mapped event is missing", () => {
  it("tells an event past its own source window from a deleted one", async () => {
    const beyond = {
      endTime: at("2026-11-20T10:00:00.000Z"),
      startTime: at("2026-11-20T09:00:00.000Z"),
    };
    const world = createWorld({
      sources: [
        { id: "source-1", window: { ...REQUESTED_WINDOW, timeMax: at("2026-11-01T00:00:00.000Z") } },
        { id: "source-2", window: REQUESTED_WINDOW },
      ],
    });
    world.editEvent(world.addMirrored("a", slotOn("01")).event, beyond);
    const { rows } = compareCapture(await world.runLive());

    expect(rows[0]).toMatchObject({
      lp: "delete",
      lr: ["source_absent"],
      ne: secondsOf(beyond.endTime),
      ns: secondsOf(beyond.startTime),
    });
    expect(rows[0]?.f).toContain("source_beyond_window");
  });

  const leftOut = async (
    describeRead: (capture: RunCapture, eventId: string, eventStateId: string) => RunCapture,
  ) => {
    const world = createWorld();
    const { event } = world.addMirrored("a");
    world.removeEvent(event);
    return compareCapture(
      describeRead(await world.runLive(), event.id, event.eventStateId ?? ""),
    );
  };

  it.each([
    ["sync_policy", (capture: RunCapture, _eventId: string, stateId: string) =>
      withDiagnostics(capture, { excludedBySyncPolicyEventStateIds: [stateId] })],
    ["missing_uid", (capture: RunCapture, _eventId: string, stateId: string) =>
      withDiagnostics(capture, { missingSourceEventUidEventStateIds: [stateId] })],
    ["native_duplicate", (capture: RunCapture, eventId: string) =>
      withContext(capture, { suppressedNativeDuplicateEventIds: [eventId] })],
  ])("names %s", async (reason, describeRead) => {
    const { rows, summary } = await leftOut(describeRead);

    expect(rows.map((row) => row.lo)).toEqual([reason]);
    expect(labelCounts(summary)).toEqual({ same: 1 });
  });

  it("gives no reason when live reported none", async () => {
    const { rows } = await leftOut((capture) => capture);
    expect(rows[0]).not.toHaveProperty("lo");
  });

  it("flags both engines for deleting an override of a series nobody could read", async () => {
    const comparison = await leftOut((capture, _eventId, stateId) =>
      withDiagnostics(capture, { withheldOverrideEventStateIds: [stateId] }));

    expect(comparison.rows[0]).toMatchObject({ lo: "over_budget_series", lp: "delete" });
    expect(comparison.rows[0]?.f).toContain("withheld");
    expect(comparison.summary["dry_run.left_out.withheld_overrides"]).toBe(1);
    expect(checksOf(comparison)).toEqual({ "kit.unsafe_delete": 1, "live.unsafe_delete": 1 });
  });
});

describe("two mappings that hold one copy", () => {
  it("flags deleting the copy the other mapping still needs", async () => {
    const world = createWorld();
    const kept = world.addMirrored("kept");
    const removed = world.addMirrored("removed");
    world.editMapping(removed.mapping, {
      deleteIdentifier: kept.mapping.deleteIdentifier,
      destinationEventUid: kept.mapping.destinationEventUid,
    });
    world.copies.delete(removed.copy.deleteId);
    world.removeEvent(removed.event);
    const comparison = compareCapture(await world.runLive());

    const rows = mappingRowsOf(comparison);
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => row.f?.includes("copy_shared"))).toBe(true);
    expect(checksOf(comparison)).toMatchObject({
      "kit.unsafe_delete": 1,
      "live.unsafe_delete": 1,
    });
  });
});

describe("a mapping that never stored its source calendar", () => {
  it.each([
    ["untouched", {}, "none"],
    ["edited", { summary: "Edited" }, "update"],
  ])("still belongs to its %s event", async (_name, changes, planned) => {
    const world = createWorld();
    const { event, mapping } = world.addMirrored("a");
    world.editMapping(mapping, { sourceCalendarId: null });
    world.editEvent(event, changes);
    const comparison = compareCapture(await world.runLive());

    expect(comparison.rows).toHaveLength(1);
    expect(comparison.rows[0]?.kp ?? "none").toBe(planned);
    expect(labelCounts(comparison.summary)).toEqual({ same: 1 });
    expect(checksOf(comparison)).toEqual({});
  });
});

describe("duplicate mappings that the kit cannot plan", () => {
  const withDuplicateMapping = (): Promise<RunCapture> => {
    const world = createWorld();
    const { event } = world.addMirrored("a");
    world.mirror("a again", event);
    return world.runLive();
  };

  it("counts them, says the kit would have refused, and leaves the digests unequal", async () => {
    const { summary } = compareCapture(await withDuplicateMapping());

    expect(nonZeroCounts(summary, "dry_run.set_aside.")).toEqual({ duplicateIdentity: 2 });
    expect(summary["dry_run.digest.kit"]).not.toBe(summary["dry_run.digest.live"]);
    expect(summary["dry_run.substitutions"]).toContain("duplicate_mappings_would_refuse_destination");
  });

  it("does not say so when nothing was set aside", async () => {
    const world = createWorld();
    world.addMirrored("a");
    const { summary } = compareCapture(await world.runLive());

    expect(nonZeroCounts(summary, "dry_run.set_aside.")).toEqual({});
    expect(summary["dry_run.substitutions"])
      .not.toContain("duplicate_mappings_would_refuse_destination");
  });
});

describe("a kit plan that leaves an old copy behind", () => {
  it("is a duplicate when the kit creates beside the copy", async () => {
    const world = createWorld();
    const { event } = world.addMirrored("a", slotOn("01"));
    world.editEvent(event, { id: stableId("event a again"), ...slotOn("03") });
    const capture = await world.runLive();
    const comparison = compareCapture(capture);
    const { catalog } = comparison;
    const unlinked = catalog.updates.map((update) => ({
      ...update,
      explanation: update.explanation && { ...update.explanation, mirrorId: null },
    }));
    const onlyCreates = recordWith(comparison, capture, {
      ...catalog,
      creations: [...catalog.creations, ...unlinked] as PlannedCatalog["creations"],
      deletions: [],
      retirements: [],
      updates: [],
    });

    expect(checksOf(comparison)).toEqual({});
    expect(checksOf(onlyCreates)).toHaveProperty("kit.duplicate_copy", 1);
  });
});

describe("an availability the destination cannot hold", () => {
  it.each([["google", true], ["outlook", false]] as const)(
    "says whether %s had to fold it",
    async (provider, isFolded) => {
      const world = createWorld({ provider });
      world.addMirrored("a", { availability: "oof" });
      const { rows, summary } = compareCapture(await world.runLive());
      expect(rows[0]?.f?.includes("availability_folded")).toBe(isFolded);
      expect(labelCounts(summary)).toEqual({ same: 1 });
    },
  );
});

describe("copies that belong to nobody", () => {
  it.each([["google", false], ["caldav", false], ["outlook", true]] as const)(
    "says whether %s lists them at all",
    async (provider, isReported) => {
      const world = createWorld({ provider });
      world.addMirrored("a");
      const { summary } = compareCapture(await world.runLive());
      expect(summary["dry_run.foreign_remote_reported"]).toBe(isReported);
    },
  );
});

describe("which fields a content write changed", () => {
  it("names the fields without their text", async () => {
    const world = createWorld();
    const { copy, event } = world.addMirrored("a", { location: "Room 1", summary: "Before" });
    world.editCopy(copy, {
      editableContent: {
        description: "",
        isAllDay: false,
        location: "Room 1",
        summary: "Secret before",
      },
      editableContentHash: "edited by hand",
    });
    const { rows, record } = compareCapture(await world.runLive());

    expect(event.summary).toBe("Before");
    expect(rows[0]?.df).toEqual(["title"]);
    expect(JSON.stringify(record)).not.toContain("Secret");
  });
});

describe("a run that only live can describe", () => {
  it("keeps the live rows and judges nothing", async () => {
    const world = createWorld();
    world.addEvent("new");
    world.editEvent(world.addMirrored("edited").event, { summary: "Edited" });
    const capture = await world.runLive();
    const record = drain(dryRunEngine.composeLiveOnlyRecord({
      asOf: AS_OF,
      capture,
      fingerprinter: dryRunEngine.createFingerprinter("evidence-test-key"),
      detail: "missing_read",
      status: "kit_refused",
      timings: { longestSliceMs: 0, mapMs: 0, planMs: 0, queuedMs: 0 },
    }));
    const rows = rowsOf(record);

    expect(rows.map((row) => row.lp).toSorted()).toEqual(["create", "write"]);
    expect(rows.every((row) => row.x === "undecidable")).toBe(true);
    expect(rows.map((row) => [row.kp, row.kr])).toEqual([["none", "not_mapped"], ["none", "not_mapped"]]);
    expect(rows.some((row) => "ck" in row || "cl" in row)).toBe(false);
    expect(nonZeroCounts(record.summary, "dry_run.checks.")).toEqual({});
    expect(record.summary["dry_run.status"]).toBe("kit_refused");
  });
});
