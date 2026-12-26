import type {
  EventMapping,
  MaterializedSyncableEvent,
  RemoteEvent,
  SyncWindow,
} from "@keeper.sh/calendar";
import {
  computeSyncOperations,
  createEditableEventContentHash,
  createSyncEventContentHash,
} from "@keeper.sh/calendar";
import type { DestinationReadContext, SourceAuthorityRecord } from "@keeper.sh/sync";
import type { Catalog } from "@keeper.sh/sync-shadow";
import { catalogShadowRun, planUnitWithReconciliation } from "@keeper.sh/sync-shadow";
import type {
  DryRunWork,
  MappedRun,
  MappingOutcome,
  RowKey,
  RowSeed,
  RunCapture,
} from "../../../src/dry-run/contract";
import { mapRunCapture } from "../../../src/dry-run/input";

const asOf = new Date("2026-06-15T12:00:00.000Z");
const requestedWindow: SyncWindow = {
  timeMax: new Date("2026-12-01T00:00:00.000Z"),
  timeMin: new Date("2026-06-01T00:00:00.000Z"),
};

const anEvent = (
  id: string,
  changes: Partial<MaterializedSyncableEvent> = {},
): MaterializedSyncableEvent => ({
  calendarId: "source-1",
  calendarName: "calendar name text",
  calendarUrl: "https://feed.example/secret",
  endTime: new Date("2026-07-01T10:00:00.000Z"),
  eventStateId: `state-${id}`,
  id,
  sourceEventUid: `${id}@source.example`,
  startTime: new Date("2026-07-01T09:00:00.000Z"),
  summary: "summary text",
  ...changes,
});

const aMappingOf = (
  event: MaterializedSyncableEvent,
  changes: Partial<EventMapping> = {},
): EventMapping => ({
  calendarId: "destination",
  deleteIdentifier: `delete-${event.id}`,
  destinationEventUid: `uid-${event.id}`,
  endTime: event.endTime,
  eventStateId: event.eventStateId ?? null,
  id: `m-${event.id}`,
  remoteAvailability: null,
  remoteContentHash: null,
  remoteEndTime: null,
  remoteStartTime: null,
  sourceCalendarId: event.calendarId,
  startTime: event.startTime,
  syncEventHash: createSyncEventContentHash(event),
  syncEventId: event.id,
  ...changes,
});

const aCopyOf = (
  mapping: EventMapping,
  event: MaterializedSyncableEvent,
  changes: Partial<RemoteEvent> = {},
): RemoteEvent => ({
  deleteId: mapping.deleteIdentifier,
  editableAvailability: "busy",
  editableContentHash: createEditableEventContentHash(event),
  endTime: mapping.endTime,
  isKeeperEvent: true,
  startTime: mapping.startTime,
  supportedAvailabilities: ["busy", "free"],
  uid: mapping.destinationEventUid,
  ...changes,
});

const aSource = (
  sourceCalendarId: string,
  changes: Partial<SourceAuthorityRecord> = {},
): SourceAuthorityRecord => ({
  recordedAt: new Date("2026-06-15T11:00:00.000Z"),
  sourceCalendarId,
  window: requestedWindow,
  ...changes,
});

interface RunShape {
  readonly events?: MaterializedSyncableEvent[];
  readonly mappings?: EventMapping[];
  readonly remotes?: RemoteEvent[];
  readonly provider?: string;
  readonly sources?: readonly SourceAuthorityRecord[];
  readonly authoritativeWindow?: SyncWindow | null;
  readonly coveredMappingIds?: ReadonlySet<string> | null;
  readonly withheldStateIds?: string[];
  readonly context?: Partial<DestinationReadContext>;
}

const authoritativeWindowOf = (shape: RunShape): SyncWindow | null => {
  if (!("authoritativeWindow" in shape)) {
    return requestedWindow;
  }
  return shape.authoritativeWindow ?? null;
};

const captureOf = (shape: RunShape): RunCapture => {
  const { events = [], mappings = [], remotes = [], withheldStateIds = [] } = shape;
  const context: DestinationReadContext = {
    authoritativeMappingIds: shape.coveredMappingIds ?? null,
    authoritativeWindow: authoritativeWindowOf(shape),
    destination: {
      accountId: "account",
      calendarId: "destination",
      provider: shape.provider ?? "google",
      userId: "user",
    },
    eventReadDiagnostics: {
      candidateEventStateCount: 0,
      emptyTimeRangeCount: 3,
      excludedBySyncPolicyCount: 4,
      invertedTimeRangeCount: 5,
      materializedEventCount: 0,
      missingSourceEventUidCount: 6,
      outsideReconciliationWindowCount: 7,
      overBudgetSourceEventStateIds: withheldStateIds,
      overBudgetSourceEventUids: withheldStateIds,
      syncableEventCount: 0,
    },
    localReadAt: asOf,
    requestedWindow,
    sourceCalendarsChangedDuringRead: false,
    sources: shape.sources ?? [aSource("source-1")],
    suppressedNativeDuplicateCount: 0,
    ...shape.context,
  };
  const scope = {
    ...(context.authoritativeMappingIds && {
      authoritativeMappingIds: context.authoritativeMappingIds,
    }),
    authoritativeSourceWindows: new Map(
      context.sources.flatMap((source) => {
        if (!source.window) {
          return [];
        }
        return [[source.sourceCalendarId, source.window] as const];
      }),
    ),
    authoritativeWindow: context.authoritativeWindow,
    configuredSourceCalendarIds: new Set(
      context.sources.map((source) => source.sourceCalendarId),
    ),
    requestedWindow: context.requestedWindow,
    withheldSourceEventStateIds: new Set(withheldStateIds),
  };
  return {
    beganAt: asOf,
    calendarId: "destination",
    context,
    decision: {
      existingMappings: mappings,
      localEvents: events,
      mappingUpdates: [],
      operations: [],
      remoteEvents: remotes,
      scope,
      staleMappingIds: [],
      staleReasonCounts: computeSyncOperations([], [], [], scope).staleReasonCounts,
    },
    finish: null,
    jobId: "job",
    recorded: [],
    releasedAt: asOf,
    runId: "run",
    skipReason: null,
    userId: "user",
    writes: [],
  };
};

const drained = <Result>(work: DryRunWork<Result>): { result: Result; yields: number } => {
  let yields = 0;
  let step = work.next();
  while (!step.done) {
    yields += 1;
    step = work.next();
  }
  return { result: step.value, yields };
};

const outcomeOf = (capture: RunCapture, at: Date = asOf): MappingOutcome =>
  drained(mapRunCapture(capture, at)).result;

const mappedRunOf = (capture: RunCapture, at: Date = asOf): MappedRun => {
  const outcome = outcomeOf(capture, at);
  if (outcome.kind !== "mapped") {
    throw new Error(`expected a mapped run, got ${outcome.reason}`);
  }
  return outcome.run;
};

const mapped = (shape: RunShape): MappedRun => mappedRunOf(captureOf(shape));

const rowOf = (run: MappedRun, key: RowKey): RowSeed => {
  const row = run.rows.find((candidate) => candidate.key === key);
  if (!row) {
    throw new Error(`no row ${key}`);
  }
  return row;
};

const kitCatalogOf = (run: MappedRun): Extract<Catalog, { kind: "cataloged" }> => {
  const catalog = catalogShadowRun(run.input, {
    ...run.options,
    plan: planUnitWithReconciliation,
  });
  if (catalog.kind !== "cataloged") {
    throw new Error(`the kit did not plan: ${JSON.stringify(catalog)}`);
  }
  return catalog;
};

const actionsOfKit = (run: MappedRun): readonly string[] => {
  const catalog = kitCatalogOf(run);
  return [
    ...catalog.creations.map((entry) => {
      if (entry.explanation?.mirrorId) {
        return `write ${entry.explanation.mirrorId.value}`;
      }
      return `create ${entry.explanation?.sourceId.value}`;
    }),
    ...catalog.updates.map((entry) => `write ${entry.explanation?.mirrorId?.value}`),
    ...catalog.replacements.map((entry) => `write ${entry.explanation?.mirrorId?.value}`),
    ...catalog.deletions.map((entry) => `delete ${entry.remoteEventId.value}`),
    ...catalog.retirements.map((entry) => `delete ${entry.target.value}`),
    ...catalog.conflicts.map((entry) => `conflict ${entry.mirrorId.value}`),
  ].toSorted();
};

const actionsOfLive = (shape: RunShape): readonly string[] => {
  const { decision } = captureOf(shape);
  if (!decision) {
    throw new Error("no decision");
  }
  const { operations } = computeSyncOperations(
    [...decision.localEvents],
    [...decision.existingMappings],
    [...decision.remoteEvents],
    decision.scope,
  );
  return operations
    .map((operation) => {
      if (operation.type === "add") {
        return `create ${operation.event.id}`;
      }
      if (operation.type === "replace") {
        return `write ${operation.staleMappingId}`;
      }
      if (operation.mappingId) {
        return `delete ${operation.mappingId}`;
      }
      const index = decision.remoteEvents.findIndex(
        (remote) => remote.uid === operation.uid && remote.deleteId === operation.deleteId,
      );
      return `delete copy:${index}`;
    })
    .toSorted();
};

export {
  aCopyOf,
  actionsOfKit,
  actionsOfLive,
  aMappingOf,
  anEvent,
  aSource,
  asOf,
  captureOf,
  drained,
  kitCatalogOf,
  mapped,
  mappedRunOf,
  outcomeOf,
  requestedWindow,
  rowOf,
};
export type { RunShape };
