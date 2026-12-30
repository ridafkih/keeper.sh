import type {
  DestinationEventReadDiagnostics,
  SyncRunObserver,
  SyncWindow,
} from "@keeper.sh/calendar";
import type { DestinationSkipReason } from "./sync-user";

interface SourceAuthorityRecord {
  readonly sourceCalendarId: string;
  readonly window: SyncWindow | null;
  readonly recordedAt: Date | null;
}

interface SuppressedNativeDuplicate {
  readonly eventId: string;
  readonly eventStateId: string | null;
  readonly startTime: Date;
}

interface DestinationReadContext {
  readonly destination: {
    readonly accountId: string;
    readonly calendarId: string;
    readonly provider: string;
    readonly userId: string;
  };
  readonly requestedWindow: SyncWindow;
  readonly authoritativeWindow: SyncWindow | null;
  readonly sources: readonly SourceAuthorityRecord[];
  readonly sourceCalendarsChangedDuringRead: boolean;
  readonly authoritativeMappingIds: ReadonlySet<string> | null;
  readonly eventReadDiagnostics: DestinationEventReadDiagnostics;
  readonly suppressedNativeDuplicateCount: number;
  readonly suppressedNativeDuplicates?: readonly SuppressedNativeDuplicate[];
  readonly localReadAt: Date;
}

interface DestinationRunFinish {
  readonly superseded: boolean;
  readonly errorName: string | null;
  readonly syncEvent: Readonly<Record<string, unknown>> | null;
}

interface DestinationRunCapture {
  readonly runId: string;
  readonly syncObserver: SyncRunObserver;
  readonly skipped: (reason: DestinationSkipReason) => void;
  readonly read: (context: DestinationReadContext) => void;
  readonly finished: (finish: DestinationRunFinish) => void;
  readonly released: () => void;
}

interface DestinationRunAttempt {
  readonly calendarId: string;
  readonly userId: string;
}

interface DestinationRunRecorder {
  readonly begin: (attempt: DestinationRunAttempt) => DestinationRunCapture | null;
}

const ignoreRecorderFailure = (_error: unknown): null => null;

const withoutThrowing = <Arguments extends unknown[]>(
  notify: (...received: Arguments) => void,
): ((...received: Arguments) => void) =>
  (...received) => {
    try {
      notify(...received);
    } catch (error) {
      ignoreRecorderFailure(error);
    }
  };

const guardCapture = (capture: DestinationRunCapture): DestinationRunCapture => ({
  runId: capture.runId,
  syncObserver: capture.syncObserver,
  skipped: withoutThrowing((reason) => capture.skipped(reason)),
  read: withoutThrowing((context) => capture.read(context)),
  finished: withoutThrowing((finish) => capture.finished(finish)),
  released: withoutThrowing(() => capture.released()),
});

const beginGuardedCapture = (
  recorder: DestinationRunRecorder | undefined,
  attempt: DestinationRunAttempt,
): DestinationRunCapture | null => {
  if (!recorder) {
    return null;
  }
  try {
    const capture = recorder.begin(attempt);
    if (!capture) {
      return null;
    }
    return guardCapture(capture);
  } catch {
    return null;
  }
};

const errorNameOf = (error: unknown): string => {
  if (error instanceof Error) {
    return error.name;
  }
  return "NonError";
};

export { beginGuardedCapture, errorNameOf };
export type {
  DestinationReadContext,
  DestinationRunAttempt,
  DestinationRunCapture,
  DestinationRunFinish,
  DestinationRunRecorder,
  SourceAuthorityRecord,
  SuppressedNativeDuplicate,
};
