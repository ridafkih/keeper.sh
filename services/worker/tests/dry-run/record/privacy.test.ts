import type { DeleteResult, PushResult } from "@keeper.sh/calendar";
import { describe, expect, it } from "vitest";
import { loggedFieldFor } from "../../../../../packages/otelemetry/src/tracing/logged-text";
import type { RunCapture } from "../../../src/dry-run/contract";
import { composeStatusRecord, createFingerprinter } from "../../../src/dry-run/record";
import {
  captureLiveRun,
  copyOf,
  eventOf,
  mappingOf,
  recordOf,
  rowsOf,
  uuidOf,
} from "./record-fixture";

const canary = (field: string): string => `canary ${field}`;
const token = "canary-bearer/ya29.a0AfH6SM~secret";
const email = "canary.person@example.com";
const feedUrl = "https://calendar.example.com/canary-private-feed/basic.ics?token=canary";

const secretive = (ordinal: number) => ({
  ...eventOf(ordinal),
  calendarName: canary("calendar name"),
  calendarUrl: feedUrl,
  description: `${canary("description")} ${email} ${token}`,
  location: canary("location"),
  meetingLink: "https://meet.example.com/canary-room",
  sourceEventUid: `canary-source-uid-${ordinal}@example.com`,
  summary: canary("title"),
});

const refusal = {
  error: `${canary("provider error")} ${email} ${feedUrl} ${token}`,
  errorType: canary("error type"),
  reason: canary(`reason ${email}`),
  statusCode: 400,
  success: false,
};

const secretRun = async (): Promise<RunCapture> => {
  const [edited, failing] = [secretive(1), secretive(2)];
  const held = [edited, failing].map((event, position) =>
    mappingOf(event, position + 1, {
      deleteIdentifier: `https://dav.example.com/canary-delete-${position}.ics`,
      destinationEventUid: `canary-uid-${position}@example.com`,
    }));
  const oddIdentity = { ...secretive(3), eventStateId: canary("state id"), id: canary("event id") };
  const capture = await captureLiveRun({
    context: {
      destination: {
        accountId: canary("account"),
        calendarId: uuidOf("destination", 1),
        provider: "google",
        userId: email,
      },
      eventReadDiagnostics: {
        candidateEventStateCount: 1,
        emptyTimeRangeCount: 0,
        excludedBySyncPolicyCount: 0,
        invertedTimeRangeCount: 0,
        materializedEventCount: 1,
        missingSourceEventUidCount: 0,
        outsideReconciliationWindowCount: 0,
        overBudgetSourceEventStateIds: [canary("over budget")],
        overBudgetSourceEventUids: ["canary-series@example.com"],
        syncableEventCount: 1,
      },
    },
    events: [{ ...edited, summary: canary("edited title") }, failing, oddIdentity],
    mappings: held,
    provider: {
      deleteEvents: (ids) => Promise.resolve(ids.map((): DeleteResult => refusal)),
      pushEvents: (events) => Promise.resolve(events.map((): PushResult => refusal)),
      updateEvents: (updates) => Promise.resolve(updates.map((): PushResult => refusal)),
    },
    remotes: [
      ...held.map((mapping) => copyOf(mapping, { editableContentHash: canary("content") })),
      copyOf(mappingOf(eventOf(9), 9), {
        deleteId: "canary-unclaimed-delete",
        uid: "canary-unclaimed@example.com",
      }),
    ],
  });
  return {
    ...capture,
    finish: {
      errorName: canary("error class"),
      superseded: false,
      syncEvent: {
        ...capture.finish?.syncEvent,
        "error.message": canary("message"),
        "events.added": canary("count"),
        operation_errors: [canary("operation error")],
        outcome: canary("outcome"),
        over_budget_series_uids: ["canary-series"],
      },
    },
    jobId: `sync ${email}`,
    userId: email,
  };
};

const refusedWith = async (changes: Partial<PushResult>, id = uuidOf("event", 1)) => {
  const capture = await captureLiveRun({
    events: [{ ...eventOf(1), id }],
    provider: {
      pushEvents: (events) =>
        Promise.resolve(events.map((): PushResult => ({ statusCode: 400, success: false, ...changes }))),
    },
  });
  return { rows: rowsOf(recordOf(capture)) };
};

describe("what a record may contain", () => {
  it("never holds event text, addresses, links, uids, tokens or provider errors", async () => {
    const record = recordOf(await secretRun());
    expect(rowsOf(record)).toHaveLength(4);
    expect(rowsOf(record).flatMap(({ ls }) => (ls ?? []) as unknown[])).not.toEqual([]);

    const raw = JSON.stringify([record.parts, record.summary]);
    const logged = JSON.stringify([record.parts, record.summary].map((value) => loggedFieldFor(value)));
    expect(raw).not.toMatch(/canary|example\.com|@|https?:/iu);
    expect(logged).toBe(raw);
  });

  it("replaces provider reasons and error classes it does not recognise", async () => {
    const record = recordOf(await secretRun());
    const reasons = rowsOf(record)
      .flatMap(({ ls }) => (ls ?? []) as [string, boolean, number, string][])
      .map((step) => step[3]);
    expect(new Set(reasons)).toEqual(new Set(["unlisted"]));
    expect(record.summary).toMatchObject({
      "dry_run.live.error_name": "unlisted",
      "dry_run.live.outcome": "unlisted",
      "job.id": "unlisted",
      "user.id": "unlisted",
    });
    expect(record.summary["dry_run.live.added"]).toBeUndefined();
  });

  it.each([
    ["an element a calendar server made up", "ProjectNightingaleMerger", "unlisted"],
    ["a CalDAV precondition", "no-uid-conflict", "no-uid-conflict"],
    ["a refused time zone", "valid-timezone", "valid-timezone"],
    ["a Google reason", "quotaExceeded", "quotaExceeded"],
  ])("treats %s as provider text unless it is a known reason", async (_name, reason, logged) => {
    const { rows } = await refusedWith({ reason });
    expect(rows[0]?.ls).toEqual([["add", false, 400, logged]]);
  });

  it("hashes an occurrence id, which is an unkeyed hash of the source uid", async () => {
    const occurrenceId = `recurrence-${"5f".repeat(32)}`;
    const { rows } = await refusedWith({}, occurrenceId);
    expect(rows[0]?.ev).toMatch(/^[0-9a-f]{32}$/u);
    expect(JSON.stringify(rows)).not.toContain("5f5f5f5f");
  });

  it.each([
    ["words with spaces", `${canary("detail")} ${email}`],
    ["a bare identifier", "a1b2c3d4e5f6"],
  ])("replaces a status detail made of %s", (_name, detail) => {
    const { summary } = composeStatusRecord({
      capture: {
        calendarId: uuidOf("destination", 1),
        jobId: "job1",
        runId: uuidOf("event", 1),
        skipReason: null,
        userId: "user1",
      },
      detail,
      status: "live_read_failed",
    });
    expect(summary["dry_run.status_detail"]).toBe("unlisted");
  });

  it("keys each fingerprint by its domain and by the encryption key", () => {
    const first = createFingerprinter("one");
    expect(first.of("uid", "value")).toMatch(/^[0-9a-f]{32}$/u);
    expect(first.of("uid", "value")).toBe(createFingerprinter("one").of("uid", "value"));
    expect(first.of("uid", "value")).not.toBe(first.of("delete_id", "value"));
    expect(first.of("uid", "value")).not.toBe(createFingerprinter("two").of("uid", "value"));
  });
});
