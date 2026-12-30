import { AsyncLocalStorage } from "node:async_hooks";

type CancelTimer = () => void;

interface DryRunClock {
  readonly after: (delayMs: number, run: () => void) => CancelTimer;
  readonly elapsedMs: () => number;
  readonly now: () => Date;
}

const createSystemClock = (): DryRunClock => {
  const runOutsideAnyJob = AsyncLocalStorage.snapshot();
  return {
    after: (delayMs, run) => {
      const timer = setTimeout(() => runOutsideAnyJob(run), delayMs);
      timer.unref();
      return () => clearTimeout(timer);
    },
    elapsedMs: () => performance.now(),
    now: () => new Date(),
  };
};

const rest = (clock: DryRunClock, delayMs: number): Promise<void> =>
  new Promise((resolve) => {
    clock.after(delayMs, resolve);
  });

export { createSystemClock, rest };
export type { CancelTimer, DryRunClock };
