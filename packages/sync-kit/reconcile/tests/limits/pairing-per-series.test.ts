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
      plan.unresolved
        .filter((item) => item.id === null)
        .map((item) => [item.reason, item.identity?.uid.value]),
    ).toEqual([["pairingCeilingExceeded", "wide"]]);
    expect(new Set(plan.unresolved.map((item) => item.identity?.uid.value))).toEqual(
      new Set(["wide"]),
    );
  });

  test("RECON-L10: a refused series is never created again beside the copies it kept", () => {
    const moved = countOf(9, (index) => observationIn("wide", index));
    const kept = countOf(9, (index) => orphanIn("wide", index + 900));

    const plan = planOf([...moved, observationIn("new", 40)], kept, 8);

    expect(plan.tombstones).toEqual([]);
    expect(plan.writes.map((write) => write.identity.uid.value)).toEqual(["new"]);
    expect(
      plan.unresolved.flatMap((item) => {
        if (!item.id) {
          return [];
        }
        return [[item.reason, item.id.value]];
      }).toSorted(),
    ).toEqual(moved.map(({ event }) => ["pairingCeilingExceeded", event.id.value]).toSorted());
    expect(plan.unresolved).toHaveLength(moved.length + kept.length);
  });

  test("RECON-L10: the default width updates every occurrence of the widest series live can expand", () => {
    const widest = 10_000;
    const moved = countOf(widest, (index) => observationIn("daily", index));
    const orphans = countOf(widest, (index) => orphanIn("daily", index + widest));

    const plan = planOf(moved, orphans, defaultPlanLimits.reassignmentPairingWidth);

    expect(plan.writes).toHaveLength(widest);
    expect(new Set(plan.writes.map((write) => write.kind === "single" && write.intent.kind))).toEqual(
      new Set(["update"]),
    );
    expect(plan.tombstones).toEqual([]);
    expect(plan.unresolved).toEqual([]);
  }, 60_000);
});
