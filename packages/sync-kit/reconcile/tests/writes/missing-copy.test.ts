import type { ChangeListing, EventTime } from "@keeper.sh/sync-protocol";
import { describe, expect, test } from "vitest";
import type { DestinationCoverage, ObservedState, Plan, ReconciliationPolicy } from "../../src/index";
import { mirrorIdempotencyKey, planReconciliation } from "../../src/index";
import { firstOf } from "../support/at";
import {
  bothSides,
  cursorLostListing,
  deltaListing,
  destinationScope,
  foreignEvent,
  instant,
  knownEvent,
  knownState,
  mapping,
  mappingSet,
  ourInstallation,
  ownedEvent,
  partialListing,
  policy,
  remoteId,
  remoteRef,
  slotIdentity,
  snapshotListing,
  sourceOnly,
  timedAt,
  uid,
} from "../support/fixtures";

const slot = { start: "2026-03-10T09:00:00.000Z", end: "2026-03-10T10:00:00.000Z" };
const laterSlot = { start: "2026-03-11T09:00:00.000Z", end: "2026-03-11T10:00:00.000Z" };
const slotTime = timedAt(slot.start, slot.end);
const identity = slotIdentity("evt-1", slot.start, slot.end);

const wholeWindow: DestinationCoverage = { kind: "wholeWindow" };
const named = (...ids: readonly string[]): DestinationCoverage => ({
  kind: "namedMirrors",
  ids: new Set(ids),
});

const emptySnapshot = snapshotListing({ scope: destinationScope });

const covering = (
  destinationCoverage: DestinationCoverage,
  base: ReconciliationPolicy = policy(),
): ReconciliationPolicy => ({ ...base, destinationCoverage });

interface MappedCase {
  readonly policy: ReconciliationPolicy;
  readonly destination?: ChangeListing;
  readonly sourceFingerprint?: string;
  readonly time?: EventTime;
  readonly recordedTime?: EventTime;
  readonly revision?: number;
}

const planMapped = (spec: MappedCase): Plan =>
  planReconciliation(
    bothSides(
      snapshotListing({
        events: [
          foreignEvent({
            id: "evt-1",
            uid: "evt-1",
            time: spec.time ?? slotTime,
            fingerprint: spec.sourceFingerprint ?? "fp-evt-1",
            revision: spec.revision ?? 1,
          }),
        ],
      }),
      spec.destination ?? emptySnapshot,
    ),
    knownState([knownEvent({ identity, time: spec.recordedTime ?? slotTime })]),
    mappingSet([mapping({ identity, destinationId: "mirror-1" })]),
    spec.policy,
  );

const intentKinds = (plan: Plan): readonly string[] =>
  plan.writes.map((write) => write.intent?.kind ?? write.kind);

const planReassigned = (observedPolicy: ReconciliationPolicy, destination: ChangeListing): Plan =>
  planReconciliation(
    bothSides(
      snapshotListing({
        events: [
          foreignEvent({
            id: "evt-1-moved",
            uid: "evt-1",
            time: timedAt(laterSlot.start, laterSlot.end),
            fingerprint: "fp-moved",
          }),
        ],
      }),
      destination,
    ),
    knownState([knownEvent({ identity })]),
    mappingSet([mapping({ identity, destinationId: "mirror-1" })]),
    observedPolicy,
  );

describe("a copy the destination read proves missing", () => {
  test("RECON-O40: a full read that lacks the copy of an unchanged event plans a create", () => {
    const plan = planMapped({ policy: covering(wholeWindow) });

    expect(intentKinds(plan)).toEqual(["create"]);
    expect(firstOf(plan.writes).identity).toEqual(identity);
    expect(plan.tombstones).toEqual([]);
    expect(plan.conflicts).toEqual([]);
  });

  test("RECON-O40: a missing copy of an edited event is created, never updated in place", () => {
    const plan = planMapped({ policy: covering(wholeWindow), sourceFingerprint: "fp-edited" });

    expect(intentKinds(plan)).toEqual(["create"]);
  });

  test("RECON-O40: an absent option keeps the silence it always had", () => {
    const plan = planMapped({ policy: policy() });

    expect(plan.writes).toEqual([]);
  });

  test("RECON-O40: an absent option still aims an edit at the mapped copy", () => {
    const plan = planMapped({ policy: policy(), sourceFingerprint: "fp-edited" });

    expect(intentKinds(plan)).toEqual(["update"]);
  });

  test("RECON-O40: an unverified read behaves exactly like an absent option", () => {
    expect(planMapped({ policy: covering({ kind: "unverified" }) })).toEqual(
      planMapped({ policy: policy() }),
    );
  });

  test("RECON-O40: a targeted read recreates only the copies it asked for", () => {
    const destination = partialListing({ scope: destinationScope });

    expect(intentKinds(planMapped({ policy: covering(named("mirror-1")), destination }))).toEqual([
      "create",
    ]);
    expect(planMapped({ policy: covering(named("mirror-2")), destination }).writes).toEqual([]);
  });

  test("RECON-O40: an edit whose copy was not asked for is still an update", () => {
    const plan = planMapped({
      policy: covering(named("mirror-2")),
      destination: partialListing({ scope: destinationScope }),
      sourceFingerprint: "fp-edited",
    });

    expect(intentKinds(plan)).toEqual(["update"]);
  });

  test("RECON-O40: a copy that was observed is never recreated", () => {
    const observedCopy = ownedEvent(
      { id: "mirror-1", uid: "copy-1", fingerprint: "mirror-evt-1" },
      ourInstallation,
    );
    const plan = planMapped({
      policy: covering(wholeWindow),
      destination: snapshotListing({ scope: destinationScope, events: [observedCopy] }),
    });

    expect(plan.writes).toEqual([]);
    expect(plan.conflicts).toEqual([]);
  });

  test("RECON-O40: an event outside the mirror window is not recreated", () => {
    const narrow = policy({
      mirrorWindow: {
        start: instant("2026-04-01T00:00:00.000Z"),
        end: instant("2026-05-01T00:00:00.000Z"),
      },
    });

    expect(planMapped({ policy: covering(named("mirror-1"), narrow) }).writes).toEqual([]);
  });

  test("RECON-O40: a revision older than the baseline still recreates nothing", () => {
    const plan = planMapped({
      policy: covering(wholeWindow),
      sourceFingerprint: "fp-older",
      revision: 0,
    });

    expect(plan.writes).toEqual([]);
    expect(plan.unresolved.map((item) => item.reason)).toContain("staleRevision");
  });

  test("RECON-O40: a re-identified occurrence with a missing copy is created", () => {
    const plan = planReassigned(covering(wholeWindow), emptySnapshot);

    expect(intentKinds(plan)).toEqual(["create"]);
    expect(firstOf(plan.writes).identity).toEqual(identity);
    expect(plan.tombstones).toEqual([]);
  });

  test("RECON-O40: a re-identified occurrence without proof keeps its update", () => {
    expect(intentKinds(planReassigned(policy(), emptySnapshot))).toEqual(["update"]);
  });
});

describe("what a destination read cannot prove missing", () => {
  const silentUnder = (destination: ChangeListing): void => {
    expect(planMapped({ policy: covering(wholeWindow), destination }).writes).toEqual([]);
  };

  test("RECON-O41: a whole-window claim is honoured only for a snapshot", () => {
    silentUnder(partialListing({ scope: destinationScope }));
    silentUnder(deltaListing({ scope: destinationScope }));
    silentUnder(cursorLostListing({ scope: destinationScope }));
  });

  test("RECON-O41: a lost cursor proves nothing about a named copy either", () => {
    const plan = planMapped({
      policy: covering(named("mirror-1")),
      destination: cursorLostListing({ scope: destinationScope }),
    });

    expect(plan.writes).toEqual([]);
  });

  test("RECON-O41: a run that never read the destination recreates nothing", () => {
    const observed: ObservedState = sourceOnly(
      snapshotListing({ events: [foreignEvent({ id: "evt-1", uid: "evt-1" })] }),
    );
    const plan = planReconciliation(
      observed,
      knownState([knownEvent({ identity })]),
      mappingSet([mapping({ identity, destinationId: "mirror-1" })]),
      covering(wholeWindow),
    );

    expect(plan.writes).toEqual([]);
  });

  test("RECON-O41: a copy the destination withheld is present, not missing", () => {
    const withheldCopy = { uid: null, id: remoteId("mirror-1"), reason: "unparseable" } as const;

    silentUnder(snapshotListing({ scope: destinationScope, withheld: [withheldCopy] }));
  });

  test("RECON-O41: a withheld event with no id could be any copy, so none is called missing", () => {
    const unnamed = { uid: uid("copy-9"), id: null, reason: "unparseable" } as const;

    silentUnder(snapshotListing({ scope: destinationScope, withheld: [unnamed] }));
  });

  test("RECON-O41: a copy last written outside the listed window was never looked for", () => {
    const plan = planMapped({
      policy: covering(wholeWindow),
      sourceFingerprint: "fp-edited",
      recordedTime: timedAt("2025-06-10T09:00:00.000Z", "2025-06-10T10:00:00.000Z"),
    });

    expect(intentKinds(plan)).toEqual(["update"]);
  });
});

describe("a recreated copy is told apart from the one it stands in for", () => {
  const recreationOf = (destinationId: string) => {
    const plan = planReconciliation(
      bothSides(
        snapshotListing({ events: [foreignEvent({ id: "evt-1", uid: "evt-1" })] }),
        emptySnapshot,
      ),
      knownState([knownEvent({ identity })]),
      mappingSet([mapping({ identity, destinationId, destinationHandle: `${destinationId}-handle` })]),
      covering(wholeWindow),
    );
    const write = firstOf(plan.writes);
    if (write.kind !== "single" || write.intent.kind !== "create") {
      throw new Error("the missing copy was not recreated");
    }
    return { key: write.intent.idempotencyKey, supersedes: write.supersedes };
  };

  test("RECON-O42: a recreation never reuses the key of the create it follows", () => {
    expect(recreationOf("mirror-1").key).not.toEqual(mirrorIdempotencyKey(identity, policy()));
  });

  test("RECON-O42: replaying one recreation repeats its key, and losing the next copy changes it", () => {
    expect(recreationOf("mirror-1").key).toEqual(recreationOf("mirror-1").key);
    expect(recreationOf("mirror-2").key).not.toEqual(recreationOf("mirror-1").key);
  });

  test("RECON-O43: the copy that was not listed stays named, since it may only have been moved away", () => {
    expect(recreationOf("mirror-1").supersedes).toEqual(remoteRef("mirror-1", "mirror-1-handle"));
  });

  test("RECON-O43: a first create supersedes nothing", () => {
    const plan = planReconciliation(
      sourceOnly(snapshotListing({ events: [foreignEvent({ id: "evt-1", uid: "evt-1" })] })),
      knownState([]),
      mappingSet([]),
      policy(),
    );

    expect(Object.keys(firstOf(plan.writes))).not.toContain("supersedes");
  });
});
