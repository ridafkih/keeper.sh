import type { WithheldEvent } from "@keeper.sh/sync-protocol";
import { describe, expect, test } from "vitest";
import type { DestinationSyncInput, LocalReadCompleteness, ShadowOptions } from "../../src/index";
import { at, cataloged, runShadow } from "../support/scenario";
import {
  destinationSnapshot,
  incompleteRead,
  mirrorRow,
  ownMirrorEvent,
  shadowOptions,
  slotIdentity,
  storedSourceEvent,
  syncInput,
  withheldFrom,
  zeroedCounters,
} from "../support/fixtures";
import { remoteId, uid } from "../support/handles";

const added = slotIdentity("evt-added", "2026-03-10T09:00:00.000Z", "2026-03-10T10:00:00.000Z");
const removed = slotIdentity("evt-removed", "2026-03-10T09:00:00.000Z", "2026-03-10T10:00:00.000Z");
const firstOccurrence = slotIdentity(
  "series",
  "2026-04-10T09:00:00.000Z",
  "2026-04-10T10:00:00.000Z",
);
const secondOccurrence = slotIdentity(
  "series",
  "2026-04-17T09:00:00.000Z",
  "2026-04-17T10:00:00.000Z",
);

const overBudget = (events: readonly WithheldEvent[]): LocalReadCompleteness =>
  incompleteRead("overBudgetRecurrenceSeries", withheldFrom(events));

const namedSeries: WithheldEvent = {
  uid: uid("series"),
  id: null,
  reason: "recurrenceBudgetExceeded",
};

const namelessRow: WithheldEvent = {
  uid: null,
  id: remoteId("nameless"),
  reason: "recurrenceBudgetExceeded",
};

const blankUidRow: WithheldEvent = { ...namedSeries, uid: uid("") };

const inputWith = (completeness: LocalReadCompleteness): DestinationSyncInput =>
  syncInput({
    completeness,
    storedSourceEvents: [storedSourceEvent({ identity: added })],
    mirrors: [
      mirrorRow({ identity: removed }),
      mirrorRow({ identity: firstOccurrence, destinationId: "series-1" }),
      mirrorRow({ identity: secondOccurrence, destinationId: "series-2" }),
    ],
    destinationListing: destinationSnapshot({
      events: [
        ownMirrorEvent({ id: "mirror-evt-removed", uid: "evt-removed" }),
        ownMirrorEvent({ id: "series-1", uid: "series" }),
        ownMirrorEvent({ id: "series-2", uid: "series" }),
      ],
    }),
  });

const shielding = (): ShadowOptions => ({ ...shadowOptions(), withheldRule: "shieldNamedUids" });

describe("an over-budget series shields itself and nothing else", () => {
  test("SHADOW-I48: ordinary events proceed and every occurrence of the series is kept", () => {
    const catalog = cataloged(runShadow(inputWith(overBudget([namedSeries])), shielding()));

    expect(catalog.creations.map((entry) => entry.uid.value)).toEqual(["evt-added"]);
    expect(catalog.deletions.map((entry) => entry.uid.value)).toEqual(["evt-removed"]);
    expect(at(catalog.coverage, 0).kind).toBe("proven");
    expect(catalog.unresolved.map((entry) => entry.reason)).toContain("withheldBySource");
  });

  test.each([
    ["no uid", [namelessRow]],
    ["an empty uid", [blankUidRow]],
    ["one named row beside a nameless one", [namedSeries, namelessRow]],
  ] satisfies readonly (readonly [string, readonly WithheldEvent[]])[])(
    "SHADOW-I48: a withheld row with %s falls back to a partial listing",
    (_label, events) => {
      const catalog = cataloged(runShadow(inputWith(overBudget(events)), shielding()));

      expect(at(catalog.coverage, 0).listingKind).toBe("partial");
      expect(at(catalog.coverage, 0).refusal).toBe("localReadIncomplete");
      expect(catalog.deletions).toEqual([]);
    },
  );

  test.each([
    ["more rows counted than named", 2, [namedSeries]],
    ["a row named but never counted", 0, [namedSeries]],
  ] satisfies readonly (readonly [string, number, readonly WithheldEvent[]])[])(
    "SHADOW-I48: %s falls back to a partial listing",
    (_label, counted, events) => {
      const completeness: LocalReadCompleteness = {
        withheldCounts: { ...zeroedCounters(), overBudgetRecurrenceSeries: counted },
        withheld: withheldFrom(events),
      };
      const catalog = cataloged(runShadow(inputWith(completeness), shielding()));

      expect(at(catalog.coverage, 0).listingKind).toBe("partial");
      expect(catalog.deletions).toEqual([]);
    },
  );

  test("SHADOW-I48: without the option one withheld series still silences the destination", () => {
    const input = inputWith(overBudget([namedSeries]));
    const implicit = runShadow(input);

    expect(cataloged(implicit).creations).toEqual([]);
    expect(cataloged(implicit).deletions).toEqual([]);
    expect(runShadow(input, { ...shadowOptions(), withheldRule: "partialListing" })).toEqual(
      implicit,
    );
  });
});
