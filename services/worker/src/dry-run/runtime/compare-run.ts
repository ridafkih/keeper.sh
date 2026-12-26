import type { Fingerprinter, KitRun, RunCapture, RunRecord, RunStatus } from "../contract";
import type { DryRunEngine } from "./engine-contract";
import { errorNameOf } from "./error-name";
import { DryRunStoppedError, runInSlices, startSliceMeter } from "./slices";
import type { SliceOptions } from "./slices";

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

const replayCapture = async (
  capture: RunCapture,
  comparable: ComparableRun,
  options: CompareRunOptions,
): Promise<RunComparison> => {
  const { engine, fingerprinter, queuedMs, slices } = options;
  const asOf = comparable.context.localReadAt;
  const mapping = startSliceMeter();
  const outcome = await runInSlices(engine.mapRunCapture(capture, asOf), mapping, slices);
  if (outcome.kind === "unmappable") {
    return {
      result: "uncompared",
      record: engine.composeStatusRecord({
        capture,
        status: "kit_refused",
        detail: outcome.reason,
      }),
    };
  }
  const mapped = outcome.run;
  const planning = startSliceMeter();
  const kit = await runInSlices(engine.planMappedRun(mapped), planning, slices);
  const composing = startSliceMeter();
  const { parts, summary } = await runInSlices(
    engine.composeRunRecord({
      capture,
      mapped,
      kit,
      fingerprinter,
      timings: {
        mapMs: roundDuration(mapping.workedMs),
        planMs: roundDuration(planning.workedMs),
        longestSliceMs: roundDuration(Math.max(mapping.longestMs, planning.longestMs)),
        queuedMs: roundDuration(queuedMs),
      },
      asOf,
    }),
    composing,
    slices,
  );
  const record: RunRecord = {
    parts,
    summary: {
      ...summary,
      "dry_run.compose_ms": roundDuration(composing.workedMs),
      "dry_run.longest_slice_ms": roundDuration(
        Math.max(mapping.longestMs, planning.longestMs, composing.longestMs),
      ),
    },
  };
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
  try {
    return await replayCapture(capture, examined, options);
  } catch (error) {
    if (error instanceof DryRunStoppedError) {
      throw error;
    }
    return {
      result: "failed",
      record: composeStatusRecord({
        capture,
        status: "recorder_failed",
        detail: errorNameOf(error),
      }),
    };
  }
};

export { compareRun, examineCapture };
export type { CompareRunOptions, RunComparison };
