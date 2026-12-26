import type { TimeWindow } from "@keeper.sh/sync-protocol";
import { describe, expect, test } from "vitest";
import type { Plan, ProvenCoverage } from "../../src/index";
import { planReconciliation } from "../../src/index";
import {
  foreignEvent,
  instant,
  knownEvent,
  knownState,
  mapping,
  mappingSet,
  mirrorWindow,
  policy,
  slotIdentity,
  snapshotListing,
  sourceCalendar,
  sourceOnly,
  sourceScope,
  timedAt,
} from "../support/fixtures";

const january = { start: "2026-01-10T09:00:00.000Z", end: "2026-01-10T10:00:00.000Z" };
const february = { start: "2026-02-10T09:00:00.000Z", end: "2026-02-10T10:00:00.000Z" };
const march = { start: "2026-03-10T09:00:00.000Z", end: "2026-03-10T10:00:00.000Z" };
const november = { start: "2025-11-20T09:00:00.000Z", end: "2025-11-20T10:00:00.000Z" };

type Span = typeof january;

const provenFromFebruary: ProvenCoverage = {
  kind: "proven",
  calendar: sourceCalendar,
  historic: { start: instant("2026-02-01T00:00:00.000Z"), end: instant("2026-06-01T00:00:00.000Z") },
  future: { start: instant("2026-06-01T00:00:00.000Z"), end: instant("2026-12-31T00:00:00.000Z") },
};

interface ReidentifiedCase {
  readonly recorded: Span;
  readonly observedId?: string;
  readonly coverage?: ProvenCoverage;
  readonly listedWindow?: TimeWindow;
}

const planFor = (spec: ReidentifiedCase): Plan => {
  const identity = slotIdentity("series", spec.recorded.start, spec.recorded.end);
  return planReconciliation(
    sourceOnly(
      snapshotListing({
        scope: { ...sourceScope, window: spec.listedWindow ?? mirrorWindow },
        events: [
          foreignEvent({
            id: spec.observedId ?? "occurrence-new",
            uid: "series",
            time: timedAt(march.start, march.end),
            fingerprint: "fp-new",
          }),
        ],
      }),
    ),
    knownState([
      knownEvent({
        identity,
        remoteId: "occurrence-old",
        time: timedAt(spec.recorded.start, spec.recorded.end),
      }),
    ]),
    mappingSet([mapping({ identity, destinationId: "mirror-old" })]),
    policy({ coverage: spec.coverage ?? provenFromFebruary }),
  );
};

const intentKinds = (plan: Plan): readonly string[] =>
  plan.writes.map((write) => write.intent?.kind ?? write.kind);

const unresolvedReasons = (plan: Plan): readonly string[] =>
  plan.unresolved.map((item) => item.reason);

describe("a copy is only moved once its old place is proven empty", () => {
  test("RECON-O44: a copy behind proven coverage stays put while the new occurrence is created", () => {
    const plan = planFor({ recorded: january });

    expect(intentKinds(plan)).toEqual(["create"]);
    expect(plan.tombstones).toEqual([]);
    expect(unresolvedReasons(plan)).toEqual(["outsideProvenCoverage"]);
  });

  test("RECON-O44: a copy outside the mirror window is not dragged back in", () => {
    const plan = planFor({ recorded: november });

    expect(intentKinds(plan)).toEqual(["create"]);
    expect(unresolvedReasons(plan)).toEqual(["outsideProvenCoverage"]);
  });

  test("RECON-O44: inside proven coverage the same pair is still one update", () => {
    const plan = planFor({ recorded: february });

    expect(intentKinds(plan)).toEqual(["update"]);
    expect(plan.tombstones).toEqual([]);
    expect(plan.unresolved).toEqual([]);
  });

  test("RECON-O44: unproven coverage moves nothing", () => {
    const plan = planFor({ recorded: february, coverage: { kind: "unproven" } });

    expect(intentKinds(plan)).toEqual(["create"]);
    expect(plan.tombstones).toEqual([]);
  });

  test("RECON-O44: seeing the same source event elsewhere proves it left, whatever the coverage", () => {
    const plan = planFor({ recorded: january, observedId: "occurrence-old" });

    expect(intentKinds(plan)).toEqual(["update"]);
    expect(plan.unresolved).toEqual([]);
  });

  test("RECON-O44: a copy the mirror window retires is never also moved", () => {
    const plan = planFor({
      recorded: november,
      observedId: "occurrence-old",
      listedWindow: {
        start: instant("2025-10-01T00:00:00.000Z"),
        end: instant("2026-12-31T00:00:00.000Z"),
      },
    });

    expect(intentKinds(plan)).toEqual(["create"]);
    expect(plan.tombstones.map((tombstone) => tombstone.cause)).toEqual(["outsideMirrorWindow"]);
  });
});
