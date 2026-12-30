import type {
  DryRunWork,
  Fingerprinter,
  KitRun,
  PhaseTimings,
  RunCapture,
  RunRecord,
  RunStatus,
} from "../contract";
import type { DryRunEngine } from "./engine-contract";
import { errorNameOf } from "./error-name";
import { DryRunStoppedError, runInSlices, startSliceMeter } from "./slices";
import type { SliceMeter, SliceOptions } from "./slices";

type UncomparedStatus = Exclude<RunStatus, "compared">;

interface UncomparedRun {
  readonly detail: string | null;
  readonly status: UncomparedStatus;
}

interface ComparableRun {
  readonly context: NonNullable<RunCapture["context"]>;
}

interface RunComparison {
  readonly result: "compared" | "failed" | "uncompared";
  readonly record: RunRecord;
}

interface PhaseMeters {
  readonly mapping: SliceMeter;
  readonly planning: SliceMeter;
}

interface CompareRunOptions {
  readonly engine: DryRunEngine;
  readonly fingerprinter: Fingerprinter;
  readonly queuedMs: number;
  readonly slices: SliceOptions;
}

const examineCapture = (capture: RunCapture): ComparableRun | UncomparedRun => {
  const { context, decision, finish, skipReason } = capture;
  if (skipReason) {
    return { status: "live_skipped", detail: skipReason };
  }
  if (!context) {
    return { status: "live_read_failed", detail: finish?.errorName ?? null };
  }
  if (context.sourceCalendarsChangedDuringRead) {
    return { status: "sources_changed", detail: null };
  }
  if (decision) {
    return { context };
  }
  if (finish?.errorName) {
    return { status: "live_read_failed", detail: finish.errorName };
  }
  return { status: "live_superseded", detail: null };
};

const resultOf = (kit: KitRun): RunComparison["result"] => {
  if (kit.kind === "failed") {
    return "failed";
  }
  if (kit.kind === "refused") {
    return "uncompared";
  }
  return "compared";
};

const roundDuration = (durationMs: number): number => Math.round(durationMs * 100) / 100;

const timedRecordOf = async (
  compose: (timings: PhaseTimings) => DryRunWork<RunRecord>,
  meters: PhaseMeters,
  options: CompareRunOptions,
): Promise<RunRecord> => {
  const { mapping, planning } = meters;
  const composing = startSliceMeter();
  const { parts, summary } = await runInSlices(
    compose({
      mapMs: roundDuration(mapping.workedMs),
      planMs: roundDuration(planning.workedMs),
      longestSliceMs: roundDuration(Math.max(mapping.longestMs, planning.longestMs)),
      queuedMs: roundDuration(options.queuedMs),
    }),
    composing,
    options.slices,
  );
  return {
    parts,
    summary: {
      ...summary,
      "dry_run.compose_ms": roundDuration(composing.workedMs),
      "dry_run.longest_slice_ms": roundDuration(
        Math.max(mapping.longestMs, planning.longestMs, composing.longestMs),
      ),
    },
  };
};

const recordLiveOnly = async (
  capture: RunCapture,
  uncompared: UncomparedRun,
  asOf: Date,
  meters: PhaseMeters,
  options: CompareRunOptions,
): Promise<RunRecord> => {
  const { engine, fingerprinter } = options;
  try {
    return await timedRecordOf(
      (timings) =>
        engine.composeLiveOnlyRecord({ ...uncompared, asOf, capture, fingerprinter, timings }),
      meters,
      options,
    );
  } catch (error) {
    if (error instanceof DryRunStoppedError) {
      throw error;
    }
    return engine.composeStatusRecord({ ...uncompared, capture });
  }
};

const replayCapture = async (
  capture: RunCapture,
  asOf: Date,
  meters: PhaseMeters,
  options: CompareRunOptions,
): Promise<RunComparison> => {
  const { engine, fingerprinter, slices } = options;
  const outcome = await runInSlices(engine.mapRunCapture(capture, asOf), meters.mapping, slices);
  if (outcome.kind === "unmappable") {
    const uncompared: UncomparedRun = { detail: outcome.reason, status: "kit_refused" };
    return {
      result: "uncompared",
      record: await recordLiveOnly(capture, uncompared, asOf, meters, options),
    };
  }
  const mapped = outcome.run;
  const kit = await runInSlices(engine.planMappedRun(mapped), meters.planning, slices);
  const record = await timedRecordOf(
    (timings) =>
      engine.composeRunRecord({ asOf, capture, fingerprinter, kit, mapped, timings }),
    meters,
    options,
  );
  return { result: resultOf(kit), record };
};

const compareRun = async (
  capture: RunCapture,
  options: CompareRunOptions,
): Promise<RunComparison> => {
  const { composeStatusRecord } = options.engine;
  const examined = examineCapture(capture);
  if ("status" in examined) {
    return { result: "uncompared", record: composeStatusRecord({ capture, ...examined }) };
  }
  const asOf = examined.context.localReadAt;
  const meters: PhaseMeters = { mapping: startSliceMeter(), planning: startSliceMeter() };
  try {
    return await replayCapture(capture, asOf, meters, options);
  } catch (error) {
    if (error instanceof DryRunStoppedError) {
      throw error;
    }
    const uncompared: UncomparedRun = { detail: errorNameOf(error), status: "recorder_failed" };
    return {
      result: "failed",
      record: await recordLiveOnly(capture, uncompared, asOf, meters, options),
    };
  }
};

export { compareRun, examineCapture };
export type { CompareRunOptions, RunComparison };
