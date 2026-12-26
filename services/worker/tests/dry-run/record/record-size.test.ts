import { describe, expect, it } from "vitest";
import type { LogFields, RowSeed, RunRecord } from "../../../src/dry-run/contract";
import { composeRunRecord } from "../../../src/dry-run/record";
import { composeParts } from "../../../src/dry-run/record/parts";
import type { PlannedKit } from "./record-fixture";
import {
  HOUR_MS,
  asOf,
  captureLiveRun,
  copyOf,
  encodedRowsOf,
  eventOf,
  finished,
  fingerprinter,
  mappedRunOf,
  mappingOf,
  recordOf,
  recordScenario,
  requestedWindow,
  rowsOf,
  uuidOf,
} from "./record-fixture";

const MAX_LINE_BYTES = 16 * 1024;
const ordinalsUpTo = (count: number): readonly number[] =>
  Array.from({ length: count }, (_unused, index) => index + 1);
const bytesOf = (line: LogFields): number => Buffer.byteLength(JSON.stringify(line));

const withDeletionsOf = (kit: PlannedKit, retired: PlannedKit): PlannedKit => ({
  ...kit,
  catalog: { ...kit.catalog, deletions: retired.catalog.deletions, updates: [] },
});

const expectRowTotalsToAddUp = ({ parts, summary }: RunRecord): void => {
  expect(encodedRowsOf(parts)).toHaveLength(summary["dry_run.rows_logged"] as number);
  expect(Number(summary["dry_run.rows_logged"]) + Number(summary["dry_run.rows_omitted"]))
    .toBe(summary["dry_run.rows_total"]);
};

describe("how a record is cut into lines", () => {
  it("puts every row in exactly one part and keeps their order", () => {
    const rows = ordinalsUpTo(700).map((ordinal) => JSON.stringify({ kr: "é".repeat(ordinal % 90), lp: ordinal }));
    const parts = finished(composeParts(
      { calendarId: "calendar1", runId: "run1", userId: "user1" },
      rows,
    ));
    expect(parts.length).toBeGreaterThan(1);
    expect(encodedRowsOf(parts)).toEqual(rows);
    expect(parts.map((part) => part["dry_run.part"])).toEqual(ordinalsUpTo(parts.length));
    expect(new Set(parts.map((part) => part["dry_run.parts_total"]))).toEqual(new Set([parts.length]));
    for (const part of parts) {
      expect(bytesOf(part)).toBeLessThanOrEqual(MAX_LINE_BYTES);
    }
  });

  it("logs at most 2,000 rows and says how many it left out", async () => {
    const record = await recordScenario({ events: ordinalsUpTo(2100).map((ordinal) => eventOf(ordinal)) });
    expect(record.summary).toMatchObject({
      "dry_run.complete": false,
      "dry_run.parts_total": record.parts.length,
      "dry_run.rows_logged": 2000,
      "dry_run.rows_omitted": 100,
      "dry_run.sum_ok": true,
    });
    expectRowTotalsToAddUp(record);
    for (const part of record.parts) {
      expect(bytesOf(part)).toBeLessThanOrEqual(MAX_LINE_BYTES);
    }
  });

  it("logs a sample of 20 unchanged rows and still calls the record complete", async () => {
    const events = ordinalsUpTo(50).map((ordinal) => eventOf(ordinal));
    const mappings = events.map((event, index) => mappingOf(event, index + 1));
    const record = await recordScenario({
      events,
      mappings,
      remotes: mappings.map((mapping) => copyOf(mapping)),
    });
    expect(record.summary).toMatchObject({
      "dry_run.complete": true,
      "dry_run.labels.same": 50,
      "dry_run.rows_logged": 20,
      "dry_run.rows_omitted": 30,
    });
    expectRowTotalsToAddUp(record);
  });

  it("keeps what live planned ahead of untouched rows when the kit refused", async () => {
    const events = ordinalsUpTo(2100).map((ordinal) => eventOf(ordinal));
    const mappings = events.slice(0, 1400).map((event, index) => mappingOf(event, index + 1));
    const record = await recordScenario(
      { events, mappings, remotes: mappings.map((mapping) => copyOf(mapping)) },
      () => ({ kind: "refused", reason: "duplicateIdentity" }),
    );
    expect(record.summary).toMatchObject({
      "dry_run.complete": true,
      "dry_run.labels.undecidable": 2100,
      "dry_run.rows_logged": 2000,
      "dry_run.rows_omitted": 100,
    });
    const planned = rowsOf(record).map((row) => row.lp ?? "none");
    expect(planned.slice(0, 700).every((action) => action === "create")).toBe(true);
    expect(planned.slice(700).every((action) => action === "none")).toBe(true);
    expectRowTotalsToAddUp(record);
  });

  it("puts unsafe deletions first, then other checks, other labels, agreed actions and the sample", async () => {
    const [steady, doomed, ignored, drifted, fresh] = ordinalsUpTo(5).map((ordinal) => eventOf(ordinal));
    if (!steady || !doomed || !ignored || !drifted || !fresh) {
      throw new Error("the fixture needs five events");
    }
    const mappings = [steady, doomed, ignored, drifted].map((event, index) => mappingOf(event, index + 1));
    const kits: PlannedKit[] = [];
    await recordScenario(
      { mappings: mappings.slice(1, 2), remotes: mappings.slice(1, 2).map((mapping) => copyOf(mapping)) },
      (kit) => {
        kits.push(kit);
        return kit;
      },
    );
    const record = await recordScenario({
      events: [steady, doomed, { ...ignored, summary: "edited" }, drifted, fresh],
      mappings,
      remotes: mappings.map((mapping, index) => {
        if (index === 3) {
          return copyOf(mapping, { editableContentHash: "other" });
        }
        return copyOf(mapping);
      }),
    }, (kit) => {
      const [retired] = kits;
      if (!retired) {
        throw new Error("no deletion was planned");
      }
      return withDeletionsOf(kit, retired);
    });
    expect(rowsOf(record).map(({ ck, ev, x: label }) => [ev, ck ?? [], label])).toEqual([
      [doomed.id, ["unsafe_delete"], "kit_only"],
      [ignored.id, ["missed_edit"], "live_only"],
      [drifted.id, [], "drift_only"],
      [fresh.id, [], "same"],
      [steady.id, [], "same"],
    ]);
  });

  it("keeps the summary within one line for many sources and withheld series", async () => {
    const record = await recordScenario({
      context: {
        eventReadDiagnostics: {
          candidateEventStateCount: 5000,
          emptyTimeRangeCount: 5000,
          excludedBySyncPolicyCount: 5000,
          invertedTimeRangeCount: 5000,
          materializedEventCount: 5000,
          missingSourceEventUidCount: 5000,
          outsideReconciliationWindowCount: 5000,
          overBudgetSourceEventStateIds: ordinalsUpTo(80).map((ordinal) => uuidOf("event", ordinal)),
          overBudgetSourceEventUids: [],
          syncableEventCount: 5000,
        },
      },
      events: [eventOf(1)],
      sources: ordinalsUpTo(150).map((ordinal) => ({
        recordedAt: new Date(asOf.getTime() - ordinal * HOUR_MS),
        sourceCalendarId: uuidOf("source", ordinal),
        window: requestedWindow,
      })),
    });
    expect(bytesOf(record.summary)).toBeLessThanOrEqual(MAX_LINE_BYTES);
    expect(record.summary["dry_run.sources_total"]).toBe(150);
    expect(record.summary["dry_run.sources_logged"])
      .toBe((record.summary["dry_run.sources"] as readonly string[]).length);
    expect(record.summary["dry_run.over_budget_event_state_ids"]).toHaveLength(50);
    expect(record.summary["dry_run.left_out.over_budget_series"]).toBe(80);
  });

  it("yields at least once per 500 rows", async () => {
    const capture = await captureLiveRun({
      events: ordinalsUpTo(3000).map((ordinal) => eventOf(ordinal)),
    });
    const mapped = mappedRunOf(capture);
    const rowsInSlice = new Set<RowSeed>();
    let largestSlice = 0;
    const watched = mapped.rows.map((row) => new Proxy(row, {
      get: (target, field: keyof RowSeed) => {
        rowsInSlice.add(target);
        largestSlice = Math.max(largestSlice, rowsInSlice.size);
        return target[field];
      },
    }));
    const work = composeRunRecord({
      asOf,
      capture,
      fingerprinter,
      kit: { kind: "refused", reason: "sizeLimit" },
      mapped: { ...mapped, rows: watched },
      timings: { longestSliceMs: 0, mapMs: 0, planMs: 0, queuedMs: 0 },
    });
    while (!work.next().done) {
      rowsInSlice.clear();
    }
    expect(largestSlice).toBeGreaterThan(0);
    expect(largestSlice).toBeLessThanOrEqual(500);
  });
});

describe("the plan digests", () => {
  const events = ordinalsUpTo(6).map((ordinal) => eventOf(ordinal));
  const mappings = events.slice(0, 4).map((event, index) => mappingOf(event, index + 1));
  const scenario = {
    events: events.slice(1).map((event) => ({ ...event, summary: "edited" })),
    mappings,
    remotes: mappings.map((mapping) => copyOf(mapping)),
  };

  it("do not depend on order", async () => {
    const capture = await captureLiveRun(scenario);
    if (!capture.decision) {
      throw new Error("the live run made no decision");
    }
    const forward = recordOf(capture).summary;
    const backward = recordOf(
      {
        ...capture,
        decision: { ...capture.decision, operations: capture.decision.operations.toReversed() },
      },
      (kit) => ({
        ...kit,
        catalog: {
          ...kit.catalog,
          creations: kit.catalog.creations.toReversed(),
          updates: kit.catalog.updates.toReversed(),
        },
      }),
    ).summary;
    expect(backward["dry_run.digest.live"]).toBe(forward["dry_run.digest.live"]);
    expect(backward["dry_run.digest.kit"]).toBe(forward["dry_run.digest.kit"]);
    expect(forward["dry_run.digest.live"]).toBe(forward["dry_run.digest.kit"]);
  });

  it("change with the plan", async () => {
    const record = await recordScenario(scenario, (kit) => ({
      ...kit,
      catalog: { ...kit.catalog, updates: kit.catalog.updates.slice(1) },
    }));
    expect(record.summary["dry_run.digest.live"]).not.toBe(record.summary["dry_run.digest.kit"]);
  });
});
