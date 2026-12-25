import { describe, expect, test } from "vitest";
import type { IdentifiedEvent, Mapping } from "../../src/index";
import {
  defaultPlanLimits,
  pairReassignedOccurrences,
  planReconciliation,
} from "../../src/index";
import {
  foreignEvent,
  knownEvent,
  knownState,
  mapping,
  mappingSet,
  policy,
  slotIdentity,
  snapshotListing,
  sourceOnly,
  timedAt,
} from "../support/fixtures";

const spanAt = (index: number) => {
  const start = Date.UTC(2026, 2, 1) + index * 1_800_000;
  return {
    start: new Date(start).toISOString(),
    end: new Date(start + 1_800_000).toISOString(),
  };
};

const observationIn = (series: string, index: number): IdentifiedEvent => {
  const span = spanAt(index);
  return {
    identity: slotIdentity(series, span.start, span.end),
    event: foreignEvent({
      id: `${series}-${index}`,
      uid: series,
      time: timedAt(span.start, span.end),
      fingerprint: "fp-shared",
    }),
  };
};

const orphanIn = (series: string, index: number): Mapping => {
  const span = spanAt(index);
  return mapping({
    identity: slotIdentity(series, span.start, span.end),
    destinationId: `mirror-${series}-${index}`,
  });
};

const countOf = <Item>(count: number, build: (index: number) => Item): readonly Item[] =>
  Array.from({ length: count }, (unused, index) => build(index));

const planOf = (observations: readonly IdentifiedEvent[], orphans: readonly Mapping[], width: number) =>
  planReconciliation(
    sourceOnly(snapshotListing({ events: observations.map((observation) => observation.event) })),
    knownState(
      orphans.map((orphan) =>
        knownEvent({ identity: orphan.sourceIdentity, remoteId: orphan.destination.id.value }),
      ),
    ),
    mappingSet(orphans),
    policy({ limits: { ...defaultPlanLimits, reassignmentPairingWidth: width } }),
  );

describe("the pairing width binds one series at a time", () => {
  test("RECON-L9: 513 unrelated new events do not refuse one orphaned mapping", () => {
    const strangers = countOf(513, (index) => observationIn(`new-${index}`, index));

    const plan = planOf(strangers, [orphanIn("gone", 900)], 512);

    expect(plan.writes).toHaveLength(513);
    expect(plan.tombstones.map((tombstone) => tombstone.cause)).toEqual(["absentFromSnapshot"]);
    expect(plan.unresolved).toEqual([]);
  });

  test("RECON-L9: a thousand vanished events beside a thousand new ones are all retired", () => {
    const strangers = countOf(1000, (index) => observationIn(`new-${index}`, index));
    const vanished = countOf(1000, (index) => orphanIn(`gone-${index}`, index));

    const plan = planOf(strangers, vanished, 512);

    expect(plan.writes).toHaveLength(1000);
    expect(plan.tombstones).toHaveLength(1000);
  });

  test("RECON-L9: only the oversized series is refused, and its neighbours still pair", () => {
    const pairing = pairReassignedOccurrences(
      [...countOf(9, (index) => observationIn("wide", index)), observationIn("narrow", 1)],
      [orphanIn("wide", 900), orphanIn("narrow", 901)],
      { ...defaultPlanLimits, reassignmentPairingWidth: 8 },
    );

    expect(pairing.refused).toBe(true);
    expect(pairing.reassignments.map((entry) => entry.mapping.destination.id.value)).toEqual([
      "mirror-narrow-901",
    ]);
    expect(pairing.refusedMappings.map((entry) => entry.destination.id.value)).toEqual([
      "mirror-wide-900",
    ]);
  });

  test("RECON-L9: a refusal shields its own series and never a neighbour that vanished", () => {
    const plan = planOf(
      countOf(9, (index) => observationIn("wide", index)),
      [orphanIn("wide", 900), orphanIn("gone", 901)],
      8,
    );

    expect(plan.tombstones.map((tombstone) => tombstone.identity.uid.value)).toEqual(["gone"]);
    expect(
      plan.unresolved.map((item) => [item.reason, item.identity?.uid.value]),
    ).toEqual([["pairingCeilingExceeded", "wide"]]);
  });
});
