import type { MaterializedSyncableEvent } from "@keeper.sh/calendar";
import { describe, expect, it } from "vitest";
import { liveReasons } from "../../../src/dry-run/record/vocabulary";
import type { Scenario } from "./record-fixture";
import {
  HOUR_MS,
  captureLiveRun,
  copyOf,
  eventOf,
  mappingOf,
  recordOf,
  rowsOf,
  uuidOf,
} from "./record-fixture";

const DAY_MS = 24 * HOUR_MS;
const movedBy = (event: MaterializedSyncableEvent, deltaMs: number): MaterializedSyncableEvent => ({
  ...event,
  endTime: new Date(event.endTime.getTime() + deltaMs),
  startTime: new Date(event.startTime.getTime() + deltaMs),
});

const heldOf = (ordinal: number) => {
  const event = eventOf(ordinal);
  const mapping = mappingOf(event, ordinal);
  return { copy: copyOf(mapping), event, mapping };
};
const steady = heldOf(1);
const edited = heldOf(2);
const missing = heldOf(3);
const contentDrift = heldOf(4);
const availabilityDrift = heldOf(5);
const timeDrift = heldOf(6);
const editedAndDrifted = heldOf(7);
const reidentified = heldOf(8);
const relearned = heldOf(9);
const removed = heldOf(10);
const unmapped = heldOf(11);
const legacy = heldOf(12);
const early = movedBy(eventOf(13), -60 * DAY_MS);
const leftWindow = mappingOf(early, 13);
const unclaimed = copyOf(mappingOf(eventOf(14), 14));
const legacyMapping = { ...legacy.mapping, deleteIdentifier: legacy.mapping.destinationEventUid };

const everyReason: Scenario = {
  events: [
    steady.event,
    { ...edited.event, summary: "edited" },
    missing.event,
    contentDrift.event,
    availabilityDrift.event,
    timeDrift.event,
    { ...editedAndDrifted.event, summary: "edited" },
    movedBy({ ...reidentified.event, id: uuidOf("event", 908) }, DAY_MS),
    { ...relearned.event, id: uuidOf("event", 909) },
    legacy.event,
  ],
  mappings: [
    steady.mapping,
    edited.mapping,
    missing.mapping,
    contentDrift.mapping,
    availabilityDrift.mapping,
    timeDrift.mapping,
    editedAndDrifted.mapping,
    reidentified.mapping,
    relearned.mapping,
    removed.mapping,
    { ...unmapped.mapping, sourceCalendarId: uuidOf("source", 9) },
    legacyMapping,
    leftWindow,
  ],
  remotes: [
    steady.copy,
    edited.copy,
    { ...contentDrift.copy, editableContentHash: "other" },
    { ...availabilityDrift.copy, editableAvailability: "free" },
    { ...timeDrift.copy, endTime: new Date(timeDrift.event.endTime.getTime() + HOUR_MS) },
    { ...editedAndDrifted.copy, editableContentHash: "other" },
    reidentified.copy,
    relearned.copy,
    removed.copy,
    unmapped.copy,
    legacy.copy,
    copyOf(leftWindow),
    unclaimed,
  ],
};

describe("why live acted", () => {
  it("gives each row its own reasons, and they add up to the counts of the live run", async () => {
    const capture = await captureLiveRun(everyReason);
    const record = recordOf(capture);
    const counted = rowsOf(record)
      .filter((row) => row.k === "m" && row.lp === "write")
      .map(({ lr }) => lr as string[]);
    const outsideReassignments = counted
      .filter((reasons) => !reasons.includes("reidentified"))
      .flat();
    const timesSeen = (reason: string): number =>
      outsideReassignments.filter((seen) => seen === reason).length;

    expect(capture.decision?.staleReasonCounts).toMatchObject({
      localHashChanged: timesSeen("local_changed"),
      occurrenceReassigned: counted.length - counted.filter((reasons) => !reasons.includes("reidentified")).length,
      remoteAvailabilityChanged: timesSeen("copy_availability"),
      remoteContentChanged: timesSeen("copy_content"),
      remoteMissing: timesSeen("copy_missing"),
      remoteTimeChanged: timesSeen("copy_time"),
    });
    expect(timesSeen("local_changed")).toBe(2);
    expect(record.summary["dry_run.live_reason_mismatch"]).toBe(0);
    expect(record.summary["dry_run.live_plan_unaccounted"]).toBe(0);
    expect(record.summary["dry_run.sum_ok"]).toBe(true);
  });

  it("reaches every reason", async () => {
    const rows = rowsOf(recordOf(await captureLiveRun(everyReason)));
    expect(new Set(rows.flatMap(({ lr }) => (lr ?? []) as string[]))).toEqual(new Set(liveReasons));
  });

  it("counts a mismatch when the recorded counts disagree with the rows", async () => {
    const capture = await captureLiveRun(everyReason);
    if (!capture.decision) {
      throw new Error("the live run made no decision");
    }
    const { staleReasonCounts } = capture.decision;
    const record = recordOf({
      ...capture,
      decision: {
        ...capture.decision,
        staleReasonCounts: { ...staleReasonCounts, remoteMissing: staleReasonCounts.remoteMissing + 1 },
      },
    });
    expect(record.summary["dry_run.live_reason_mismatch"]).toBe(1);
  });
});
