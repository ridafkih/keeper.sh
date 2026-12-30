import type { DryRunClock } from "./clock";
import type { DryRunLimits } from "./limits";

type TripReason = "consecutive_failures" | "long_slice" | "repeated_long_slices";

interface Breaker {
  readonly noteFailure: () => void;
  readonly noteSlice: (sliceMs: number) => void;
  readonly noteSuccess: () => void;
}

const createBreaker = (
  limits: DryRunLimits,
  clock: Pick<DryRunClock, "elapsedMs">,
  trip: (reason: TripReason) => void,
): Breaker => {
  let consecutiveFailures = 0;
  let recentLongSlices: number[] = [];

  return {
    noteFailure: () => {
      consecutiveFailures += 1;
      if (consecutiveFailures >= limits.breakerConsecutiveFailures) {
        trip("consecutive_failures");
      }
    },
    noteSlice: (sliceMs) => {
      if (sliceMs >= limits.breakerSliceMs) {
        trip("long_slice");
        return;
      }
      if (sliceMs <= limits.longSliceMs) {
        return;
      }
      const now = clock.elapsedMs();
      recentLongSlices = [
        ...recentLongSlices.filter((at) => now - at < limits.longSliceWindowMs),
        now,
      ];
      if (recentLongSlices.length > limits.longSlicesAllowed) {
        trip("repeated_long_slices");
      }
    },
    noteSuccess: () => {
      consecutiveFailures = 0;
    },
  };
};

export { createBreaker };
export type { Breaker, TripReason };
