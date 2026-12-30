import type { DryRunClock } from "../../../src/dry-run/runtime/clock";

interface PendingTimer {
  readonly dueAt: number;
  readonly order: number;
  readonly run: () => void;
}

const MICROTASK_ROUNDS = 40;

const settleMicrotasks = async (): Promise<void> => {
  for (let round = 0; round < MICROTASK_ROUNDS; round += 1) {
    await Promise.resolve();
  }
};

const createFakeClock = (startsAt = new Date("2026-01-01T00:00:00.000Z")) => {
  let elapsed = 0;
  let order = 0;
  let timers: PendingTimer[] = [];

  const clock: DryRunClock = {
    after: (delayMs, run) => {
      order += 1;
      const timer: PendingTimer = { dueAt: elapsed + delayMs, order, run };
      timers.push(timer);
      return () => {
        timers = timers.filter((pending) => pending !== timer);
      };
    },
    elapsedMs: () => elapsed,
    now: () => new Date(startsAt.getTime() + elapsed),
  };

  const nextDue = (until: number): PendingTimer | null => {
    const [next] = timers
      .filter((timer) => timer.dueAt <= until)
      .toSorted((first, second) => first.dueAt - second.dueAt || first.order - second.order);
    return next ?? null;
  };

  const advance = async (durationMs: number): Promise<void> => {
    const until = elapsed + durationMs;
    await settleMicrotasks();
    let timer = nextDue(until);
    while (timer) {
      const due = timer;
      timers = timers.filter((pending) => pending !== due);
      elapsed = Math.max(elapsed, due.dueAt);
      due.run();
      await settleMicrotasks();
      timer = nextDue(until);
    }
    elapsed = Math.max(elapsed, until);
  };

  return {
    advance,
    burn: (durationMs: number): void => {
      elapsed += durationMs;
    },
    clock,
    pendingTimers: () => timers.length,
  };
};

export { createFakeClock, settleMicrotasks };
