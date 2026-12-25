import { describe, expect, test } from "vitest";
import type { DestinationSyncInput, ShadowOptions } from "../../src/index";
import { at, cataloged, runShadow } from "../support/scenario";
import {
  destinationSnapshot,
  mirrorRow,
  ownMirrorEvent,
  shadowOptions,
  slotIdentity,
  sourceCalendarA,
  sourceCalendarB,
  storedCoverage,
  storedSourceEvent,
  syncInput,
  witnessFor,
} from "../support/fixtures";

const added = slotIdentity("evt-added", "2026-03-10T09:00:00.000Z", "2026-03-10T10:00:00.000Z");
const removed = slotIdentity("evt-removed", "2026-03-10T09:00:00.000Z", "2026-03-10T10:00:00.000Z");
const held = slotIdentity("evt-held", "2026-03-10T09:00:00.000Z", "2026-03-10T10:00:00.000Z");
const mapped = [sourceCalendarA, sourceCalendarB];

const oneSourceNeverIngested = (): DestinationSyncInput =>
  syncInput({
    mappedSourceCalendars: mapped,
    witness: witnessFor(mapped),
    storedCoverage: [
      storedCoverage({ calendar: sourceCalendarA }),
      storedCoverage({ calendar: sourceCalendarB, ingestWindowStart: null }),
    ],
    storedSourceEvents: [storedSourceEvent({ identity: added })],
    mirrors: [
      mirrorRow({ identity: removed }),
      mirrorRow({ identity: held, sourceCalendar: sourceCalendarB }),
    ],
    destinationListing: destinationSnapshot({
      events: [
        ownMirrorEvent({ id: "mirror-evt-removed", uid: "evt-removed" }),
        ownMirrorEvent({ id: "mirror-evt-held", uid: "evt-held" }),
      ],
    }),
  });

const perSource = (): ShadowOptions => ({ ...shadowOptions(), coverageRule: "perSource" });

describe("coverage judged per source, as the live engine judges it", () => {
  test("SHADOW-I47: a verified source keeps creating and deleting beside an unverified one", () => {
    const catalog = cataloged(runShadow(oneSourceNeverIngested(), perSource()));

    expect(catalog.creations.map((entry) => entry.uid.value)).toEqual(["evt-added"]);
    expect(catalog.deletions.map((entry) => entry.uid.value)).toEqual(["evt-removed"]);
  });

  test("SHADOW-I47: the unverified source is still named and never loses a copy", () => {
    const catalog = cataloged(runShadow(oneSourceNeverIngested(), perSource()));

    expect(at(catalog.coverage, 0).kind).toBe("proven");
    expect(at(catalog.coverage, 1).refusal).toBe("noRecordedIngestWindow");
    expect(catalog.deletions.map((entry) => entry.uid.value)).not.toContain("evt-held");
    expect(catalog.caveats).toContain("underReportsRelativeToLiveEngine");
  });

  test("SHADOW-I47: without the option one unverified source still silences every source", () => {
    const implicit = runShadow(oneSourceNeverIngested());
    const explicit = runShadow(oneSourceNeverIngested(), {
      ...shadowOptions(),
      coverageRule: "everySourceOrNone",
    });

    expect(cataloged(implicit).creations).toEqual([]);
    expect(cataloged(implicit).deletions).toEqual([]);
    expect(explicit).toEqual(implicit);
  });
});
