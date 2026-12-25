import type { EventTime } from "@keeper.sh/sync-protocol";
import { describe, expect, test } from "vitest";
import type { DestinationRetirementInput, RetirableMirror } from "../../src/index";
import { planDestinationRetirement } from "../../src/index";
import { firstOf } from "../support/at";
import {
  foreignEvent,
  foreignInstallation,
  indeterminateEvent,
  instant,
  ourInstallation,
  ownedEvent,
  policy,
  recurringEvent,
  remoteId,
  remoteRef,
  timedAt,
  uid,
  version,
} from "../support/fixtures";

const inside = timedAt("2026-03-10T09:00:00.000Z", "2026-03-10T10:00:00.000Z");
const behindCoverage = timedAt("2026-01-10T09:00:00.000Z", "2026-01-10T10:00:00.000Z");
const beyondCoverage = timedAt("2026-11-10T09:00:00.000Z", "2026-11-10T10:00:00.000Z");
const outsideWindow = timedAt("2025-06-10T09:00:00.000Z", "2025-06-10T10:00:00.000Z");
const coverage = {
  start: instant("2026-02-01T00:00:00.000Z"),
  end: instant("2026-10-01T00:00:00.000Z"),
};
const wholeWindowPolicy = {
  ...policy(),
  destinationCoverage: { kind: "wholeWindow" },
} as const;

interface MirrorSpec {
  readonly id: string;
  readonly time?: EventTime;
  readonly recurring?: boolean;
  readonly sourceId?: string;
}

const mirror = (spec: MirrorSpec): RetirableMirror => ({
  destination: remoteRef(spec.id, `handle-${spec.id}`),
  uid: uid(`uid-${spec.id}`),
  sourceId: remoteId(spec.sourceId ?? `source-${spec.id}`),
  time: spec.time ?? inside,
  recurring: spec.recurring ?? false,
  precondition: { kind: "matchesVersion", version: version(`v-${spec.id}`) },
});

const ourCopy = (id: string, time: EventTime, copyUid = `uid-${id}`) =>
  ownedEvent({ id, uid: copyUid, time, deleteHandle: `observed-${id}` }, ourInstallation);

const retire = (spec: Partial<DestinationRetirementInput>) =>
  planDestinationRetirement({
    linked: [],
    unlinked: [],
    presentSourceIds: new Set(),
    destinationEvents: [],
    unclaimedCopyCoverage: coverage,
    alreadyPlannedMirrorIds: new Set(),
    policy: wholeWindowPolicy,
    ...spec,
  });

const outcomes = (spec: Partial<DestinationRetirementInput>) =>
  retire(spec).map((entry) => [entry.target.value, entry.cause]);

describe("copies whose time left the mirror window", () => {
  test("RECON-O36: linked and unlinked copies outside the window are retired", () => {
    expect(
      outcomes({
        linked: [mirror({ id: "a", time: outsideWindow }), mirror({ id: "kept" })],
        unlinked: [mirror({ id: "b", time: outsideWindow })],
      }),
    ).toEqual([
      ["a", "outsideMirrorWindow"],
      ["b", "outsideMirrorWindow"],
    ]);
  });

  test("RECON-O36: a targeted read retires them too", () => {
    const targeted = {
      ...policy(),
      destinationCoverage: { kind: "namedMirrors", ids: new Set<string>() },
    } as const;

    expect(
      outcomes({ linked: [mirror({ id: "a", time: outsideWindow })], policy: targeted }),
    ).toEqual([["a", "outsideMirrorWindow"]]);
  });

  test("RECON-O36: a recurring copy is never retired for its time", () => {
    expect(
      outcomes({ linked: [mirror({ id: "a", time: outsideWindow, recurring: true })] }),
    ).toEqual([]);
  });

  test("RECON-O36: a copy a unit plan already touched is skipped", () => {
    expect(
      outcomes({
        linked: [mirror({ id: "a", time: outsideWindow })],
        alreadyPlannedMirrorIds: new Set(["a"]),
      }),
    ).toEqual([]);
  });
});

describe("copies whose source is no longer mapped", () => {
  test("RECON-O37: an unlinked copy whose source event is absent is retired", () => {
    expect(outcomes({ unlinked: [mirror({ id: "a" })] })).toEqual([["a", "sourceNoLongerMapped"]]);
  });

  test("RECON-O37: an unlinked copy whose source event is still present is kept", () => {
    expect(
      outcomes({
        unlinked: [mirror({ id: "a", sourceId: "row-1" })],
        presentSourceIds: new Set(["row-1"]),
      }),
    ).toEqual([]);
  });

  test("RECON-O37: a linked copy with an absent source belongs to its unit plan, not here", () => {
    expect(outcomes({ linked: [mirror({ id: "a" })] })).toEqual([]);
  });
});

describe("copies of ours that no mapping claims", () => {
  test("RECON-O38: one inside coverage is retired by the handle and version just observed", () => {
    const retirement = firstOf(retire({ destinationEvents: [ourCopy("stray", inside)] }));

    expect(retirement).toEqual({
      cause: "unclaimedCopy",
      target: remoteId("stray"),
      handle: { kind: "deleteHandle", value: "observed-stray" },
      uid: uid("uid-stray"),
      time: inside,
      precondition: { kind: "matchesVersion", version: version("v-stray-1") },
    });
  });

  test("RECON-O38: one behind coverage is retired unless a mapping carries its uid", () => {
    const stranded = ourCopy("stray", behindCoverage, "uid-a");

    expect(outcomes({ destinationEvents: [stranded] })).toEqual([["stray", "unclaimedCopy"]]);
    expect(outcomes({ linked: [mirror({ id: "a" })], destinationEvents: [stranded] })).toEqual([]);
  });

  test("RECON-O38: inside coverage a shared uid does not protect a duplicate", () => {
    expect(
      outcomes({
        linked: [mirror({ id: "a" })],
        destinationEvents: [ourCopy("stray", inside, "uid-a")],
      }),
    ).toEqual([["stray", "unclaimedCopy"]]);
  });

  test("RECON-O38: one beyond the end of coverage is left alone", () => {
    expect(outcomes({ destinationEvents: [ourCopy("stray", beyondCoverage)] })).toEqual([]);
  });

  test("RECON-O38: only a whole-window read with known coverage may sweep", () => {
    const destinationEvents = [ourCopy("stray", inside)];

    expect(outcomes({ destinationEvents, unclaimedCopyCoverage: null })).toEqual([]);
    expect(outcomes({ destinationEvents, policy: policy() })).toEqual([]);
    expect(
      outcomes({
        destinationEvents,
        policy: {
          ...policy(),
          destinationCoverage: { kind: "namedMirrors", ids: new Set(["stray"]) },
        },
      }),
    ).toEqual([]);
  });

  test("RECON-O38: events that are not provably ours are never swept", () => {
    expect(
      outcomes({
        destinationEvents: [
          foreignEvent({ id: "theirs", uid: "theirs", time: inside }),
          indeterminateEvent({ id: "unknown", uid: "unknown", time: inside }),
          ownedEvent({ id: "neighbour", uid: "neighbour", time: inside }, foreignInstallation),
        ],
      }),
    ).toEqual([]);
  });

  test("RECON-O38: a copy any mirror claims is never called unclaimed", () => {
    expect(
      outcomes({
        linked: [mirror({ id: "a" })],
        unlinked: [mirror({ id: "b", sourceId: "row-1" })],
        presentSourceIds: new Set(["row-1"]),
        destinationEvents: [ourCopy("a", inside), ourCopy("b", inside)],
      }),
    ).toEqual([]);
  });

  test("RECON-O38: a recurring copy has no single time to place, so it is left alone", () => {
    const series = {
      ...recurringEvent({ id: "stray", uid: "stray" }, "2026-03-10T09:00:00.000Z", "FREQ=DAILY"),
      provenance: { kind: "ours", installation: ourInstallation },
    } as const;

    expect(outcomes({ destinationEvents: [series] })).toEqual([]);
  });
});

describe("the retirement list as a whole", () => {
  test("RECON-O39: a mapped copy that was observed is retired by its observed handle", () => {
    const retirement = firstOf(
      retire({
        linked: [mirror({ id: "a", time: outsideWindow })],
        destinationEvents: [ourCopy("a", outsideWindow)],
      }),
    );

    expect(retirement.handle.value).toBe("observed-a");
    expect(retirement.precondition).toEqual({ kind: "matchesVersion", version: version("v-a") });
  });

  test("RECON-O39: each target appears once however many inputs name it", () => {
    const repeated = mirror({ id: "a", time: outsideWindow });
    const stray = ourCopy("stray", inside);

    expect(
      outcomes({
        linked: [repeated],
        unlinked: [repeated],
        destinationEvents: [stray, stray],
      }),
    ).toEqual([
      ["a", "outsideMirrorWindow"],
      ["stray", "unclaimedCopy"],
    ]);
  });

  test("RECON-O39: input order does not change the list", () => {
    const linked = [mirror({ id: "b", time: outsideWindow }), mirror({ id: "a", time: outsideWindow })];

    expect(retire({ linked })).toEqual(retire({ linked: linked.toReversed() }));
  });
});
