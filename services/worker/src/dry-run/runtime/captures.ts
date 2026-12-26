import type { ObservedProviderWrite, PendingChanges, SyncRunDecision } from "@keeper.sh/calendar";
import type {
  DestinationReadContext,
  DestinationRunCapture,
  DestinationRunFinish,
} from "@keeper.sh/sync";
import type { RunCapture, RunStatus } from "../contract";
import { textCharactersOf } from "./held-text";
import type { DryRunLimits } from "./limits";

type DroppedStatus = Extract<
  RunStatus,
  | "recorder_failed"
  | "dropped_memory"
  | "dropped_queue_full"
  | "dropped_shutdown"
  | "dropped_stale"
  | "expired"
  | "skipped_size"
>;
type DropDetail = "held_rows" | "held_text" | "not_written" | "resident_memory" | "text";
type RunIdentity = Pick<RunCapture, "runId" | "jobId" | "calendarId" | "userId" | "skipReason">;
interface DropReason {
  readonly detail: DropDetail | null;
  readonly status: DroppedStatus;
}

interface HeldEvidence {
  readonly rows: number;
  readonly textCharacters: number;
}

type SettledCapture =
  | { readonly kind: "ready"; readonly capture: RunCapture; readonly held: HeldEvidence }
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
  readonly releaseEvidence: (held: HeldEvidence) => void;
  readonly takeExpired: () => RunIdentity[];
  readonly takeSettled: (jobId: string) => SettledCapture | null;
}

const NOTHING_HELD: HeldEvidence = { rows: 0, textCharacters: 0 };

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

const heldEvidenceOf = (settled: SettledCapture | null): HeldEvidence => {
  if (settled?.kind !== "ready") {
    return NOTHING_HELD;
  }
  return settled.held;
};

const createCaptureStore = (options: CaptureStoreOptions): CaptureStore => {
  const { createRunId, limits, maxRows, now, residentBytes } = options;
  const openByJobId = new Map<string, OpenCapture>();
  let replacedRuns: RunIdentity[] = [];
  let heldRows = 0;
  let heldTextCharacters = 0;

  const releaseEvidence = (held: HeldEvidence): void => {
    heldRows -= held.rows;
    heldTextCharacters -= held.textCharacters;
  };

  const reasonToDrop = ({ rows, textCharacters }: HeldEvidence): DropReason | null => {
    if (textCharacters > limits.runTextCharacters) {
      return { detail: "text", status: "skipped_size" };
    }
    if (heldRows + rows > limits.heldRows) {
      return { detail: "held_rows", status: "dropped_memory" };
    }
    if (heldTextCharacters + textCharacters > limits.heldTextCharacters) {
      return { detail: "held_text", status: "dropped_memory" };
    }
    if (residentBytes() > limits.residentBytes) {
      return { detail: "resident_memory", status: "dropped_memory" };
    }
    return null;
  };

  const abandon = (open: OpenCapture): void => {
    releaseEvidence(heldEvidenceOf(open.settled));
    open.isAbandoned = true;
    open.settled = null;
    forgetEvidence(open);
  };

  const settle = (open: OpenCapture): SettledCapture => {
    const rows = rowsOf(open.decision);
    if (rows > maxRows) {
      return {
        kind: "dropped",
        identity: identityOf(open),
        detail: null,
        status: "skipped_size",
      };
    }
    const held: HeldEvidence = { rows, textCharacters: textCharactersOf(open.decision) };
    const reason = reasonToDrop(held);
    if (reason) {
      return { kind: "dropped", identity: identityOf(open), ...reason };
    }
    heldRows += held.rows;
    heldTextCharacters += held.textCharacters;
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
      held,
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
    releaseEvidence,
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

export { NOTHING_HELD, createCaptureStore };
export type {
  CaptureAttempt,
  CaptureStore,
  DropReason,
  HeldEvidence,
  RunIdentity,
  SettledCapture,
};
