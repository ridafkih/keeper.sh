import type {
  DryRunWork,
  Fingerprinter,
  KitRun,
  MappedRun,
  PhaseTimings,
  RunCapture,
  RunRecord,
  RunStatus,
} from "../contract";
import { digestPlans } from "./digests";
import { encodeRow } from "./encode-row";
import type { KitPlan } from "./kit-plan";
import { planKitRows } from "./kit-plan";
import { followLiveSteps } from "./live-outcomes";
import { planLiveRows } from "./live-plan";
import { visitPaced } from "./pace";
import { composeParts } from "./parts";
import type { RowIndex } from "./row-index";
import { indexRows } from "./row-index";
import { selectRows } from "./row-selection";
import type { RowVerdict } from "./row-verdict";
import { undecidableCauseOf, verdictOf } from "./row-verdict";
import type { JudgedPlan } from "./safety-checks";
import { judgeableKitPlan, judgeableLivePlan } from "./safety-checks";
import type { StatusCapture } from "./summary";
import { composeStatusSummary, composeSummary } from "./summary";

interface RunRecordRequest {
  readonly capture: RunCapture;
  readonly mapped: MappedRun;
  readonly kit: KitRun;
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

const planKit = function* planKit(
  { kit, mapped }: RunRecordRequest,
  index: RowIndex,
): DryRunWork<KitPlan | null> {
  if (kit.kind !== "planned") {
    return null;
  }
  return yield* planKitRows(kit.catalog, mapped, index);
};

const judgedKitPlanOf = (kitPlan: KitPlan | null): JudgedPlan | null => {
  if (!kitPlan) {
    return null;
  }
  return judgeableKitPlan(kitPlan);
};

const composeRunRecord = function* composeRunRecord(
  request: RunRecordRequest,
): DryRunWork<RunRecord> {
  const { asOf, capture, fingerprinter, kit, mapped, timings } = request;
  const { context, decision } = capture;
  if (!context || !decision) {
    return composeUndecidedRecord(capture);
  }

  const index = yield* indexRows(mapped.rows);
  const livePlan = yield* planLiveRows(decision, index);
  const outcomeOf = yield* followLiveSteps(capture, livePlan);
  const kitPlan = yield* planKit(request, index);

  const verdictContext = {
    basis: { index, readWholeWindow: !decision.scope.authoritativeMappingIds },
    index,
    kitJudged: judgedKitPlanOf(kitPlan),
    kitPlan,
    liveJudged: judgeableLivePlan(livePlan),
    livePlan,
    outcomeOf,
    undecidable: undecidableCauseOf(kit),
  };
  const verdicts: RowVerdict[] = [];
  yield* visitPaced(mapped.rows, (row) => {
    verdicts.push(verdictOf(row, verdictContext));
  });

  const selection = yield* selectRows(verdicts);
  const encodedRows: string[] = [];
  yield* visitPaced(selection.logged, (verdict) => {
    encodedRows.push(encodeRow(verdict, index, fingerprinter));
  });
  const parts = yield* composeParts(capture, encodedRows);
  const digests = yield* digestPlans(verdicts, fingerprinter);

  return {
    parts,
    summary: composeSummary({
      asOf,
      capture,
      context,
      decision,
      digests,
      fingerprinter,
      kit,
      kitPlan,
      livePlan,
      mapped,
      partCount: parts.length,
      selection,
      timings,
      verdicts,
    }),
  };
};

export { composeRunRecord, composeStatusRecord };
export { createFingerprinter } from "./fingerprinter";
export type { RunRecordRequest, StatusRecordRequest };
