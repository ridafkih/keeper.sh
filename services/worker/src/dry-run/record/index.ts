import type {
  DryRunWork,
  Fingerprinter,
  KitRun,
  MappedRun,
  PhaseTimings,
  RowSeed,
  RunCapture,
  RunRecord,
  RunStatus,
  SetAsideReason,
} from "../contract";
import { digestPlans } from "./digests";
import { encodeRow } from "./encode-row";
import type { KitPlan } from "./kit-plan";
import { planKitRows } from "./kit-plan";
import { listLiveOnlyRows } from "./live-only-rows";
import { followLiveSteps } from "./live-outcomes";
import type { LivePlan } from "./live-plan";
import { planLiveRows } from "./live-plan";
import { visitPaced } from "./pace";
import { composeParts } from "./parts";
import type { RowIndex } from "./row-index";
import { indexRows } from "./row-index";
import { selectRows } from "./row-selection";
import type { RowVerdict } from "./row-verdict";
import { undecidableCauseOf, verdictOf } from "./row-verdict";
import type { JudgedOutcome, JudgementBasis } from "./safety-checks";
import { judgePlan, judgeableKitPlan, judgeableLivePlan } from "./safety-checks";
import type { StatusCapture, UncomparedOutcome } from "./summary";
import { composeStatusSummary, composeSummary, uncomparedOutcomeOf } from "./summary";

interface RunRecordRequest {
  readonly capture: RunCapture;
  readonly mapped: MappedRun;
  readonly kit: KitRun;
  readonly fingerprinter: Fingerprinter;
  readonly timings: PhaseTimings;
  readonly asOf: Date;
}

interface LiveOnlyRecordRequest {
  readonly capture: RunCapture;
  readonly status: Exclude<RunStatus, "compared">;
  readonly detail: string | null;
  readonly fingerprinter: Fingerprinter;
  readonly timings: PhaseTimings;
  readonly asOf: Date;
}

interface StatusRecordRequest {
  readonly capture: StatusCapture;
  readonly status: Exclude<RunStatus, "compared">;
  readonly detail: string | null;
}

const composeStatusRecord = ({ capture, detail, status }: StatusRecordRequest): RunRecord => ({
  parts: [],
  summary: composeStatusSummary(capture, status, detail),
});

const composeUndecidedRecord = (capture: RunCapture): RunRecord => {
  if (capture.skipReason) {
    return composeStatusRecord({ capture, detail: null, status: "live_skipped" });
  }
  const detail = capture.finish?.errorName ?? null;
  if (capture.context?.sourceCalendarsChangedDuringRead) {
    return composeStatusRecord({ capture, detail, status: "sources_changed" });
  }
  if (capture.finish?.superseded) {
    return composeStatusRecord({ capture, detail, status: "live_superseded" });
  }
  return composeStatusRecord({ capture, detail, status: "live_read_failed" });
};

interface RecordedRun {
  readonly asOf: Date;
  readonly capture: RunCapture;
  readonly fingerprinter: Fingerprinter;
  readonly foreignRemoteCount: number;
  readonly planning: { readonly kit: KitRun; readonly mapped: MappedRun } | null;
  readonly rows: readonly RowSeed[];
  readonly substitutions: readonly string[];
  readonly timings: PhaseTimings;
  readonly uncompared: UncomparedOutcome | null;
}

const planKit = function* planKit(
  { planning }: RecordedRun,
  index: RowIndex,
): DryRunWork<KitPlan | null> {
  if (planning?.kit.kind !== "planned") {
    return null;
  }
  return yield* planKitRows(planning.kit.catalog, planning.mapped, index);
};

const judgeKit = function* judgeKit(
  rows: readonly RowSeed[],
  kitPlan: KitPlan | null,
  basis: JudgementBasis,
): DryRunWork<JudgedOutcome | null> {
  if (!kitPlan) {
    return null;
  }
  return yield* judgePlan(rows, judgeableKitPlan(kitPlan), basis);
};

const judgeLive = function* judgeLive(
  { planning, rows }: RecordedRun,
  livePlan: LivePlan,
  basis: JudgementBasis,
): DryRunWork<JudgedOutcome | null> {
  if (!planning) {
    return null;
  }
  return yield* judgePlan(rows, judgeableLivePlan(livePlan), basis);
};

const recordRows = function* recordRows(run: RecordedRun): DryRunWork<RunRecord> {
  const { capture, fingerprinter, planning, rows } = run;
  const { context, decision } = capture;
  if (!context || !decision) {
    return composeUndecidedRecord(capture);
  }
  const index = yield* indexRows(rows);
  const livePlan = yield* planLiveRows(decision, index);
  const outcomeOf = yield* followLiveSteps(capture, livePlan);
  const kitPlan = yield* planKit(run, index);
  const basis = { index, readWholeWindow: !decision.scope.authoritativeMappingIds };

  const verdictContext = {
    basis,
    index,
    kitJudged: yield* judgeKit(rows, kitPlan, basis),
    kitPlan,
    liveJudged: yield* judgeLive(run, livePlan, basis),
    livePlan,
    outcomeOf,
    undecidable: undecidableCauseOf(planning?.kit ?? null),
  };
  const verdicts: RowVerdict[] = [];
  const setAside: SetAsideReason[] = [];
  let coveredMappings = 0;
  yield* visitPaced(rows, (row) => {
    verdicts.push(verdictOf(row, verdictContext));
    if (row.setAside !== null) {
      setAside.push(row.setAside);
    }
    if (row.mapping && row.facts.has("copy_covered")) {
      coveredMappings += 1;
    }
  });

  const selection = yield* selectRows(verdicts);
  const encodedRows: string[] = [];
  yield* visitPaced(selection.logged, (verdict) => {
    encodedRows.push(encodeRow(verdict, index, fingerprinter));
  });
  const parts = yield* composeParts(capture, encodedRows);
  const digests = yield* digestPlans(verdicts, index, fingerprinter);

  return {
    parts,
    summary: composeSummary({
      asOf: run.asOf,
      capture,
      context,
      decision,
      digests,
      fingerprinter,
      foreignRemoteCount: run.foreignRemoteCount,
      kit: planning?.kit ?? null,
      kitPlan,
      livePlan,
      partCount: parts.length,
      rowFacts: { coveredMappings, setAside },
      selection,
      substitutions: run.substitutions,
      timings: run.timings,
      uncompared: run.uncompared,
      verdicts,
    }),
  };
};

const composeRunRecord = function* composeRunRecord(
  request: RunRecordRequest,
): DryRunWork<RunRecord> {
  const { asOf, capture, fingerprinter, kit, mapped, timings } = request;
  return yield* recordRows({
    asOf,
    capture,
    fingerprinter,
    foreignRemoteCount: mapped.foreignRemoteCount,
    planning: { kit, mapped },
    rows: mapped.rows,
    substitutions: mapped.substitutions,
    timings,
    uncompared: uncomparedOutcomeOf(kit),
  });
};

const composeLiveOnlyRecord = function* composeLiveOnlyRecord(
  request: LiveOnlyRecordRequest,
): DryRunWork<RunRecord> {
  const { asOf, capture, detail, fingerprinter, status, timings } = request;
  if (!capture.decision) {
    return composeStatusRecord({ capture, detail, status });
  }
  const { foreignRemoteCount, rows } = yield* listLiveOnlyRows(capture.decision);
  return yield* recordRows({
    asOf,
    capture,
    fingerprinter,
    foreignRemoteCount,
    planning: null,
    rows,
    substitutions: [],
    timings,
    uncompared: { detail, status },
  });
};

export { composeLiveOnlyRecord, composeRunRecord, composeStatusRecord };
export { createFingerprinter } from "./fingerprinter";
export type { LiveOnlyRecordRequest, RunRecordRequest, StatusRecordRequest };
