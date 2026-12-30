import type { DryRunWork } from "../contract";
import type { DryRunClock } from "./clock";
import { rest } from "./clock";
import type { DryRunLimits } from "./limits";

class DryRunStoppedError extends Error {
  override readonly name = "DryRunStoppedError";
}

interface SliceMeter {
  longestMs: number;
  workedMs: number;
}

interface SliceOptions {
  readonly clock: DryRunClock;
  readonly isStopped: () => boolean;
  readonly limits: DryRunLimits;
  readonly onSlice: (sliceMs: number) => void;
}

const startSliceMeter = (): SliceMeter => ({ longestMs: 0, workedMs: 0 });

const runInSlices = async <Result>(
  work: DryRunWork<Result>,
  meter: SliceMeter,
  options: SliceOptions,
): Promise<Result> => {
  const { clock, isStopped, limits, onSlice } = options;

  const measureSlice = (startedAt: number): number => {
    const sliceMs = clock.elapsedMs() - startedAt;
    meter.workedMs += sliceMs;
    meter.longestMs = Math.max(meter.longestMs, sliceMs);
    onSlice(sliceMs);
    return sliceMs;
  };

  const runOneSlice = (): { sliceMs: number; step: IteratorResult<undefined, Result> } => {
    const startedAt = clock.elapsedMs();
    try {
      let step = work.next();
      while (!step.done && clock.elapsedMs() - startedAt < limits.sliceMs) {
        step = work.next();
      }
      return { sliceMs: measureSlice(startedAt), step };
    } catch (error) {
      measureSlice(startedAt);
      throw error;
    }
  };

  while (!isStopped()) {
    const { sliceMs, step } = runOneSlice();
    await rest(clock, Math.max(limits.restMinimumMs, sliceMs * limits.restPerSlice));
    if (isStopped()) {
      break;
    }
    if (step.done) {
      return step.value;
    }
  }
  throw new DryRunStoppedError();
};

export { DryRunStoppedError, runInSlices, startSliceMeter };
export type { SliceMeter, SliceOptions };
