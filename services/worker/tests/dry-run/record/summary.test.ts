import { describe, expect, it } from "vitest";
import type { KitRun, RunCapture } from "../../../src/dry-run/contract";
import { composeRunRecord, composeStatusRecord } from "../../../src/dry-run/record";
import type { LabelEvidence } from "../../../src/dry-run/record/labels";
import { labelOf } from "../../../src/dry-run/record/labels";
import type { EncodedRow } from "./record-fixture";
import {
  HOUR_MS,
  asOf,
  captureLiveRun,
  copyOf,
  eventOf,
  finished,
  fingerprinter,
  mappedRunOf,
  mappingOf,
  recordOf,
  recordScenario,
  requestedWindow,
  rowsOf,
  sourceId,
  uuidOf,
} from "./record-fixture";

const DAY_MS = 24 * HOUR_MS;
const original = eventOf(1);
const mapping = mappingOf(original, 1);
const editedRun = {
  events: [{ ...original, summary: "edited" }, eventOf(2)],
  mappings: [mapping],
  remotes: [copyOf(mapping)],
};
const reservedKeys = new Set(["outcome", "status_code", "msg", "level", "time", "service"]);

const recordWithKit = (capture: RunCapture, kit: KitRun) =>
  finished(composeRunRecord({
    asOf,
    capture,
    fingerprinter,
    kit,
    mapped: mappedRunOf(capture),
    timings: { longestSliceMs: 1.234, mapMs: 2, planMs: 3, queuedMs: 4 },
  }));

const relabelled = (row: EncodedRow): string =>
  labelOf({
    kitAction: row.kp as LabelEvidence["kitAction"],
    kitCause: (row.kr ?? null) as string | null,
    kitPairedAnotherEvent: "ke" in row,
    kitPlansAnotherTime: "kt" in row,
    liveAction: row.lp as LabelEvidence["liveAction"],
    liveReasons: (row.lr ?? []) as LabelEvidence["liveReasons"],
    sourceChanged: "so" in row && "sb" in row && row.so !== row.sb,
  });

describe("the summary of a compared run", () => {
  it("holds the fields needed to judge the run", async () => {
    const { parts, summary } = await recordScenario(editedRun);
    expect(summary).toMatchObject({
      "calendar.id": uuidOf("destination", 1),
      "dry_run.aggregate_window.end": requestedWindow.timeMax.toISOString(),
      "dry_run.as_of": asOf.toISOString(),
      "dry_run.counts.foreign_remote": 0,
      "dry_run.counts.local_events": 2,
      "dry_run.counts.mappings": 1,
      "dry_run.counts.remote_events": 1,
      "dry_run.covered_mapping_count": 1,
      "dry_run.kit.create": 1,
      "dry_run.kit.update": 1,
      "dry_run.labels.same": 2,
      "dry_run.left_out.empty_time_range": 1,
      "dry_run.left_out.excluded_by_policy": 2,
      "dry_run.left_out.inverted_time_range": 3,
      "dry_run.left_out.missing_uid": 4,
      "dry_run.left_out.native_duplicates": 6,
      "dry_run.left_out.outside_window": 5,
      "dry_run.live.added": 1,
      "dry_run.live.flushed": true,
      "dry_run.live.planned_create": 1,
      "dry_run.live.planned_write": 1,
      "dry_run.live.updated": 1,
      "dry_run.parsing_tested": false,
      "dry_run.parts_total": 1,
      "dry_run.read_mode": "full",
      "dry_run.reads_tested": false,
      "dry_run.requested_window.start": requestedWindow.timeMin.toISOString(),
      "dry_run.rows_considered": 2,
      "dry_run.schema": 1,
      "dry_run.status": "compared",
      "dry_run.versions_tested": false,
      "dry_run.writes_tested": false,
      "job.id": "sync-user1-calendar",
      "operation.name": "sync-dry-run.summary",
      "operation.type": "internal",
      "provider.account_id": uuidOf("account", 1),
      "provider.name": "google",
      "sync.run_id": "f0000000-0000-4000-8000-000000000001",
      "user.id": "user1",
    });
    for (const line of [...parts, summary]) {
      expect(Object.keys(line).filter((key) => reservedKeys.has(key))).toEqual([]);
      expect(line["sync.run_id"]).toBe("f0000000-0000-4000-8000-000000000001");
    }
  });

  it("records the age of each source window without refusing it", async () => {
    const { summary } = await recordScenario({
      sources: [
        { recordedAt: new Date(asOf.getTime() - 3 * DAY_MS), sourceCalendarId: sourceId, window: requestedWindow },
        { recordedAt: new Date(asOf.getTime() - 15 * DAY_MS), sourceCalendarId: uuidOf("source", 2), window: requestedWindow },
        { recordedAt: null, sourceCalendarId: uuidOf("source", 3), window: null },
      ],
    });
    const sources = (summary["dry_run.sources"] as readonly string[]).map(
      (source) => JSON.parse(source) as Record<string, unknown>,
    );
    expect(sources).toMatchObject([
      { age: 3 * DAY_MS / 1000, would_be_stale: false, would_be_stale_if_polled: true },
      { age: 15 * DAY_MS / 1000, would_be_stale: true, would_be_stale_if_polled: true },
      { id: uuidOf("source", 3), would_be_stale: false },
    ]);
    expect(sources[2]?.age).toBeUndefined();
    expect(sources[2]?.refusal).toEqual(expect.any(String));
  });

  it("logs a refused source even when there are more sources than fit", async () => {
    const readable = Array.from({ length: 400 }, (_unused, index) => ({
      recordedAt: asOf,
      sourceCalendarId: uuidOf("source", index + 1),
      window: requestedWindow,
    }));
    const refusedId = uuidOf("source", 401);
    const { summary } = await recordScenario({
      sources: [...readable, { recordedAt: null, sourceCalendarId: refusedId, window: null }],
    });
    const logged = summary["dry_run.sources"] as readonly string[];

    expect(summary).toMatchObject({
      "dry_run.sources_logged": logged.length,
      "dry_run.sources_refused": 1,
      "dry_run.sources_total": 401,
    });
    expect(logged.length).toBeLessThan(401);
    expect(logged.at(-1)).toContain(refusedId);
  });

  it("lets a reader recompute every label from the row alone", async () => {
    const drifted = eventOf(3);
    const learned = eventOf(4);
    const mappings = [mapping, mappingOf(drifted, 3), mappingOf(learned, 4), mappingOf(eventOf(5), 5)];
    const { parts, summary } = await recordScenario({
      events: [
        ...editedRun.events,
        drifted,
        { ...learned, id: uuidOf("event", 904), isPrivate: true },
      ],
      mappings,
      remotes: mappings.map((held) => {
        if (held.syncEventId === drifted.id) {
          return copyOf(held, { editableContentHash: "other" });
        }
        return copyOf(held);
      }),
    });
    const rows = rowsOf({ parts, summary });
    expect(new Set(rows.map(({ x }) => x))).toEqual(new Set(["drift_only", "lost_edit", "same"]));
    expect(rows.map((row) => relabelled(row))).toEqual(rows.map(({ x }) => x));
  });
});

describe("a run the kit could not plan", () => {
  it.each<[KitRun, string, string]>([
    [{ kind: "refused", reason: "mirrorClaimedTwice" }, "kit_refused", "mirrorClaimedTwice"],
    [{ errorName: "RangeError", kind: "failed" }, "kit_failed", "RangeError"],
  ])("keeps the live evidence for %j", async (kit, status, detail) => {
    const record = recordWithKit(await captureLiveRun(editedRun), kit);
    expect(record.summary).toMatchObject({
      "dry_run.labels.undecidable": 2,
      "dry_run.live.planned_write": 1,
      "dry_run.status": status,
      "dry_run.status_detail": detail,
      "dry_run.sum_ok": true,
    });
    expect(Object.keys(record.summary).filter((key) => key.startsWith("dry_run.kit"))).toEqual([]);
    expect(Object.keys(record.summary).filter((key) => key.startsWith("dry_run.checks.kit"))).toEqual([]);
    expect(rowsOf(record)).toMatchObject([
      { kp: "none", kr: status, lf: "done", x: "undecidable" },
      { kp: "none", kr: status, lf: "done", x: "undecidable" },
    ]);
  });
});

describe("a run without a comparison", () => {
  const capture = {
    calendarId: uuidOf("destination", 1),
    jobId: "job1",
    runId: uuidOf("event", 1),
    skipReason: null,
    userId: "user1",
  };

  it("names the status, the detail and the run", () => {
    expect(composeStatusRecord({ capture, detail: "rows", status: "skipped_size" })).toEqual({
      parts: [],
      summary: {
        "calendar.id": capture.calendarId,
        "dry_run.schema": 1,
        "dry_run.status": "skipped_size",
        "dry_run.status_detail": "rows",
        "job.id": "job1",
        "operation.name": "sync-dry-run.summary",
        "operation.type": "internal",
        "sync.run_id": capture.runId,
        "user.id": "user1",
      },
    });
  });

  it("falls back to the reason live skipped the run", () => {
    const { summary } = composeStatusRecord({
      capture: { ...capture, skipReason: "destination_not_pushable" },
      detail: null,
      status: "live_skipped",
    });
    expect(summary["dry_run.status_detail"]).toBe("destination_not_pushable");
  });

  it("says why live reached no decision when it is asked to compose one anyway", async () => {
    const live = await captureLiveRun(editedRun);
    const mapped = mappedRunOf(live);
    const statusOf = (changes: Partial<RunCapture>): unknown =>
      finished(composeRunRecord({
        asOf,
        capture: { ...live, decision: null, ...changes },
        fingerprinter,
        kit: { kind: "refused", reason: "unused" },
        mapped,
        timings: { longestSliceMs: 0, mapMs: 0, planMs: 0, queuedMs: 0 },
      })).summary["dry_run.status"];
    expect(statusOf({ finish: { errorName: null, superseded: true, syncEvent: null } })).toBe("live_superseded");
    expect(statusOf({ finish: { errorName: "TypeError", superseded: false, syncEvent: null } }))
      .toBe("live_read_failed");
    expect(statusOf({ skipReason: "destination_backoff" })).toBe("live_skipped");
    expect(recordOf(live).summary["dry_run.status"]).toBe("compared");
  });
});
