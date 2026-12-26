import type { RetirableMirror } from "@keeper.sh/sync-reconcile";
import { describe, expect, test } from "vitest";
import type { DestinationRetirementScope, DestinationSyncInput } from "../../src/index";
import { catalogShadowRun, defaultShadowLimits, renderCatalog } from "../../src/index";
import { cataloged, firstOf, runShadow } from "../support/scenario";
import type { InputSpec } from "../support/fixtures";
import {
  destinationSnapshot,
  foreignInstallation,
  foreignMirrorEvent,
  indeterminateMirrorEvent,
  mirrorRow,
  mirrorWindow,
  otherCalendar,
  ownMirrorEvent,
  remoteRef,
  shadowOptions,
  slotIdentity,
  sourceCalendarA,
  sourceCalendarB,
  storedCoverage,
  storedSourceEvent,
  syncInput,
  timedAt,
  witnessFor,
} from "../support/fixtures";
import { instant, remoteId, uid, version } from "../support/handles";

const inside = slotIdentity("evt-in", "2026-03-10T09:00:00.000Z", "2026-03-10T10:00:00.000Z");
const aged = slotIdentity("evt-aged", "2025-12-10T09:00:00.000Z", "2025-12-10T10:00:00.000Z");
const agedTime = timedAt("2025-12-10T09:00:00.000Z", "2025-12-10T10:00:00.000Z");
const insideTime = timedAt("2026-03-10T09:00:00.000Z", "2026-03-10T10:00:00.000Z");

const unlinked = (id: string, sourceId = `source-${id}`, time = insideTime): RetirableMirror => ({
  destination: remoteRef(id, `handle-${id}`),
  uid: uid(`uid-${id}`),
  sourceId: remoteId(sourceId),
  time,
  recurring: false,
  precondition: { kind: "matchesVersion", version: version(`v-${id}`) },
});

const nothingUnlinked: DestinationRetirementScope = {
  unlinkedMirrors: [],
  unclaimedCopyCoverage: null,
};

const retiring = (
  spec: InputSpec,
  retirement: DestinationRetirementScope = nothingUnlinked,
): DestinationSyncInput => ({
  ...syncInput(spec),
  destinationRead: { kind: "wholeWindow" },
  retirement,
});

const targetsOf = (input: DestinationSyncInput) =>
  cataloged(runShadow(input)).retirements.map((entry) => [entry.cause, entry.target.value]);

const agedInput: InputSpec = {
  mirrors: [mirrorRow({ identity: aged, time: agedTime })],
};

describe("deletions no single source can plan", () => {
  test("SHADOW-I50: a copy that left the window is retired once and is no longer unresolved", () => {
    const catalog = cataloged(runShadow(retiring(agedInput)));

    expect(targetsOf(retiring(agedInput))).toEqual([["outsideMirrorWindow", "mirror-evt-aged"]]);
    expect(catalog.deletions).toEqual([]);
    expect(catalog.unresolved).toEqual([]);
    expect(catalog.caveats).not.toContain("mirrorWindowRetirementSuppressed");
  });

  test("SHADOW-I50: without the retirement input the same copy stays unresolved and caveated", () => {
    const catalog = cataloged(runShadow(syncInput(agedInput)));

    expect(catalog.retirements).toEqual([]);
    expect(catalog.unresolved.map((entry) => entry.reason)).toEqual(["outsideProvenCoverage"]);
    expect(catalog.caveats).toContain("mirrorWindowRetirementSuppressed");
  });

  test("SHADOW-I50: a copy that left the window is retired even when its source is unproven", () => {
    const input = retiring({
      ...agedInput,
      storedCoverage: [storedCoverage({ ingestWindowStart: null })],
    });

    expect(targetsOf(input)).toEqual([["outsideMirrorWindow", "mirror-evt-aged"]]);
  });

  test("SHADOW-I50: a copy the unit plan already moves into the window is not also retired", () => {
    const input = retiring({
      storedSourceEvents: [
        storedSourceEvent({
          identity: inside,
          id: "evt-aged",
          fingerprint: "fp-moved",
          revision: 2,
        }),
      ],
      mirrors: [
        mirrorRow({
          identity: slotIdentity(
            "evt-in",
            "2025-12-10T09:00:00.000Z",
            "2025-12-10T10:00:00.000Z",
          ),
          sourceRemoteId: "evt-aged",
          time: agedTime,
        }),
      ],
      destinationListing: destinationSnapshot({
        events: [ownMirrorEvent({ id: "mirror-evt-in", uid: "evt-in" })],
      }),
    });
    const catalog = cataloged(runShadow(input));

    expect(catalog.updates.map((entry) => entry.target.value)).toEqual(["mirror-evt-in"]);
    expect(catalog.retirements).toEqual([]);
  });

  test("SHADOW-I50: a copy whose source vanished is one deletion, not a deletion and a retirement", () => {
    const catalog = cataloged(
      runShadow(retiring({ mirrors: [mirrorRow({ identity: inside })] })),
    );

    expect(catalog.deletions.length).toBe(1);
    expect(catalog.retirements).toEqual([]);
  });
});

describe("copies whose source is no longer mapped", () => {
  test("SHADOW-I50: a declared unlinked copy is retired and the mapped source still plans", () => {
    const input = retiring(
      { storedSourceEvents: [storedSourceEvent({ identity: inside })] },
      { unlinkedMirrors: [unlinked("gone")], unclaimedCopyCoverage: null },
    );
    const catalog = cataloged(runShadow(input));

    expect(targetsOf(input)).toEqual([["sourceNoLongerMapped", "gone"]]);
    expect(catalog.creations.map((entry) => entry.uid.value)).toEqual(["evt-in"]);
  });

  test("SHADOW-I50: an unlinked copy whose source event is still present is kept", () => {
    const input = retiring(
      { storedSourceEvents: [storedSourceEvent({ identity: inside })] },
      { unlinkedMirrors: [unlinked("kept", "evt-in")], unclaimedCopyCoverage: null },
    );

    expect(targetsOf(input)).toEqual([]);
  });

  test("SHADOW-I50: a destination with no mapped source left retires its leftovers", () => {
    const input = retiring(
      { mappedSourceCalendars: [], storedCoverage: [], witness: witnessFor([]) },
      { unlinkedMirrors: [unlinked("gone")], unclaimedCopyCoverage: null },
    );

    expect(targetsOf(input)).toEqual([["sourceNoLongerMapped", "gone"]]);
  });

  test("SHADOW-I50: a destination with no mapped source reports each copy it cannot attribute once", () => {
    const events = [
      indeterminateMirrorEvent({ id: "unknown", uid: "unknown" }),
      ownMirrorEvent({ id: "theirs", uid: "theirs" }, foreignInstallation),
      ownMirrorEvent({ id: "ours", uid: "ours" }),
      foreignMirrorEvent({ id: "personal", uid: "personal" }),
      indeterminateMirrorEvent({ id: "gone", uid: "gone" }),
    ];
    const retirement = { unlinkedMirrors: [unlinked("gone")], unclaimedCopyCoverage: null };
    const reportedWith = (spec: InputSpec) =>
      cataloged(
        runShadow(retiring({ ...spec, destinationListing: destinationSnapshot({ events }) }, retirement)),
      ).unresolved.map((entry) => [entry.reason, entry.id?.value, entry.sourceCalendar]);

    expect(
      reportedWith({ mappedSourceCalendars: [], storedCoverage: [], witness: witnessFor([]) }),
    ).toEqual([
      ["provenanceIndeterminate", "theirs", null],
      ["provenanceIndeterminate", "unknown", null],
    ]);
    expect(reportedWith({})).toEqual([
      ["provenanceIndeterminate", "theirs", sourceCalendarA],
      ["provenanceIndeterminate", "unknown", sourceCalendarA],
    ]);
  });

  test("SHADOW-I50: a row on an unmapped source that was not declared still refuses", () => {
    const catalog = runShadow(
      retiring({ mirrors: [mirrorRow({ identity: inside, sourceCalendar: otherCalendar })] }),
    );

    expect(catalog.reason).toBe("rowOnAnUnmappedSourceCalendar");
  });
});

describe("copies no mapping claims", () => {
  const stray = ownMirrorEvent({ id: "stray", uid: "stray-uid" });
  const sweeping: DestinationRetirementScope = {
    unlinkedMirrors: [],
    unclaimedCopyCoverage: mirrorWindow,
  };
  const listing = destinationSnapshot({ events: [stray] });

  test("SHADOW-I50: an unclaimed copy of ours is retired inside the swept window", () => {
    expect(targetsOf(retiring({ destinationListing: listing }, sweeping))).toEqual([
      ["unclaimedCopy", "stray"],
    ]);
  });

  test("SHADOW-I50: a targeted read or a missing aggregate window sweeps nothing", () => {
    const swept = retiring({ destinationListing: listing }, sweeping);

    expect(
      targetsOf({ ...swept, destinationRead: { kind: "namedMirrors", ids: new Set() } }),
    ).toEqual([]);
    expect(targetsOf(retiring({ destinationListing: listing }))).toEqual([]);
  });

  test("SHADOW-I50: behind the swept window the copy uid recorded on the mirror protects a copy", () => {
    const behind = {
      unlinkedMirrors: [],
      unclaimedCopyCoverage: { start: instant("2026-05-01T00:00:00.000Z"), end: mirrorWindow.end },
    };
    const spec: InputSpec = {
      storedSourceEvents: [storedSourceEvent({ identity: inside })],
      destinationListing: destinationSnapshot({
        events: [ownMirrorEvent({ id: "mirror-evt-in", uid: "evt-in" }), stray],
      }),
    };

    expect(targetsOf(retiring({ ...spec, mirrors: [mirrorRow({ identity: inside })] }, behind))).toEqual([
      ["unclaimedCopy", "stray"],
    ]);
    expect(
      targetsOf(
        retiring(
          { ...spec, mirrors: [mirrorRow({ identity: inside, destinationUid: "stray-uid" })] },
          behind,
        ),
      ),
    ).toEqual([]);
  });

  test("SHADOW-I50: rendered retirements are totals by cause and carry no identifier", () => {
    const rendered = renderCatalog(
      runShadow(retiring({ destinationListing: listing }, sweeping)),
      defaultShadowLimits,
    );

    expect(rendered["shadow.retirements.total"]).toBe(1);
    expect(rendered["shadow.retirements.cause.unclaimedCopy"]).toBe(1);
    expect(rendered["shadow.retirements.cause.outsideMirrorWindow"]).toBe(0);
    expect(JSON.stringify(rendered)).not.toContain("stray");
  });
});

describe("one destination, several sources", () => {
  const mapped = [sourceCalendarA, sourceCalendarB];
  const twoSources: InputSpec = {
    mappedSourceCalendars: mapped,
    witness: witnessFor(mapped),
    storedSourceEvents: [storedSourceEvent({ identity: inside })],
    mirrors: [mirrorRow({ identity: inside })],
    destinationListing: destinationSnapshot({
      events: [
        indeterminateMirrorEvent({ id: "mirror-evt-in", uid: "evt-in" }),
        indeterminateMirrorEvent({ id: "unknown", uid: "unknown" }),
      ],
    }),
  };

  test("SHADOW-I50: a copy claimed by one source is not unattributable under its sibling", () => {
    const { unresolved } = cataloged(runShadow(retiring(twoSources)));

    expect(unresolved.map((entry) => entry.id?.value)).toEqual(["unknown"]);
    expect(firstOf(unresolved).reason).toBe("provenanceIndeterminate");
  });

  test("SHADOW-I50: without the retirement input the per-source reports are unchanged", () => {
    const { unresolved } = cataloged(runShadow(syncInput(twoSources)));

    expect(unresolved.map((entry) => entry.id?.value)).toEqual([
      "mirror-evt-in",
      "unknown",
      "unknown",
    ]);
  });

  test("SHADOW-I51: a copy claimed by mirrors of two sources refuses", () => {
    const catalog = runShadow(
      syncInput({
        ...twoSources,
        mirrors: [
          mirrorRow({ identity: inside, destinationId: "shared-copy" }),
          mirrorRow({
            identity: inside,
            sourceCalendar: sourceCalendarB,
            destinationId: "shared-copy",
          }),
        ],
      }),
    );

    expect(catalog.reason).toBe("mirrorClaimedTwice");
  });

  test("SHADOW-I51: a copy both linked and unlinked, or unlinked twice, refuses", () => {
    const linkedToo = retiring(
      { mirrors: [mirrorRow({ identity: inside })] },
      { unlinkedMirrors: [unlinked("mirror-evt-in")], unclaimedCopyCoverage: null },
    );
    const twice = retiring(
      {},
      { unlinkedMirrors: [unlinked("gone"), unlinked("gone")], unclaimedCopyCoverage: null },
    );

    expect(runShadow(linkedToo).reason).toBe("mirrorClaimedTwice");
    expect(runShadow(twice).reason).toBe("mirrorClaimedTwice");
  });
});

describe("the retirement input is validated like the rest", () => {
  test("SHADOW-I50: a non-canonical instant in an unlinked copy or the swept window refuses", () => {
    const offset = "2026-03-10T09:00:00+02:00";
    const inCopy = retiring(
      {},
      {
        unlinkedMirrors: [unlinked("gone", "gone", timedAt(offset, offset))],
        unclaimedCopyCoverage: null,
      },
    );
    const inWindow = retiring(
      {},
      {
        unlinkedMirrors: [],
        unclaimedCopyCoverage: { start: instant(offset), end: mirrorWindow.end },
      },
    );

    expect(runShadow(inCopy).reason).toBe("nonCanonicalInstant");
    expect(runShadow(inWindow).reason).toBe("nonCanonicalInstant");
  });

  test("SHADOW-I53: coverage narrowed under the source locks is a truthful witness", () => {
    const input = syncInput();
    const locked = {
      sourceCalendarsBeforeRemoteRead: [sourceCalendarA],
      sourceCalendarsAtLocalRead: [sourceCalendarA],
      coverageNarrowedUnderSourceLocks: true,
    } as const;
    const changed = { ...locked, sourceCalendarsAtLocalRead: [sourceCalendarA, sourceCalendarB] };

    expect(catalogShadowRun({ ...input, witness: locked }, shadowOptions()).kind).toBe(
      "cataloged",
    );
    expect(catalogShadowRun({ ...input, witness: changed }, shadowOptions()).reason).toBe(
      "sourceCalendarSetChangedDuringRead",
    );
  });
});
