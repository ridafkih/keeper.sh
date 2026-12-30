import type {
  DeleteResult,
  MaterializedSyncableEvent,
  PushResult,
  RemoteEvent,
  SyncOperation,
} from "../types";
import type { EventMapping } from "../events/mappings";
import type { MappingUpdate, ReconciliationScope, StaleReasonCounts } from "../sync/operations";
import type { CalendarSyncProvider, EventUpdate, PendingChanges } from "./types";

type ProviderWritePhase = "operation" | "undo";

type ProviderWriteOutcome<Result> =
  | { readonly kind: "settled"; readonly results: readonly Result[] }
  | { readonly kind: "rejected"; readonly errorName: string };

type ObservedProviderWrite =
  | {
    readonly kind: "push";
    readonly phase: ProviderWritePhase;
    readonly sequence: number;
    readonly events: readonly MaterializedSyncableEvent[];
    readonly outcome: ProviderWriteOutcome<PushResult>;
  }
  | {
    readonly kind: "update";
    readonly phase: ProviderWritePhase;
    readonly sequence: number;
    readonly updates: readonly EventUpdate[];
    readonly outcome: ProviderWriteOutcome<PushResult>;
  }
  | {
    readonly kind: "delete";
    readonly phase: ProviderWritePhase;
    readonly sequence: number;
    readonly deleteIds: readonly string[];
    readonly outcome: ProviderWriteOutcome<DeleteResult>;
  };

interface SyncRunDecision {
  readonly localEvents: readonly MaterializedSyncableEvent[];
  readonly existingMappings: readonly EventMapping[];
  readonly remoteEvents: readonly RemoteEvent[];
  readonly scope: ReconciliationScope;
  readonly operations: readonly SyncOperation[];
  readonly mappingUpdates: readonly MappingUpdate[];
  readonly staleMappingIds: readonly string[];
  readonly staleReasonCounts: StaleReasonCounts;
}

interface SyncRunObserver {
  readonly decided: (decision: SyncRunDecision) => void;
  readonly wrote: (write: ObservedProviderWrite) => void;
  readonly recorded: (changes: PendingChanges) => void;
}

const UNNAMED_ERROR = "UnnamedError";

const nextSequenceByObserver = new WeakMap<SyncRunObserver, number>();

const takeSequence = (observer: SyncRunObserver): number => {
  const sequence = nextSequenceByObserver.get(observer) ?? 0;
  nextSequenceByObserver.set(observer, sequence + 1);
  return sequence;
};

const nameError = (error: unknown): string => {
  try {
    if (error instanceof Error) {
      return error.constructor.name;
    }
    return UNNAMED_ERROR;
  } catch {
    return UNNAMED_ERROR;
  }
};

const guardSyncRunObserver = (observer: SyncRunObserver): SyncRunObserver => {
  let tripped = false;

  const trip = (): void => {
    tripped = true;
  };

  const attempt = (notify: () => unknown): void => {
    if (tripped) {
      return;
    }
    try {
      const returned = notify();
      if (returned instanceof Promise) {
        returned.catch(trip);
      }
    } catch {
      trip();
    }
  };

  return {
    decided: (decision) => attempt(() => observer.decided(decision)),
    recorded: (changes) => attempt(() => observer.recorded(changes)),
    wrote: (write) => attempt(() => observer.wrote(write)),
  };
};

const reportSettlement = async <Result>(
  pending: Promise<Result[]>,
  report: (outcome: ProviderWriteOutcome<Result>) => void,
): Promise<void> => {
  try {
    report({ kind: "settled", results: await pending });
  } catch (error) {
    report({ errorName: nameError(error), kind: "rejected" });
  }
};

const callProvider = <Result>(
  call: () => Promise<Result[]>,
  report: (outcome: ProviderWriteOutcome<Result>) => void,
): Promise<Result[]> => {
  try {
    const pending = call();
    reportSettlement(pending, report);
    return pending;
  } catch (error) {
    report({ errorName: nameError(error), kind: "rejected" });
    throw error;
  }
};

const observeProviderWrites = (
  provider: CalendarSyncProvider,
  observer: SyncRunObserver,
  phase: ProviderWritePhase,
): CalendarSyncProvider => {
  const { updateEvents } = provider;
  const { wrote } = guardSyncRunObserver(observer);

  return {
    ...provider,
    deleteEvents: (deleteIds) => {
      const sequence = takeSequence(observer);
      return callProvider(
        () => provider.deleteEvents(deleteIds),
        (outcome) => wrote({ deleteIds, kind: "delete", outcome, phase, sequence }),
      );
    },
    pushEvents: (events) => {
      const sequence = takeSequence(observer);
      return callProvider(
        () => provider.pushEvents(events),
        (outcome) => wrote({ events, kind: "push", outcome, phase, sequence }),
      );
    },
    ...(updateEvents && {
      updateEvents: (updates: EventUpdate[]) => {
        const sequence = takeSequence(observer);
        return callProvider(
          () => updateEvents.call(provider, updates),
          (outcome) => wrote({ kind: "update", outcome, phase, sequence, updates }),
        );
      },
    }),
  };
};

export { guardSyncRunObserver, observeProviderWrites };
export type {
  ObservedProviderWrite,
  ProviderWriteOutcome,
  ProviderWritePhase,
  SyncRunDecision,
  SyncRunObserver,
};
