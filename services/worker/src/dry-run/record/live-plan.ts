import type {
  EventMapping,
  MappingUpdate,
  MaterializedSyncableEvent,
  RemoteEvent,
  StaleReasonCounts,
  SyncOperation,
  SyncRunDecision,
} from "@keeper.sh/calendar";
import {
  identifyStaleMappings,
  matchRemoteEventsToMappings,
  overlapsTimeWindow,
} from "@keeper.sh/calendar";
import type { DryRunWork, RowKey, RowSeed } from "../contract";
import { textOfEvent } from "../event-text";
import { visitPaced } from "./pace";
import type { RowIndex } from "./row-index";
import type { ContentField, LiveAction, LiveReason } from "./vocabulary";

interface LiveRowPlan {
  readonly action: LiveAction;
  readonly reasons: readonly LiveReason[];
  readonly contentFields: readonly ContentField[];
  readonly pairedEventId: string | null;
  readonly operation: SyncOperation | null;
}

interface LivePlan {
  readonly rows: ReadonlyMap<RowKey, LiveRowPlan>;
  readonly pairedEvents: ReadonlyMap<string, LiveReason>;
  readonly createsByEvent: ReadonlyMap<string, number>;
  readonly unaccounted: number;
  readonly reasonMismatch: number;
}

type ReplaceOperation = Extract<SyncOperation, { type: "replace" }>;
type RemoveOperation = Extract<SyncOperation, { type: "remove" }>;
type RemoteByMapping = Map<string, RemoteEvent>;

const comparedCounts = [
  "localHashChanged",
  "occurrenceReassigned",
  "remoteAvailabilityChanged",
  "remoteContentChanged",
  "remoteContentAllDayChanged",
  "remoteContentDescriptionChanged",
  "remoteContentLocationChanged",
  "remoteContentSummaryChanged",
  "remoteMissing",
  "remoteTimeChanged",
] as const satisfies readonly (keyof StaleReasonCounts)[];
type ComparedCounts = Record<(typeof comparedCounts)[number], number>;

const reasonByCount = {
  localHashChanged: "local_changed",
  remoteAvailabilityChanged: "copy_availability",
  remoteContentChanged: "copy_content",
  remoteMissing: "copy_missing",
  remoteTimeChanged: "copy_time",
} as const satisfies Partial<Record<keyof StaleReasonCounts, LiveReason>>;

const contentFieldByCount = {
  remoteContentAllDayChanged: "all_day",
  remoteContentDescriptionChanged: "description",
  remoteContentLocationChanged: "location",
  remoteContentSummaryChanged: "title",
} as const satisfies Partial<Record<keyof StaleReasonCounts, ContentField>>;

const noCounts = (): ComparedCounts => ({
  localHashChanged: 0,
  occurrenceReassigned: 0,
  remoteAvailabilityChanged: 0,
  remoteContentAllDayChanged: 0,
  remoteContentChanged: 0,
  remoteContentDescriptionChanged: 0,
  remoteContentLocationChanged: 0,
  remoteContentSummaryChanged: 0,
  remoteMissing: 0,
  remoteTimeChanged: 0,
});

const staleCountsOf = (
  mapping: EventMapping,
  event: MaterializedSyncableEvent,
  remotes: RemoteByMapping,
  decision: SyncRunDecision,
): StaleReasonCounts =>
  identifyStaleMappings(
    [{ ...mapping, syncEventId: event.id }],
    new Set([event.id]),
    remotes,
    new Map([[event.id, event]]),
    decision.scope.authoritativeMappingIds,
  ).staleReasonCounts;

const reasonsOfCounts = (counts: StaleReasonCounts): readonly LiveReason[] =>
  comparedCounts.flatMap((field): readonly LiveReason[] => {
    if (field in reasonByCount && counts[field] > 0) {
      return [reasonByCount[field as keyof typeof reasonByCount]];
    }
    return [];
  });

const contentFieldsOfCounts = (counts: StaleReasonCounts): readonly ContentField[] =>
  comparedCounts.flatMap((field): readonly ContentField[] => {
    if (field in contentFieldByCount && counts[field] > 0) {
      return [contentFieldByCount[field as keyof typeof contentFieldByCount]];
    }
    return [];
  });

const fieldsUnlikeTheCopy = (
  mapping: EventMapping,
  event: MaterializedSyncableEvent | null,
  remotes: RemoteByMapping,
  decision: SyncRunDecision,
): readonly ContentField[] => {
  if (!event) {
    return [];
  }
  return contentFieldsOfCounts(
    staleCountsOf({ ...mapping, remoteContentHash: null }, event, remotes, decision),
  );
};

const textWrittenBy = (operation: SyncOperation): number => {
  if (operation.type !== "replace") {
    return 0;
  }
  return textOfEvent(operation.event);
};

const removalReasonOf = (row: RowSeed, decision: SyncRunDecision): LiveReason => {
  const { mapping } = row;
  if (!mapping) {
    return "unclaimed_copy";
  }
  const { configuredSourceCalendarIds, requestedWindow } = decision.scope;
  if (!overlapsTimeWindow(mapping, requestedWindow.timeMin, requestedWindow.timeMax)) {
    return "left_window";
  }
  if (
    mapping.sourceCalendarId === null
    || configuredSourceCalendarIds && !configuredSourceCalendarIds.has(mapping.sourceCalendarId)
  ) {
    return "source_unmapped";
  }
  return "source_absent";
};

const learnedReasonsOf = (
  mapping: EventMapping,
  update: SyncRunDecision["mappingUpdates"][number],
): readonly LiveReason[] => {
  const reasons: LiveReason[] = [];
  if (update.deleteIdentifier !== mapping.deleteIdentifier) {
    reasons.push("delete_id_learned");
  }
  if (update.syncEventId !== mapping.syncEventId) {
    reasons.push("identity_learned");
  }
  return reasons;
};

const planLiveRows = function* planLiveRows(
  decision: SyncRunDecision,
  index: RowIndex,
): DryRunWork<LivePlan> {
  const rows = new Map<RowKey, LiveRowPlan>();
  const pairedEvents = new Map<string, LiveReason>();
  const createsByEvent = new Map<string, number>();
  const counts = noCounts();
  const remotes = matchRemoteEventsToMappings(
    [...decision.existingMappings],
    [...decision.remoteEvents],
  );
  let unaccounted = 0;
  yield;

  const claim = (row: RowSeed | null, plan: LiveRowPlan): boolean => {
    if (!row || rows.has(row.key)) {
      unaccounted += 1;
      return false;
    }
    rows.set(row.key, plan);
    return true;
  };

  const planReplacement = (operation: ReplaceOperation): void => {
    const row = index.mappingRow(operation.staleMappingId);
    if (!row?.mapping) {
      unaccounted += 1;
      return;
    }
    const { event } = operation;
    const reidentified = event.id !== row.mapping.syncEventId;
    const staleCounts = staleCountsOf(row.mapping, event, remotes, decision);
    if (reidentified) {
      counts.occurrenceReassigned += 1;
    } else {
      for (const field of comparedCounts) {
        counts[field] += staleCounts[field];
      }
    }
    const reasons = [...reasonsOfCounts(staleCounts)];
    if (reidentified) {
      reasons.push("reidentified");
    }
    const claimed = claim(row, {
      action: "write",
      contentFields: contentFieldsOfCounts(staleCounts),
      operation,
      pairedEventId: event.id,
      reasons,
    });
    if (claimed && reidentified) {
      pairedEvents.set(event.id, "reidentified");
    }
  };

  const removedRowOf = (operation: RemoveOperation): RowSeed | null => {
    if (operation.mappingId) {
      return index.mappingRow(operation.mappingId);
    }
    return index
      .copyRowsOfRemote(operation.uid, operation.deleteId)
      .find((candidate) => !rows.has(candidate.key)) ?? null;
  };

  const planRemoval = (operation: RemoveOperation): void => {
    const row = removedRowOf(operation);
    if (!row) {
      unaccounted += 1;
      return;
    }
    claim(row, {
      action: "delete",
      contentFields: [],
      operation,
      pairedEventId: null,
      reasons: [removalReasonOf(row, decision)],
    });
  };

  yield* visitPaced(decision.operations, (operation) => {
    switch (operation.type) {
      case "add": {
        const { event } = operation;
        createsByEvent.set(event.id, (createsByEvent.get(event.id) ?? 0) + 1);
        claim(index.eventRow(event.id), {
          action: "create",
          contentFields: [],
          operation,
          pairedEventId: event.id,
          reasons: [],
        });
        return;
      }
      case "replace": {
        planReplacement(operation);
        return;
      }
      default: {
        planRemoval(operation);
      }
    }
  }, textWrittenBy);

  const eventRecordedBy = ({ id, syncEventId }: MappingUpdate): MaterializedSyncableEvent | null => {
    const row = index.mappingRow(id);
    if (row?.mapping?.syncEventId === syncEventId) {
      return row.event;
    }
    return index.eventRow(syncEventId)?.event ?? null;
  };

  yield* visitPaced(decision.mappingUpdates, (update) => {
    const row = index.mappingRow(update.id);
    if (!row?.mapping) {
      unaccounted += 1;
      return;
    }
    const claimed = claim(row, {
      action: "bookkeeping",
      contentFields: fieldsUnlikeTheCopy(
        row.mapping,
        eventRecordedBy(update),
        remotes,
        decision,
      ),
      operation: null,
      pairedEventId: update.syncEventId,
      reasons: learnedReasonsOf(row.mapping, update),
    });
    if (claimed && update.syncEventId !== row.mapping.syncEventId) {
      pairedEvents.set(update.syncEventId, "identity_learned");
    }
  }, (update) => textOfEvent(eventRecordedBy(update)));

  const reasonMismatch = comparedCounts.filter(
    (field) => counts[field] !== decision.staleReasonCounts[field],
  ).length;
  return { createsByEvent, pairedEvents, reasonMismatch, rows, unaccounted };
};

export { planLiveRows };
export type { LivePlan, LiveRowPlan };
