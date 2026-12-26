import type { ObservedProviderWrite, PendingChanges, SyncRunDecision } from "@keeper.sh/calendar";
import type {
  DestinationReadContext,
  DestinationRunCapture,
  DestinationRunFinish,
} from "@keeper.sh/sync";
import type { RunCapture, RunStatus } from "../contract";
import type { DryRunLimits } from "./limits";

type DroppedStatus = Extract<
  RunStatus,
  | "dropped_memory"
  | "dropped_queue_full"
  | "dropped_shutdown"
  | "dropped_stale"
  | "expired"
  | "skipped_size"
>;
type MemoryPressure = "held_rows" | "resident_memory";
type RunIdentity = Pick<RunCapture, "runId" | "jobId" | "calendarId" | "userId" | "skipReason">;
interface DropReason {
  readonly detail: MemoryPressure | null;
  readonly status: DroppedStatus;
}

type SettledCapture =
  | { readonly kind: "ready"; readonly capture: RunCapture; readonly rows: number }
  | ({ readonly kind: "dropped"; readonly identity: RunIdentity } & DropReason);

interface CaptureAttempt {
  readonly calendarId: string;
  readonly jobId: string;
  readonly userId: string;
}

interface OpenCapture {
  readonly attempt: CaptureAttempt;
  readonly beganAt: Date;
  readonly runId: string;
  context: DestinationReadContext | null;
  decision: SyncRunDecision | null;
  finish: DestinationRunFinish | null;
  isAbandoned: boolean;
  recorded: PendingChanges[];
  settled: SettledCapture | null;
  skipReason: string | null;
  writes: ObservedProviderWrite[];
}

interface CaptureStoreOptions {
  readonly createRunId: () => string;
  readonly limits: DryRunLimits;
  readonly maxRows: number;
  readonly now: () => Date;
  readonly residentBytes: () => number;
}

interface CaptureStore {
  readonly abandonAll: () => number;
  readonly begin: (attempt: CaptureAttempt) => DestinationRunCapture;
  readonly releaseRows: (rows: number) => void;
  readonly takeExpired: () => RunIdentity[];
  readonly takeSettled: (jobId: string) => SettledCapture | null;
}

const identityOf = (open: OpenCapture): RunIdentity => ({
  ...open.attempt,
  runId: open.runId,
  skipReason: open.skipReason,
});

const rowsOf = (decision: SyncRunDecision | null): number => {
  if (!decision) {
    return 0;
  }
  return decision.localEvents.length
    + decision.existingMappings.length
    + decision.remoteEvents.length;
};

const forgetEvidence = (open: OpenCapture): void => {
  open.context = null;
  open.decision = null;
  open.finish = null;
  open.recorded = [];
  open.writes = [];
};

const heldRowsOf = (settled: SettledCapture | null): number => {
  if (settled?.kind !== "ready") {
    return 0;
  }
  return settled.rows;
};

const createCaptureStore = (options: CaptureStoreOptions): CaptureStore => {
  const { createRunId, limits, maxRows, now, residentBytes } = options;
  const openByJobId = new Map<string, OpenCapture>();
  let replacedRuns: RunIdentity[] = [];
  let heldRows = 0;

  const reasonToDrop = (rows: number): DropReason | null => {
    if (rows > maxRows) {
      return { detail: null, status: "skipped_size" };
    }
    if (heldRows + rows > limits.heldRows) {
      return { detail: "held_rows", status: "dropped_memory" };
    }
    if (residentBytes() > limits.residentBytes) {
      return { detail: "resident_memory", status: "dropped_memory" };
    }
    return null;
  };

  const abandon = (open: OpenCapture): void => {
    heldRows -= heldRowsOf(open.settled);
    open.isAbandoned = true;
    open.settled = null;
    forgetEvidence(open);
  };

  const settle = (open: OpenCapture): SettledCapture => {
    const rows = rowsOf(open.decision);
    const reason = reasonToDrop(rows);
    if (reason) {
      return { kind: "dropped", identity: identityOf(open), ...reason };
    }
    heldRows += rows;
    return {
      kind: "ready",
      capture: {
        ...identityOf(open),
        beganAt: open.beganAt,
        releasedAt: now(),
        context: open.context,
        decision: open.decision,
        writes: open.writes,
        recorded: open.recorded,
        finish: open.finish,
      },
      rows,
    };
  };

  const createHandle = (open: OpenCapture): DestinationRunCapture => {
    const whileOpen = (note: () => void): void => {
      if (!open.isAbandoned && !open.settled) {
        note();
      }
    };
    return {
      runId: open.runId,
      syncObserver: {
        decided: (decision) => whileOpen(() => {
          open.decision = decision;
        }),
        recorded: (changes) => whileOpen(() => {
          open.recorded.push(changes);
        }),
        wrote: (write) => whileOpen(() => {
          open.writes.push(write);
        }),
      },
      skipped: (reason) => whileOpen(() => {
        open.skipReason = reason;
      }),
      read: (context) => whileOpen(() => {
        open.context = context;
      }),
      finished: (finish) => whileOpen(() => {
        open.finish = finish;
      }),
      released: () => whileOpen(() => {
        open.settled = settle(open);
        forgetEvidence(open);
      }),
    };
  };

  return {
    abandonAll: () => {
      const abandoned = openByJobId.size + replacedRuns.length;
      replacedRuns = [];
      for (const open of openByJobId.values()) {
        abandon(open);
      }
      openByJobId.clear();
      return abandoned;
    },
    begin: (attempt) => {
      const replaced = openByJobId.get(attempt.jobId);
      if (replaced) {
        abandon(replaced);
        replacedRuns.push(identityOf(replaced));
      }
      const open: OpenCapture = {
        attempt,
        beganAt: now(),
        runId: createRunId(),
        context: null,
        decision: null,
        finish: null,
        isAbandoned: false,
        recorded: [],
        settled: null,
        skipReason: null,
        writes: [],
      };
      openByJobId.set(attempt.jobId, open);
      return createHandle(open);
    },
    releaseRows: (rows) => {
      heldRows -= rows;
    },
    takeExpired: () => {
      const cutoff = now().getTime() - limits.captureLifetimeMs;
      const outlived = [...openByJobId.values()].filter((open) => open.beganAt.getTime() <= cutoff);
      const expired = [...replacedRuns, ...outlived.map((open) => identityOf(open))];
      replacedRuns = [];
      for (const open of outlived) {
        openByJobId.delete(open.attempt.jobId);
        abandon(open);
      }
      return expired;
    },
    takeSettled: (jobId) => {
      const settled = openByJobId.get(jobId)?.settled ?? null;
      if (settled) {
        openByJobId.delete(jobId);
      }
      return settled;
    },
  };
};

export { createCaptureStore };
export type { CaptureAttempt, CaptureStore, DropReason, RunIdentity, SettledCapture };
