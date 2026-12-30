import type {
  CalendarSyncProvider,
  DeleteResult,
  EventMapping,
  MaterializedSyncableEvent,
  ObservedProviderWrite,
  PendingChanges,
  PushResult,
  RemoteEvent,
  SyncRunDecision,
  SyncWindow,
} from "@keeper.sh/calendar";
import {
  createEditableEventContentHash,
  createSyncEventContentHash,
  syncCalendar,
} from "@keeper.sh/calendar";
import type { DestinationReadContext, SourceAuthorityRecord } from "@keeper.sh/sync";
import type {
  DryRunWork,
  KitRun,
  LogFields,
  MappedRun,
  RunCapture,
  RunRecord,
} from "../../../src/dry-run/contract";
import { mapRunCapture } from "../../../src/dry-run/input";
import { composeRunRecord, createFingerprinter } from "../../../src/dry-run/record";
import { dryRunEngine } from "../../../src/dry-run/runtime/engine";

type EncodedRow = Readonly<Record<string, unknown>>;
type PlannedKit = Extract<KitRun, { kind: "planned" }>;

const HOUR_MS = 3_600_000;
const asOf = new Date("2026-06-15T12:00:00.000Z");
const requestedWindow: SyncWindow = {
  timeMax: new Date("2026-12-01T00:00:00.000Z"),
  timeMin: new Date("2026-06-01T00:00:00.000Z"),
};
const fingerprinter = createFingerprinter("test-encryption-key");

const uuidOf = (kind: "account" | "destination" | "event" | "mapping" | "source", ordinal: number) => {
  const prefixes = { account: "a", destination: "d", event: "e", mapping: "b", source: "c" };
  return `${prefixes[kind]}0000000-0000-4000-8000-${String(ordinal).padStart(12, "0")}`;
};

const sourceId = uuidOf("source", 1);

const eventOf = (
  ordinal: number,
  changes: Partial<MaterializedSyncableEvent> = {},
): MaterializedSyncableEvent => {
  const startTime = new Date(Date.parse("2026-07-01T00:00:00.000Z") + ordinal * HOUR_MS);
  return {
    calendarId: sourceId,
    calendarName: null,
    calendarUrl: null,
    endTime: new Date(startTime.getTime() + HOUR_MS),
    eventStateId: uuidOf("event", ordinal),
    id: uuidOf("event", ordinal),
    sourceEventUid: `source-uid-${ordinal}`,
    startTime,
    summary: "planning",
    ...changes,
  };
};

const mappingOf = (
  event: MaterializedSyncableEvent,
  ordinal: number,
  changes: Partial<EventMapping> = {},
): EventMapping => ({
  calendarId: uuidOf("destination", 1),
  deleteIdentifier: `delete-${ordinal}`,
  destinationEventUid: `uid-${ordinal}`,
  endTime: event.endTime,
  eventStateId: event.eventStateId ?? null,
  id: uuidOf("mapping", ordinal),
  remoteAvailability: "busy",
  remoteContentHash: createEditableEventContentHash(event),
  remoteEndTime: event.endTime,
  remoteStartTime: event.startTime,
  sourceCalendarId: event.calendarId,
  startTime: event.startTime,
  syncEventHash: createSyncEventContentHash(event),
  syncEventId: event.id,
  ...changes,
});

const copyOf = (mapping: EventMapping, changes: Partial<RemoteEvent> = {}): RemoteEvent => ({
  deleteId: mapping.deleteIdentifier,
  editableAvailability: "busy",
  ...(mapping.remoteContentHash && { editableContentHash: mapping.remoteContentHash }),
  endTime: mapping.endTime,
  isKeeperEvent: true,
  startTime: mapping.startTime,
  supportedAvailabilities: ["busy", "free"],
  uid: mapping.destinationEventUid,
  ...changes,
});

const acceptedPush = (event: MaterializedSyncableEvent): PushResult => ({
  deleteId: `created-${event.id}`,
  remoteId: `created-uid-${event.id}`,
  success: true,
});

interface Scenario {
  readonly events?: MaterializedSyncableEvent[];
  readonly mappings?: EventMapping[];
  readonly remotes?: RemoteEvent[];
  readonly sources?: readonly SourceAuthorityRecord[];
  readonly coveredMappingIds?: ReadonlySet<string>;
  readonly provider?: Partial<CalendarSyncProvider>;
  readonly currentChecks?: number;
  readonly flush?: (changes: PendingChanges) => Promise<void>;
  readonly context?: Partial<DestinationReadContext>;
}

const providerOf = (scenario: Scenario): CalendarSyncProvider => ({
  deleteEvents: (deleteIds) =>
    Promise.resolve(deleteIds.map((): DeleteResult => ({ success: true }))),
  listRemoteEvents: () => Promise.resolve([]),
  pushEvents: (events) => Promise.resolve(events.map((event) => acceptedPush(event))),
  updateEvents: (updates) =>
    Promise.resolve(updates.map((): PushResult => ({ success: true }))),
  ...scenario.provider,
});

const contextOf = (scenario: Scenario): DestinationReadContext => ({
  authoritativeMappingIds: scenario.coveredMappingIds ?? null,
  authoritativeWindow: requestedWindow,
  destination: {
    accountId: uuidOf("account", 1),
    calendarId: uuidOf("destination", 1),
    provider: "google",
    userId: "user1",
  },
  eventReadDiagnostics: {
    candidateEventStateCount: 0,
    emptyTimeRangeCount: 1,
    excludedBySyncPolicyCount: 2,
    invertedTimeRangeCount: 3,
    materializedEventCount: 0,
    missingSourceEventUidCount: 4,
    outsideReconciliationWindowCount: 5,
    overBudgetSourceEventStateIds: [],
    overBudgetSourceEventUids: [],
    syncableEventCount: 0,
  },
  localReadAt: asOf,
  requestedWindow,
  sourceCalendarsChangedDuringRead: false,
  sources: scenario.sources ?? [
    {
      recordedAt: new Date(asOf.getTime() - HOUR_MS),
      sourceCalendarId: sourceId,
      window: requestedWindow,
    },
  ],
  suppressedNativeDuplicateCount: 6,
  ...scenario.context,
});

const scopeOf = (context: DestinationReadContext): SyncRunDecision["scope"] => ({
  ...(context.authoritativeMappingIds && {
    authoritativeMappingIds: context.authoritativeMappingIds,
  }),
  authoritativeSourceWindows: new Map(
    context.sources.flatMap(({ sourceCalendarId, window }): [string, SyncWindow][] => {
      if (!window) {
        return [];
      }
      return [[sourceCalendarId, window]];
    }),
  ),
  authoritativeWindow: context.authoritativeWindow,
  configuredSourceCalendarIds: new Set(
    context.sources.map(({ sourceCalendarId }) => sourceCalendarId),
  ),
  requestedWindow: context.requestedWindow,
  withheldSourceEventStateIds: new Set(
    context.eventReadDiagnostics.overBudgetSourceEventStateIds,
  ),
});

const captureLiveRun = async (scenario: Scenario): Promise<RunCapture> => {
  const context = contextOf(scenario);
  const writes: ObservedProviderWrite[] = [];
  const recorded: PendingChanges[] = [];
  const observed: {
    decision: SyncRunDecision | null;
    errorName: string | null;
    syncEvent: Record<string, unknown> | null;
  } = { decision: null, errorName: null, syncEvent: null };
  let currentChecks = 0;
  try {
    await syncCalendar({
      calendarId: context.destination.calendarId,
      flush: scenario.flush ?? (() => Promise.resolve()),
      isCurrent: () => {
        currentChecks += 1;
        return Promise.resolve(currentChecks <= (scenario.currentChecks ?? Number.MAX_VALUE));
      },
      observer: {
        decided: (decision) => {
          observed.decision = decision;
        },
        recorded: (changes) => {
          recorded.push(changes);
        },
        wrote: (write) => {
          writes.push(write);
        },
      },
      onSyncEvent: (event) => {
        observed.syncEvent = event;
      },
      provider: providerOf(scenario),
      readState: () =>
        Promise.resolve({
          existingMappings: scenario.mappings ?? [],
          localEvents: scenario.events ?? [],
          remoteEvents: scenario.remotes ?? [],
        }),
      reconciliationScope: scopeOf(context),
      userId: context.destination.userId,
    });
  } catch (error) {
    observed.errorName = "NonError";
    if (error instanceof Error) {
      observed.errorName = error.name;
    }
  }
  return {
    beganAt: asOf,
    calendarId: context.destination.calendarId,
    context,
    decision: observed.decision,
    finish: {
      errorName: observed.errorName,
      superseded: observed.syncEvent?.superseded === true,
      syncEvent: observed.syncEvent,
    },
    jobId: "sync-user1-calendar",
    recorded,
    releasedAt: asOf,
    runId: "f0000000-0000-4000-8000-000000000001",
    skipReason: null,
    userId: "user1",
    writes,
  };
};

const finished = <Result>(work: DryRunWork<Result>): Result => {
  let step = work.next();
  while (!step.done) {
    step = work.next();
  }
  return step.value;
};

const mappedRunOf = (capture: RunCapture): MappedRun => {
  const outcome = finished(mapRunCapture(capture, asOf));
  if (outcome.kind !== "mapped") {
    throw new Error(`expected a mapped run, got ${outcome.reason}`);
  }
  return outcome.run;
};

const plannedKitOf = (mapped: MappedRun): PlannedKit => {
  const kit = finished(dryRunEngine.planMappedRun(mapped));
  if (kit.kind !== "planned") {
    throw new Error(`expected a planned kit run, got ${JSON.stringify(kit)}`);
  }
  return kit;
};

const recordOf = (
  capture: RunCapture,
  changeKit: (kit: PlannedKit) => KitRun = (kit) => kit,
): RunRecord => {
  const mapped = mappedRunOf(capture);
  return finished(composeRunRecord({
    asOf,
    capture,
    fingerprinter,
    kit: changeKit(plannedKitOf(mapped)),
    mapped,
    timings: { longestSliceMs: 1, mapMs: 2, planMs: 3, queuedMs: 4 },
  }));
};

const encodedRowsOf = (parts: readonly LogFields[]): readonly string[] =>
  parts.flatMap((part) => part["dry_run.rows"] as readonly string[]);

const rowsOf = (record: RunRecord): readonly EncodedRow[] =>
  encodedRowsOf(record.parts).map((row) => JSON.parse(row) as EncodedRow);

const rowOfMapping = (record: RunRecord, ordinal: number): EncodedRow => {
  const row = rowsOf(record).find((candidate) => candidate.m === uuidOf("mapping", ordinal));
  if (!row) {
    throw new Error(`no row for mapping ${ordinal}`);
  }
  return row;
};

const rowOfEvent = (record: RunRecord, eventId: string): EncodedRow => {
  const row = rowsOf(record).find(
    (candidate) => candidate.k === "e" && candidate.ev === eventId,
  );
  if (!row) {
    throw new Error(`no row for event ${eventId}`);
  }
  return row;
};

const recordScenario = async (
  scenario: Scenario,
  changeKit?: (kit: PlannedKit) => KitRun,
): Promise<RunRecord> => recordOf(await captureLiveRun(scenario), changeKit);

export {
  HOUR_MS,
  asOf,
  captureLiveRun,
  copyOf,
  encodedRowsOf,
  eventOf,
  fingerprinter,
  finished,
  mappedRunOf,
  mappingOf,
  recordOf,
  recordScenario,
  requestedWindow,
  rowOfEvent,
  rowOfMapping,
  rowsOf,
  sourceId,
  uuidOf,
};
export type { EncodedRow, PlannedKit, Scenario };
