import { createEditableEventContentHash, createSyncEventContentHash } from "@keeper.sh/calendar";
import { describe, expect, test } from "vitest";
import {
  aCopyOf,
  aMappingOf,
  anEvent,
  aSource,
  asOf,
  captureOf,
  drained,
  kitCatalogOf,
  mapped,
  mappedRunOf,
  outcomeOf,
  requestedWindow,
  rowOf,
} from "./run-fixture";
import { mapRunCapture } from "../../../src/dry-run/input";

const early = {
  timeMax: new Date("2026-07-15T00:00:00.000Z"),
  timeMin: new Date("2026-06-20T00:00:00.000Z"),
};

describe("source events", () => {
  test("are kept only inside their own source window", () => {
    const inside = anEvent("inside");
    const outside = anEvent("outside", {
      endTime: new Date("2026-08-01T10:00:00.000Z"),
      startTime: new Date("2026-08-01T09:00:00.000Z"),
    });
    const unverified = anEvent("unverified", { calendarId: "source-2" });
    const run = mapped({
      events: [inside, outside, unverified],
      sources: [aSource("source-1", { window: early }), aSource("source-2", { window: null })],
    });
    expect(run.input.storedSourceEvents.map((stored) => stored.id.value)).toEqual(["inside"]);
    expect(rowOf(run, "event:outside").facts.has("in_source")).toBe(false);
    expect(rowOf(run, "event:unverified").facts.has("source_verified")).toBe(false);
  });

  test("carry the live id, series uid, content hash and an outranking revision", () => {
    const event = anEvent("one");
    const { eventStateId: _dropped, ...stateless } = anEvent("two", {
      endTime: new Date("2026-07-02T10:00:00.000Z"),
      startTime: new Date("2026-07-02T09:00:00.000Z"),
    });
    const { input } = mapped({ events: [event, stateless], mappings: [aMappingOf(event)] });
    const [stored, other] = input.storedSourceEvents;
    expect(stored).toMatchObject({
      fingerprint: { value: createSyncEventContentHash(event) },
      id: { value: "one" },
      provenance: { kind: "foreign" },
      recurring: false,
      revision: 1,
      time: {
        end: { value: "2026-07-01T10:00:00.000Z" },
        kind: "timed",
        start: { value: "2026-07-01T09:00:00.000Z" },
        zone: null,
      },
      uid: { value: "state-one" },
      version: { value: "unversioned" },
    });
    expect(other?.uid.value).toBe("two");
    expect(input.mirrors[0]?.sourceRevision).toBe(0);
  });

  test("fold availability to what the destination can hold", () => {
    const event = anEvent("away", { availability: "workingElsewhere" });
    const availabilityFor = (provider: string): unknown => {
      const run = mapped({ events: [event], provider });
      return {
        canonical: run.input.storedSourceEvents[0]?.canonical,
        substitutions: run.substitutions,
      };
    };
    expect(availabilityFor("outlook")).toMatchObject({
      canonical: { content: { availability: "workingElsewhere" } },
    });
    expect(availabilityFor("icloud")).toMatchObject({
      canonical: { content: { availability: "busy" } },
      substitutions: expect.arrayContaining(["availability_folded_to_destination"]),
    });
    expect(availabilityFor("google")).toMatchObject({
      canonical: { content: { availability: "busy" } },
      substitutions: expect.arrayContaining(["working_elsewhere_planned_for_google"]),
    });
  });
});

describe("mirrors", () => {
  test("take their uid from the event, then the event state, then the mapping", () => {
    const event = anEvent("live", { eventStateId: "current-state" });
    const { input } = mapped({
      events: [event],
      mappings: [
        aMappingOf(event, { eventStateId: "old-state" }),
        aMappingOf(anEvent("gone")),
        aMappingOf(anEvent("ownerless"), { eventStateId: null }),
      ],
    });
    expect(input.mirrors.map((mirror) => mirror.sourceIdentity.uid.value)).toEqual([
      "current-state",
      "state-gone",
      "mapping:ownerless",
    ]);
  });

  test("carry slot, baseline, copy id, copy uid and a constant precondition", () => {
    const event = anEvent("one");
    const mapping = aMappingOf(event, { syncEventHash: null });
    const { input } = mapped({ events: [event], mappings: [mapping] });
    expect(input.mirrors[0]).toMatchObject({
      destination: { deleteHandle: { value: "delete-one" }, id: { value: "m-one" } },
      destinationUid: { value: "uid-one" },
      mirroredRecurring: false,
      precondition: { kind: "matchesVersion", version: { value: "unversioned" } },
      sourceFingerprint: { value: { value: "never-recorded" } },
      sourceIdentity: {
        end: { value: "2026-07-01T10:00:00.000Z" },
        kind: "slot",
        start: { value: "2026-07-01T09:00:00.000Z" },
      },
      sourceRemoteId: { value: "one" },
    });
  });

  test("without a configured source are declared unlinked", () => {
    const { input } = mapped({
      mappings: [
        aMappingOf(anEvent("no-source"), { eventStateId: null, sourceCalendarId: null }),
        aMappingOf(anEvent("removed-source"), { sourceCalendarId: "removed" }),
        aMappingOf(anEvent("linked")),
      ],
    });
    expect(input.mirrors.map((mirror) => mirror.destination.id.value)).toEqual(["m-linked"]);
    expect(
      input.retirement?.unlinkedMirrors.map((mirror) => mirror.destination.id.value),
    ).toEqual(["m-no-source", "m-removed-source"]);
  });
});

describe("destination copies", () => {
  test("a matched copy takes the mapping id and an unclaimed one an in-memory id", () => {
    const event = anEvent("one");
    const mapping = aMappingOf(event);
    const stray = aCopyOf(mapping, event, { deleteId: "stray", uid: "stray" });
    const foreign = aCopyOf(mapping, event, {
      deleteId: "foreign",
      isKeeperEvent: false,
      uid: "foreign",
    });
    const run = mapped({
      events: [event],
      mappings: [mapping],
      remotes: [aCopyOf(mapping, event), foreign, stray],
    });
    expect(run.input.destinationListing.events).toMatchObject([
      { id: { value: "m-one" }, provenance: { kind: "ours" }, uid: { value: "uid-one" } },
      { id: { value: "copy:2" }, provenance: { kind: "ours" }, uid: { value: "stray" } },
    ]);
    expect(run.foreignRemoteCount).toBe(1);
    expect(run.rows.map((row) => row.key)).toEqual(["mapping:m-one", "copy:2"]);
  });

  test("a claimed copy the provider does not tag as ours keeps foreign provenance", () => {
    const event = anEvent("one");
    const mapping = aMappingOf(event);
    const { input } = mapped({
      events: [event],
      mappings: [mapping],
      remotes: [aCopyOf(mapping, event, { isKeeperEvent: false })],
    });
    expect(input.destinationListing.events?.[0]?.provenance).toEqual({ kind: "foreign" });
  });

  test("record how the copy was matched", () => {
    const event = anEvent("one");
    const exact = aMappingOf(event);
    const legacy = aMappingOf(event, { deleteIdentifier: "uid-one" });
    const learned = aCopyOf(legacy, event, { deleteId: "learned" });
    const factsFor = (run: ReturnType<typeof mapped>) => rowOf(run, "mapping:m-one").facts;
    const exactRun = mapped({
      events: [event],
      mappings: [exact],
      remotes: [aCopyOf(exact, event)],
    });
    const legacyRun = mapped({ events: [event], mappings: [legacy], remotes: [learned] });
    expect(factsFor(exactRun).has("match_exact")).toBe(true);
    expect(factsFor(exactRun).has("match_legacy_uid")).toBe(false);
    expect(factsFor(legacyRun).has("match_legacy_uid")).toBe(true);
    expect(legacyRun.input.destinationListing.events?.[0]?.deleteHandle.value).toBe("learned");
  });

  test("a full read is a snapshot of the requested window", () => {
    const { input } = mapped({});
    expect(input.destinationListing.kind).toBe("snapshot");
    expect(input.destinationListing.coverage?.covered).toEqual(input.mirrorWindow);
    expect(input.destinationRead).toEqual({ kind: "wholeWindow" });
  });

  test("a targeted read is partial and names the covered mappings", () => {
    const covered = aMappingOf(anEvent("covered"));
    const run = mapped({
      coveredMappingIds: new Set(["m-covered"]),
      mappings: [covered, aMappingOf(anEvent("uncovered"))],
    });
    expect(run.input.destinationListing.kind).toBe("partial");
    expect(run.input.destinationRead).toEqual({
      ids: new Set(["m-covered"]),
      kind: "namedMirrors",
    });
    expect(rowOf(run, "mapping:m-covered").facts.has("copy_covered")).toBe(true);
    expect(rowOf(run, "mapping:m-uncovered").facts.has("copy_covered")).toBe(false);
  });
});

describe("source coverage", () => {
  test("is the narrowed window split at the moment of the local read", () => {
    const { input, options } = mapped({ sources: [aSource("source-1")] });
    expect(input.storedCoverage[0]).toMatchObject({
      futureRange: { end: input.mirrorWindow.end, start: { value: asOf.toISOString() } },
      historicRange: { end: { value: asOf.toISOString() }, start: input.mirrorWindow.start },
      ingestWindowEnd: input.mirrorWindow.end,
      ingestWindowRecordedAt: { value: "2026-06-15T11:00:00.000Z" },
      ingestWindowStart: input.mirrorWindow.start,
    });
    expect(options).toMatchObject({
      asOf: { value: asOf.toISOString() },
      coverageRule: "perSource",
      explainWrites: true,
      withheldRule: "shieldNamedUids",
    });
  });

  test("clamps the split into a window that starts later", () => {
    const { input } = mapped({ sources: [aSource("source-1", { window: early })] });
    expect(input.storedCoverage[0]?.historicRange).toEqual({
      end: { kind: "instant", value: early.timeMin.toISOString() },
      start: { kind: "instant", value: early.timeMin.toISOString() },
    });
    expect(kitCatalogOf(mapped({ sources: [aSource("source-1", { window: early })] })).coverage)
      .toMatchObject([{ kind: "proven" }]);
  });

  test("never refuses for age, and says so when the recording time was adjusted", () => {
    const old = mapped({
      sources: [aSource("source-1", { recordedAt: new Date("2001-01-01T00:00:00.000Z") })],
    });
    const ahead = mapped({
      sources: [aSource("source-1", { recordedAt: new Date("2026-06-15T12:00:01.000Z") })],
    });
    const absent = mapped({ sources: [aSource("source-1", { recordedAt: null })] });
    for (const run of [old, ahead, absent]) {
      expect(kitCatalogOf(run).coverage[0]?.kind).toBe("proven");
    }
    expect(old.substitutions).not.toContain("coverage_recorded_at_clamped");
    expect(ahead.substitutions).toContain("coverage_recorded_at_clamped");
    expect(absent.substitutions).toContain("coverage_recorded_at_assumed");
  });

  test("an unverified source is unproven and stops nobody else", () => {
    const run = mapped({
      authoritativeWindow: null,
      sources: [aSource("source-1"), aSource("source-2", { window: null })],
    });
    expect(kitCatalogOf(run).coverage.map((verdict) => verdict.kind)).toEqual([
      "proven",
      "unproven",
    ]);
    expect(run.input.retirement?.unclaimedCopyCoverage).toBeNull();
  });

  test("unclaimed copies are judged against the aggregate window", () => {
    const { input } = mapped({ authoritativeWindow: early });
    expect(input.retirement?.unclaimedCopyCoverage).toEqual({
      end: { kind: "instant", value: early.timeMax.toISOString() },
      start: { kind: "instant", value: early.timeMin.toISOString() },
    });
  });
});

describe("withheld series", () => {
  test("are named once per series and every other counter stays zero", () => {
    const first = aMappingOf(anEvent("first", { eventStateId: "series" }));
    const second = aMappingOf(
      anEvent("second", {
        endTime: new Date("2026-07-02T10:00:00.000Z"),
        eventStateId: "series",
        startTime: new Date("2026-07-02T09:00:00.000Z"),
      }),
    );
    const run = mapped({ mappings: [first, second], withheldStateIds: ["series", "unmapped"] });
    expect(run.input.completeness.withheld).toMatchObject([
      { event: { id: null, reason: "recurrenceBudgetExceeded", uid: { value: "series" } } },
    ]);
    const { overBudgetRecurrenceSeries, ...others } = run.input.completeness.withheldCounts;
    expect(overBudgetRecurrenceSeries).toBe(1);
    expect(new Set(Object.values(others))).toEqual(new Set([0]));
    expect(rowOf(run, "mapping:m-first").facts.has("withheld")).toBe(true);
  });
});

describe("runs that cannot be mapped", () => {
  test.each([
    ["no_read_context", { ...captureOf({}), context: null }],
    ["no_live_decision", { ...captureOf({}), decision: null }],
    ["sources_changed", captureOf({ context: { sourceCalendarsChangedDuringRead: true } })],
    [
      "invalid_window",
      captureOf({
        context: {
          requestedWindow: { timeMax: new Date(Number.NaN), timeMin: requestedWindow.timeMin },
        },
      }),
    ],
    ["event_from_unconfigured_source", captureOf({ events: [anEvent("stray", { calendarId: "?" })] })],
  ] as const)("%s", (reason, capture) => {
    expect(outcomeOf(capture)).toEqual({ kind: "unmappable", reason });
  });
});

describe("work and privacy", () => {
  test("yields at least once per 500 rows", () => {
    const events = Array.from({ length: 2000 }, (_unused, index) => anEvent(`e${index}`));
    const { result, yields } = drained(mapRunCapture(captureOf({ events }), asOf));
    expect(result.kind).toBe("mapped");
    expect(yields).toBeGreaterThanOrEqual(8);
  });

  test("no event text reaches the kit input", () => {
    const secrets = {
      calendarName: "CANARY calendar",
      calendarUrl: "https://CANARY.example/feed",
      description: "CANARY description",
      location: "CANARY location",
      meetingLink: "https://CANARY.example/meet",
      sourceEventUid: "CANARY@example.com",
      summary: "CANARY summary",
    };
    const event = anEvent("one", secrets);
    const mapping = aMappingOf(event);
    const run = mapped({
      events: [event, anEvent("two", { ...secrets, eventStateId: "other" })],
      mappings: [mapping],
      remotes: [
        aCopyOf(mapping, event, {
          editableContent: {
            description: secrets.description,
            isAllDay: false,
            location: secrets.location,
            summary: secrets.summary,
          },
          editableContentHash: createEditableEventContentHash(event),
        }),
      ],
    });
    expect(run.input.storedSourceEvents).toHaveLength(2);
    expect(JSON.stringify([run.input, run.options, run.substitutions])).not.toContain("CANARY");
  });

  test("the captured records are never changed", () => {
    const event = Object.freeze(anEvent("one"));
    const mapping = Object.freeze(aMappingOf(event));
    const remote = Object.freeze(aCopyOf(mapping, event));
    const capture = captureOf({
      events: Object.freeze([event]) as never,
      mappings: Object.freeze([mapping]) as never,
      remotes: Object.freeze([remote]) as never,
    });
    const row = rowOf(mappedRunOf(capture), "mapping:m-one");
    expect(row.event).toBe(event);
    expect(row.mapping).toBe(mapping);
    expect(row.remote).toBe(remote);
  });
});
