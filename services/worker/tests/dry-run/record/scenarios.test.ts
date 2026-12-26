import type { MaterializedSyncableEvent } from "@keeper.sh/calendar";
import { describe, expect, it } from "vitest";
import {
  HOUR_MS,
  copyOf,
  eventOf,
  mappingOf,
  recordScenario,
  requestedWindow,
  rowOfEvent,
  rowOfMapping,
  rowsOf,
  sourceId,
  uuidOf,
} from "./record-fixture";
import type { Scenario } from "./record-fixture";

const DAY_MS = 24 * HOUR_MS;

const movedBy = (
  event: MaterializedSyncableEvent,
  deltaMs: number,
): MaterializedSyncableEvent => ({
  ...event,
  endTime: new Date(event.endTime.getTime() + deltaMs),
  startTime: new Date(event.startTime.getTime() + deltaMs),
});

const original = eventOf(1);
const mapping = mappingOf(original, 1);
const edited = { ...original, summary: "edited" };
const reidentified = { ...original, id: uuidOf("event", 900) };
const beforeTheWindow = movedBy(original, -60 * DAY_MS);

interface ExpectedRow {
  readonly action: readonly [live: string, kit: string];
  readonly reasons?: readonly string[];
  readonly cause?: string;
  readonly end?: string;
  readonly label: string;
}

const mappingScenarios: readonly (readonly [string, Scenario, ExpectedRow])[] = [
  [
    "a steady copy",
    { events: [original], mappings: [mapping], remotes: [copyOf(mapping)] },
    { action: ["none", "none"], end: "unchanged", label: "same" },
  ],
  [
    "an edited source",
    { events: [edited], mappings: [mapping], remotes: [copyOf(mapping)] },
    {
      action: ["write", "update"],
      cause: "sourceChanged",
      end: "done",
      label: "same",
      reasons: ["local_changed"],
    },
  ],
  [
    "a moved source",
    { events: [movedBy(original, DAY_MS)], mappings: [mapping], remotes: [copyOf(mapping)] },
    { action: ["write", "update"], end: "done", label: "same", reasons: ["local_changed"] },
  ],
  [
    "a missing copy",
    { events: [original], mappings: [mapping] },
    {
      action: ["write", "recreate"],
      cause: "mirrorMissing",
      label: "same",
      reasons: ["copy_missing"],
    },
  ],
  [
    "a removed source",
    { mappings: [mapping], remotes: [copyOf(mapping)] },
    {
      action: ["delete", "delete"],
      cause: "absentFromSnapshot",
      end: "done",
      label: "same",
      reasons: ["source_absent"],
    },
  ],
  [
    "a removed source whose copy is already gone",
    { mappings: [mapping] },
    { action: ["delete", "delete"], end: "already_gone", label: "same" },
  ],
  [
    "a copy that left the requested window",
    {
      mappings: [mappingOf(beforeTheWindow, 1)],
      remotes: [copyOf(mappingOf(beforeTheWindow, 1))],
    },
    {
      action: ["delete", "delete"],
      cause: "outsideMirrorWindow",
      label: "same",
      reasons: ["left_window"],
    },
  ],
  [
    "a source that is no longer mapped",
    {
      mappings: [{ ...mapping, sourceCalendarId: uuidOf("source", 9) }],
      remotes: [copyOf(mapping)],
    },
    {
      action: ["delete", "delete"],
      cause: "sourceNoLongerMapped",
      label: "same",
      reasons: ["source_unmapped"],
    },
  ],
  [
    "a copy with edited content",
    {
      events: [original],
      mappings: [mapping],
      remotes: [copyOf(mapping, { editableContentHash: "other" })],
    },
    {
      action: ["write", "conflict"],
      cause: "mirrorContentChanged",
      label: "drift_only",
      reasons: ["copy_content"],
    },
  ],
  [
    "a copy with an edited availability",
    {
      events: [original],
      mappings: [mapping],
      remotes: [copyOf(mapping, { editableAvailability: "free" })],
    },
    { action: ["write", "conflict"], label: "drift_only", reasons: ["copy_availability"] },
  ],
  [
    "a copy that was moved",
    {
      events: [original],
      mappings: [mapping],
      remotes: [copyOf(mapping, { endTime: new Date(original.endTime.getTime() + HOUR_MS) })],
    },
    { action: ["write", "conflict"], label: "drift_only", reasons: ["copy_time"] },
  ],
  [
    "an occurrence that moved while its copy drifted",
    {
      events: [movedBy(reidentified, DAY_MS)],
      mappings: [mapping],
      remotes: [copyOf(mapping, { editableContentHash: "other" })],
    },
    {
      action: ["write", "conflict"],
      label: "drift_blocks_source_edit",
      reasons: ["local_changed", "copy_content", "reidentified"],
    },
  ],
  [
    "an occurrence that moved",
    {
      events: [movedBy(reidentified, DAY_MS)],
      mappings: [mapping],
      remotes: [copyOf(mapping)],
    },
    { action: ["write", "update"], cause: "occurrenceReidentified", end: "done", label: "same" },
  ],
  [
    "an unchanged occurrence with a new identity",
    { events: [reidentified], mappings: [mapping], remotes: [copyOf(mapping)] },
    {
      action: ["bookkeeping", "none"],
      end: "done",
      label: "live_bookkeeping",
      reasons: ["identity_learned"],
    },
  ],
  [
    "a delete id learned from the provider",
    {
      events: [original],
      mappings: [{ ...mapping, deleteIdentifier: mapping.destinationEventUid }],
      remotes: [copyOf(mapping)],
    },
    {
      action: ["bookkeeping", "none"],
      end: "done",
      label: "live_bookkeeping",
      reasons: ["delete_id_learned"],
    },
  ],
];

describe("composeRunRecord on real live and kit plans", () => {
  it.each(mappingScenarios)("records %s", async (_name, scenario, expected) => {
    const record = await recordScenario(scenario);
    const row = rowOfMapping(record, 1);
    expect([row.lp, row.kp]).toEqual(expected.action);
    expect(row.x).toBe(expected.label);
    if (expected.reasons) {
      expect(row.lr).toEqual(expected.reasons);
    }
    if (expected.cause) {
      expect(row.kr).toBe(expected.cause);
    }
    if (expected.end) {
      expect(row.lf).toBe(expected.end);
    }
    expect(row.cl).toBeUndefined();
    expect(row.ck).toBeUndefined();
    expect(record.summary).toMatchObject({
      "dry_run.complete": true,
      "dry_run.kit_plan_unaccounted": 0,
      "dry_run.live_plan_unaccounted": 0,
      "dry_run.live_reason_mismatch": 0,
      "dry_run.status": "compared",
      "dry_run.sum_ok": true,
    });
  });

  it("records a new event on both sides with equal digests", async () => {
    const record = await recordScenario({ events: [original] });
    expect(rowOfEvent(record, original.id)).toMatchObject({
      kp: "create",
      kr: "sourceIsNew",
      lf: "done",
      lp: "create",
      ls: [["add", true, null, null], ["flush", true, null, null]],
      x: "same",
    });
    expect(record.summary["dry_run.digest.live"]).toBe(record.summary["dry_run.digest.kit"]);
  });

  it("records a lost edit when a re-identified occurrence was edited in its slot", async () => {
    const editedOccurrence = { ...reidentified, availability: "busy" as const, isPrivate: true };
    const record = await recordScenario({
      events: [editedOccurrence],
      mappings: [mapping],
      remotes: [copyOf(mapping)],
    });
    expect(rowOfMapping(record, 1)).toMatchObject({
      cl: ["missed_edit"],
      kp: "update",
      le: reidentified.id,
      lp: "bookkeeping",
      x: "lost_edit",
    });
    expect(rowOfEvent(record, reidentified.id)).toMatchObject({
      kp: "none",
      lp: "none",
      lr: ["identity_learned"],
      x: "same",
    });
    expect(record.summary["dry_run.digest.live"]).not.toBe(record.summary["dry_run.digest.kit"]);
  });

  it("records an unclaimed copy that both plans delete", async () => {
    const record = await recordScenario({ remotes: [copyOf(mapping)] });
    expect(rowsOf(record).map((row) => row.k)).toEqual(["c"]);
    expect(rowsOf(record)).toMatchObject([
      { kp: "delete", kr: "unclaimedCopy", lf: "done", lp: "delete", lr: ["unclaimed_copy"] },
    ]);
    expect(record.summary).toMatchObject({
      "dry_run.kit.retire_unclaimed": 1,
      "dry_run.live.planned_delete": 0,
      "dry_run.live.planned_unclaimed_delete": 1,
    });
  });

  it("counts a foreign event without giving it a row", async () => {
    const record = await recordScenario({ remotes: [copyOf(mapping, { isKeeperEvent: false })] });
    expect(record.parts).toEqual([]);
    expect(record.summary).toMatchObject({
      "dry_run.counts.foreign_remote": 1,
      "dry_run.rows_total": 0,
    });
  });

  it("raises a missed edit against live when a targeted read skipped the edited copy", async () => {
    const record = await recordScenario({
      coveredMappingIds: new Set(),
      events: [edited],
      mappings: [mapping],
    });
    expect(rowOfMapping(record, 1)).toMatchObject({
      cl: ["missed_edit"],
      kp: "update",
      lp: "none",
      x: "kit_only",
    });
    expect(record.summary).toMatchObject({
      "dry_run.checks.live.missed_edit": 1,
      "dry_run.read_mode": "targeted",
    });
  });

  it("does not ask for a deletion while the source window is unverified", async () => {
    const record = await recordScenario({
      mappings: [mapping],
      remotes: [copyOf(mapping)],
      sources: [{ recordedAt: null, sourceCalendarId: sourceId, window: null }],
    });
    const row = rowOfMapping(record, 1);
    expect([row.lp, row.x]).toEqual(["none", "same"]);
    expect(row.cl).toBeUndefined();
    expect(row.ck).toBeUndefined();
  });

  it("sets two mappings in one slot aside and keeps the live evidence", async () => {
    const twin = mappingOf(original, 2, { syncEventId: uuidOf("event", 77) });
    const record = await recordScenario({
      events: [original],
      mappings: [mapping, twin],
      remotes: [copyOf(mapping), copyOf(twin)],
    });
    expect(rowOfMapping(record, 1)).toMatchObject({ kr: "duplicateIdentity", x: "set_aside" });
    expect(rowOfMapping(record, 2)).toMatchObject({ lp: "delete", x: "set_aside" });
    expect(record.summary["dry_run.labels.set_aside"]).toBe(2);
  });

  it("labels an edge of the requested window the same way on both sides", async () => {
    const endsAtTheStart = {
      ...original,
      endTime: requestedWindow.timeMin,
      startTime: new Date(requestedWindow.timeMin.getTime() - HOUR_MS),
    };
    const edge = mappingOf(endsAtTheStart, 1);
    const record = await recordScenario({ mappings: [edge], remotes: [copyOf(edge)] });
    expect(rowOfMapping(record, 1)).toMatchObject({ kp: "delete", lp: "delete", x: "same" });
  });
});
