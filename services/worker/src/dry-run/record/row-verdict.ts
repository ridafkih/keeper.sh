import type { KitRun, RowSeed } from "../contract";
import type { KitPlan, PlannedSpan } from "./kit-plan";
import { plansAnotherTime } from "./kit-plan";
import { labelOf } from "./labels";
import type { LiveRowOutcome } from "./live-outcomes";
import type { LivePlan } from "./live-plan";
import type { RowIndex } from "./row-index";
import type { JudgedOutcome, JudgementBasis } from "./safety-checks";
import { checksOf } from "./safety-checks";
import type {
  CheckCode,
  ContentField,
  KitAction,
  Label,
  LiveAction,
  LiveReason,
  UndecidableCause,
} from "./vocabulary";

interface RowVerdict {
  readonly seed: RowSeed;
  readonly liveAction: LiveAction;
  readonly liveReasons: readonly LiveReason[];
  readonly liveContentFields: readonly ContentField[];
  readonly livePairedEventId: string | null;
  readonly live: LiveRowOutcome;
  readonly kitAction: KitAction;
  readonly kitCause: string | null;
  readonly kitPairedEventId: string | null;
  readonly kitPlannedSpan: PlannedSpan | null;
  readonly kitPlansAnotherTime: boolean;
  readonly sourceObserved: string | null;
  readonly liveChecks: readonly CheckCode[];
  readonly kitChecks: readonly CheckCode[];
  readonly label: Label;
}

interface VerdictContext {
  readonly index: RowIndex;
  readonly basis: JudgementBasis;
  readonly livePlan: LivePlan;
  readonly liveJudged: JudgedOutcome | null;
  readonly outcomeOf: (row: RowSeed) => LiveRowOutcome;
  readonly kitPlan: KitPlan | null;
  readonly kitJudged: JudgedOutcome | null;
  readonly undecidable: UndecidableCause | null;
}

interface KitView {
  readonly action: KitAction;
  readonly cause: string | null;
  readonly pairedEventId: string | null;
  readonly plannedSpan: PlannedSpan | null;
}


const undecidableCauseOf = (kit: KitRun | null): UndecidableCause | null => {
  if (!kit) {
    return "not_mapped";
  }
  if (kit.kind === "planned") {
    return null;
  }
  return `kit_${kit.kind}`;
};

const kitViewOf = (seed: RowSeed, context: VerdictContext): KitView => {
  if (seed.setAside !== null) {
    return { action: "none", cause: seed.setAside, pairedEventId: null, plannedSpan: null };
  }
  if (!context.kitPlan) {
    return { action: "none", cause: context.undecidable, pairedEventId: null, plannedSpan: null };
  }
  const planned = context.kitPlan.rows.get(seed.key);
  if (planned) {
    return planned;
  }
  return {
    action: "none",
    cause: context.kitPlan.pairedEvents.get(seed.event?.id ?? "") ?? null,
    pairedEventId: null,
    plannedSpan: null,
  };
};

const liveReasonsOf = (seed: RowSeed, plan: LivePlan): readonly LiveReason[] => {
  const planned = plan.rows.get(seed.key);
  if (planned) {
    return planned.reasons;
  }
  if (seed.mapping || !seed.event) {
    return [];
  }
  const pairing = plan.pairedEvents.get(seed.event.id);
  if (!pairing) {
    return [];
  }
  return [pairing];
};

const liveChecksOf = (seed: RowSeed, context: VerdictContext): readonly CheckCode[] => {
  if (!context.liveJudged) {
    return [];
  }
  return checksOf(seed, context.liveJudged, context.basis);
};

const kitChecksOf = (seed: RowSeed, context: VerdictContext): readonly CheckCode[] => {
  if (!context.kitJudged || seed.setAside !== null) {
    return [];
  }
  return checksOf(seed, context.kitJudged, context.basis);
};

const verdictOf = (seed: RowSeed, context: VerdictContext): RowVerdict => {
  const planned = context.livePlan.rows.get(seed.key);
  const liveAction = planned?.action ?? "none";
  const liveReasons = liveReasonsOf(seed, context.livePlan);
  const kit = kitViewOf(seed, context);
  const ownEventId = seed.mapping?.syncEventId ?? seed.event?.id ?? null;
  const livePairedEventId = planned?.pairedEventId ?? ownEventId;
  const kitPairedAnotherEvent = kit.pairedEventId !== null
    && kit.pairedEventId !== livePairedEventId;
  const comparedEventId = planned?.pairedEventId ?? kit.pairedEventId;
  const kitPlansAnotherTime = plansAnotherTime(kit, seed, context.index);
  let { sourceObserved } = seed;
  if (comparedEventId !== null && comparedEventId !== ownEventId) {
    sourceObserved = context.index.contentOfEvent(comparedEventId) ?? sourceObserved;
  }
  return {
    kitAction: kit.action,
    kitCause: kit.cause,
    kitChecks: kitChecksOf(seed, context),
    kitPairedEventId: kit.pairedEventId,
    kitPlannedSpan: kit.plannedSpan,
    kitPlansAnotherTime,
    label: labelOf({
      kitAction: kit.action,
      kitCause: kit.cause,
      kitPairedAnotherEvent,
      kitPlansAnotherTime,
      liveAction,
      liveReasons,
      sourceChanged: sourceObserved !== null
        && seed.sourceBaseline !== null
        && sourceObserved !== seed.sourceBaseline,
    }),
    live: context.outcomeOf(seed),
    liveAction,
    liveChecks: liveChecksOf(seed, context),
    liveContentFields: planned?.contentFields ?? [],
    livePairedEventId,
    liveReasons,
    seed,
    sourceObserved,
  };
};

export { undecidableCauseOf, verdictOf };
export type { RowVerdict, VerdictContext };
