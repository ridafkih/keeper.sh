import { describe, expect, it } from "vitest";
import { captureSpans, emittedAttributes } from "@keeper.sh/otelemetry/testing";
import { ingestSource } from "../../../src/core/sync-engine/ingest";
import { createTelemetryIdentifiers } from "../../../src/core/telemetry/identifier-hasher";
import { createSourceReadTelemetry } from "../../../src/core/telemetry/source-read-telemetry";
import type { SourceEvent } from "../../../src/core/types";
import { findLeaks } from "./privacy-canaries";

const identifiers = createTelemetryIdentifiers("test-telemetry-secret-with-enough-length");
const hash = identifiers.forUser("user-1");

const privateContent = {
  description: "Agenda: confidential numbers https://meet.example.com/abc-defg-hij dana@example.com",
  location: "Board room 4, 100 Main St",
  title: "Quarterly review with Dana",
};

const sourceEvents: SourceEvent[] = [
  {
    ...privateContent,
    endTime: new Date("2026-03-02T10:00:00Z"),
    recurrenceRule: { frequency: "WEEKLY" },
    sourceEventId: "provider-event-id-7f3a",
    startTime: new Date("2026-03-02T09:00:00Z"),
    uid: "raw-ical-uid-1@example.com",
  },
  {
    ...privateContent,
    endTime: new Date("2026-03-09T11:00:00Z"),
    recurrenceId: new Date("2026-03-09T09:00:00Z"),
    startTime: new Date("2026-03-09T10:00:00Z"),
    uid: "raw-ical-uid-1@example.com",
  },
  {
    ...privateContent,
    endTime: new Date("2026-03-03T10:00:00Z"),
    startTime: new Date("2026-03-03T09:00:00Z"),
    uid: "raw-ical-uid-2@example.com",
  },
];

describe("source read span", () => {
  const ingest = () => ingestSource({
    calendarId: "source-cal-1",
    fetchEvents: () => Promise.resolve({
      events: sourceEvents,
      selfAuthoredEventCount: 4,
      selfAuthoredMethod: "uid_suffix_or_category",
      syncWindow: {
        timeMax: new Date("2026-06-01T00:00:00Z"),
        timeMin: new Date("2026-01-01T00:00:00Z"),
      },
    }),
    flush: () => Promise.resolve(),
    readExistingEvents: () => Promise.resolve([]),
    telemetry: createSourceReadTelemetry(identifiers, {
      provider: "google",
      userId: "user-1",
    }),
  });

  it("describes the read with counts and hashed uids", async () => {
    const [span] = await captureSpans(ingest);
    expect(span?.name).toBe("source read");
    expect(span?.attributes).toMatchObject({
      "keeper.read.events": 3,
      "keeper.read.instances_expanded": 1,
      "keeper.read.own_detected": 4,
      "keeper.read.own_method": "uid_suffix_or_category",
      "keeper.read.recurring_masters": 1,
      "keeper.read.unique_uids": 2,
      "keeper.source.calendar.id": "source-cal-1",
      "keeper.source.provider": "google",
      "keeper.user.id": "user-1",
    });
    expect(span?.attributes["keeper.read.uid_hash_sample"]).toEqual(
      [hash("raw-ical-uid-1@example.com"), hash("raw-ical-uid-2@example.com")].toSorted(),
    );
    expect(span?.attributes["keeper.read.uid_set_digest"]).toMatch(/^mh64:/);
  });

  it("never emits event content, people, links or raw provider identifiers", async () => {
    expect(findLeaks(emittedAttributes(await captureSpans(ingest)))).toEqual([]);
  });

  it("opens no span when the caller gives no telemetry", async () => {
    const spans = await captureSpans(() => ingestSource({
      calendarId: "source-cal-1",
      fetchEvents: () => Promise.resolve({ events: [] }),
      flush: () => Promise.resolve(),
      readExistingEvents: () => Promise.resolve([]),
    }));

    expect(spans).toEqual([]);
  });
});
