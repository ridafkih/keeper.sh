import { describe, expect, test } from "vitest";
import type { Plan, ReconciliationPolicy, WriteExplanation } from "../../src/index";
import { planReconciliation, writeCauses } from "../../src/index";
import { firstOf } from "../support/at";
import {
  allDayOn,
  bothSides,
  destinationScope,
  foreignEvent,
  knownEvent,
  knownState,
  mapping,
  mappingSet,
  policy,
  remoteId,
  slotIdentity,
  snapshotListing,
  sourceOnly,
  timedAt,
} from "../support/fixtures";

const identity = slotIdentity("evt-1", "2026-03-10T09:00:00.000Z", "2026-03-10T10:00:00.000Z");
const explaining: ReconciliationPolicy = { ...policy(), explainWrites: true };
const mapped = mappingSet([mapping({ identity, destinationId: "mirror-1" })]);
const known = knownState([knownEvent({ identity })]);

const explanationOf = (plan: Plan): WriteExplanation | undefined => {
  expect(plan.writes).toHaveLength(1);
  return firstOf(plan.writes).explanation;
};

const newEventPlan = (withPolicy: ReconciliationPolicy): Plan =>
  planReconciliation(
    sourceOnly(snapshotListing({ events: [foreignEvent({ id: "row-1", uid: "evt-1" })] })),
    knownState([]),
    mappingSet([]),
    withPolicy,
  );

describe("a planned write can say why it exists", () => {
  test("RECON-O35: a new event names itself and no copy", () => {
    expect(explanationOf(newEventPlan(explaining))).toEqual({
      cause: "sourceIsNew",
      sourceId: remoteId("row-1"),
      mirrorId: null,
    });
  });

  test("RECON-O35: an edited event names the copy it updates", () => {
    const plan = planReconciliation(
      sourceOnly(
        snapshotListing({
          events: [foreignEvent({ id: "row-1", uid: "evt-1", fingerprint: "fp-edited" })],
        }),
      ),
      known,
      mapped,
      explaining,
    );

    expect(explanationOf(plan)).toEqual({
      cause: "sourceChanged",
      sourceId: remoteId("row-1"),
      mirrorId: remoteId("mirror-1"),
    });
  });

  test("RECON-O35: a re-identified occurrence exposes which copy it was paired with", () => {
    const plan = planReconciliation(
      sourceOnly(
        snapshotListing({
          events: [
            foreignEvent({
              id: "row-2",
              uid: "evt-1",
              time: timedAt("2026-03-11T09:00:00.000Z", "2026-03-11T10:00:00.000Z"),
            }),
          ],
        }),
      ),
      known,
      mapped,
      explaining,
    );

    expect(explanationOf(plan)).toEqual({
      cause: "occurrenceReidentified",
      sourceId: remoteId("row-2"),
      mirrorId: remoteId("mirror-1"),
    });
  });

  test("RECON-O35: a replace explains itself as a changed representation", () => {
    const plan = planReconciliation(
      sourceOnly(
        snapshotListing({
          events: [
            foreignEvent({ id: "row-2", uid: "evt-1", time: allDayOn("2026-03-10", "2026-03-11") }),
          ],
        }),
      ),
      known,
      mapped,
      explaining,
    );

    expect(firstOf(plan.writes).kind).toBe("replace");
    expect(explanationOf(plan)).toEqual({
      cause: "representationChanged",
      sourceId: remoteId("row-2"),
      mirrorId: remoteId("mirror-1"),
    });
  });

  test("RECON-O35: a recreated copy names the copy that went missing", () => {
    const plan = planReconciliation(
      bothSides(
        snapshotListing({ events: [foreignEvent({ id: "row-1", uid: "evt-1", fingerprint: "fp-evt-1" })] }),
        snapshotListing({ scope: destinationScope }),
      ),
      known,
      mapped,
      { ...explaining, destinationCoverage: { kind: "wholeWindow" } },
    );

    expect(explanationOf(plan)).toEqual({
      cause: "mirrorMissing",
      sourceId: remoteId("row-1"),
      mirrorId: remoteId("mirror-1"),
    });
  });

  test("RECON-O35: without the option no write carries the field at all", () => {
    const silent = newEventPlan(policy());

    expect(Object.keys(firstOf(silent.writes))).not.toContain("explanation");
    expect(newEventPlan({ ...policy(), explainWrites: false })).toEqual(silent);
  });

  test("RECON-O35: the causes are a closed list", () => {
    expect(writeCauses).toEqual([
      "sourceIsNew",
      "sourceChanged",
      "occurrenceReidentified",
      "representationChanged",
      "mirrorMissing",
    ]);
  });
});
