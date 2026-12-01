import { describe, expect, it, vi } from "vitest";
import { createTelemetryIdentifiers } from "@keeper.sh/calendar";
import type { DestinationRunRecord, RemoteEvent } from "@keeper.sh/calendar";
import { withSpan } from "@keeper.sh/otelemetry/tracing";
import {
  captureSpans,
  emittedAttributes,
  findForbiddenAttributes,
} from "@keeper.sh/otelemetry/testing";
import type { ReadableSpan } from "@keeper.sh/otelemetry/testing";
import type { MappedSource } from "../../src/telemetry/mapping-context";
import { WRITE_EVENTS_PER_SPAN } from "../../src/telemetry/destination-run";

const mappedSources: MappedSource[] = [
  {
    accountId: "account-work",
    calendarId: "source-work",
    directionPair: true,
    kind: "writable",
    mappingId: "mapping-work",
    provider: "outlook",
  },
  {
    accountId: "account-feed",
    calendarId: "source-feed",
    directionPair: false,
    kind: "feed",
    mappingId: null,
    provider: "ical",
  },
];

vi.mock("../../src/telemetry/mapping-context", () => ({
  readMappedSources: () => Promise.resolve(mappedSources),
}));

const { recordDestinationRead, recordDestinationRun } = await import(
  "../../src/telemetry/record-destination-run"
);

const PRIVATE_CANARIES = [
  "Quarterly review with Dana",
  "dana@example.com",
  "https://calendar.example.com/feed.ics",
  "Dana's Work Calendar",
  "AAMkAGI2provider-event-id",
  "native-invite-uid@example.com",
  "mirror-uid-created-1",
];

const FORBIDDEN_KEY_FRAGMENTS = ["title", "summary", "attendee", "attendees", "email", "name", "url"];

const identifiers = createTelemetryIdentifiers("test-telemetry-secret-with-enough-length");
const hash = identifiers.forUser("user-1");

const createdWrites = Array.from({ length: WRITE_EVENTS_PER_SPAN + 5 }, (_value, index) => ({
  destinationUid: `mirror-uid-created-${String(index)}`,
  echoDiffFields: ["location" as const],
  mirrorOf: `event-state-${String(index)}`,
  operation: "create" as const,
  sourceCalendarId: "source-work",
}));

const run: DestinationRunRecord = {
  staleReasonsBySource: new Map([["source-work", { location: 30, remote_missing: 2 }]]),
  touchedMappingIds: new Set(["mapping-row-2"]),
  writes: [
    ...createdWrites,
    {
      destinationUid: "mirror-uid-updated",
      echoDiffFields: [],
      mirrorOf: "event-state-updated",
      operation: "update",
      sourceCalendarId: "source-feed",
    },
    {
      destinationUid: "mirror-uid-deleted",
      echoDiffFields: [],
      mirrorOf: "event-state-deleted",
      operation: "delete",
      sourceCalendarId: "source-work",
    },
    {
      destinationUid: "orphan-uid",
      echoDiffFields: [],
      mirrorOf: null,
      operation: "delete",
      sourceCalendarId: null,
    },
  ],
};

const remoteEvents: RemoteEvent[] = [
  {
    deleteId: "AAMkAGI2provider-event-id",
    endTime: new Date("2027-03-15T10:00:00Z"),
    isKeeperEvent: false,
    startTime: new Date("2027-03-15T09:00:00Z"),
    uid: "native-invite-uid@example.com",
  },
  {
    deleteId: "mirror-delete-id",
    endTime: new Date("2027-03-15T10:00:00Z"),
    isKeeperEvent: true,
    startTime: new Date("2027-03-15T09:00:00Z"),
    uid: "mirror-uid-created-1",
  },
];

const runFakeSync = (): Promise<void> =>
  withSpan("destination sync", {}, async () => {
    recordDestinationRead(remoteEvents, "window", hash);
    await recordDestinationRun({
      database: {} as never,
      destination: { accountId: "account-personal", calendarId: "destination-personal", provider: "google" },
      excludedBySource: { "source-work": 3 },
      existingMappings: [
        { id: "mapping-row-1", sourceCalendarId: "source-work" },
        { id: "mapping-row-2", sourceCalendarId: "source-work" },
        { id: "mapping-row-3", sourceCalendarId: "source-feed" },
      ],
      hashIdentifier: hash,
      localEvents: [
        { calendarId: "source-work", eventStateId: "series", id: "series:occurrence-1" },
        { calendarId: "source-work", eventStateId: "series", id: "series:occurrence-2" },
        { calendarId: "source-work", eventStateId: "single", id: "single" },
        { calendarId: "source-feed", eventStateId: "feed-event", id: "feed-event" },
      ],
      outcome: "throttled",
      readBackoff: () => Promise.resolve({
        failureCount: 3,
        nextAttemptAt: new Date("2026-12-01T12:00:00.000Z"),
      }),
      run,
      sourceCalendarIds: ["source-work", "source-feed"],
      startTime: Date.now() - 500,
      userId: "user-1",
    });
  });

const spanFor = (spans: ReadableSpan[], sourceCalendarId: string): ReadableSpan => {
  const span = spans.find((candidate) => candidate.attributes["keeper.source.calendar.id"] === sourceCalendarId);
  if (!span) {
    throw new Error(`no mapping span for ${sourceCalendarId}`);
  }
  return span;
};

describe("mapping run spans", () => {
  it("records one span per mapping with its counts, stale reasons and backoff", async () => {
    const spans = await captureSpans(runFakeSync);
    const work = spanFor(spans, "source-work");

    expect(spans.filter((span) => span.name === "mapping sync")).toHaveLength(2);
    expect(work.attributes).toEqual({
      "keeper.calendar.backoff_until": "2026-12-01T12:00:00.000Z",
      "keeper.calendar.failure_count": 3,
      "keeper.dest.calendar.id": "destination-personal",
      "keeper.dest.provider": "google",
      "keeper.mapping.direction_pair": true,
      "keeper.mapping.id": "mapping-work",
      "keeper.mapping.inherited": false,
      "keeper.run.created": WRITE_EVENTS_PER_SPAN + 5,
      "keeper.run.deleted": 1,
      "keeper.run.instances_expanded": 2,
      "keeper.run.outcome": "throttled",
      "keeper.run.skipped_filtered": 3,
      "keeper.run.source_events": 3,
      "keeper.run.stale_reasons.location": 30,
      "keeper.run.stale_reasons.remote_missing": 2,
      "keeper.run.unchanged": 1,
      "keeper.run.updated": 0,
      "keeper.run.write_events_dropped": 6,
      "keeper.source.calendar.id": "source-work",
      "keeper.source.kind": "writable",
      "keeper.source.provider": "outlook",
      "keeper.user.id": "user-1",
    });
    expect(work.events).toHaveLength(WRITE_EVENTS_PER_SPAN);
    expect(work.events[0]?.attributes).toEqual({
      "keeper.write.echo_diff_fields": ["location"],
      "keeper.write.mirror_of": "event-state-0",
      "keeper.write.op": "create",
      "keeper.write.uid_hash": hash("mirror-uid-created-0"),
    });
  });

  it("marks inherited mappings and counts their own writes", async () => {
    const feed = spanFor(await captureSpans(runFakeSync), "source-feed");

    expect(feed.attributes).toMatchObject({
      "keeper.mapping.inherited": true,
      "keeper.run.created": 0,
      "keeper.run.source_events": 1,
      "keeper.run.unchanged": 1,
      "keeper.run.updated": 1,
      "keeper.source.kind": "feed",
    });
    expect(feed.attributes["keeper.mapping.id"]).toBeUndefined();
  });

  it("puts the destination read digest and unattributed deletes on the destination span", async () => {
    const spans = await captureSpans(runFakeSync);
    const destination = spans.find((span) => span.name === "destination sync");

    expect(destination?.attributes).toMatchObject({
      "keeper.read.events": 1,
      "keeper.read.own_detected": 1,
      "keeper.read.scope": "window",
      "keeper.read.uid_hash_sample": [hash("native-invite-uid@example.com")],
      "keeper.run.mappings": 2,
      "keeper.run.outcome": "throttled",
      "keeper.run.unattributed_deleted": 1,
    });
    expect(destination?.events.map((event) => event.attributes?.["keeper.write.uid_hash"]))
      .toEqual([hash("orphan-uid")]);
  });

  it("never emits user content, people, links or raw provider identifiers", async () => {
    expect(findForbiddenAttributes(emittedAttributes(await captureSpans(runFakeSync)), {
      forbiddenKeyFragments: FORBIDDEN_KEY_FRAGMENTS,
      forbiddenValues: PRIVATE_CANARIES,
    })).toEqual([]);
  });
});
