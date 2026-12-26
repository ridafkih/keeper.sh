import {
  syncCalendar,
  filterNativeDuplicateOccurrences,
  getEventsForCalendarsWithDiagnostics,
  getNativeOccurrenceIndex,
  getEventMappingsForDestination,
  createDatabaseFlush,
  createAdaptiveCalDAVAccountLimiter,
  createGoogleUserRateLimiter,
  createOutlookAccountRequestLimiter,
  createRedisRateLimiter,
  getCalDAVAccountThrottlePolicy,
  withGoogleProjectBudget,
  buildCalendarBackoffState,
  RESET_CALENDAR_BACKOFF_STATE,
  createSyncWindow,
  getEffectiveSourcesForDestination,
  OAUTH_SYNC_TOKEN_REFRESH_MS,
  withSourceIngestLocks,
  getConfigurableSyncWindow,
  intersectSyncWindows,
  isOAuthProvider,
  overlapsTimeWindow,
  setCalendarWriteAccess,
} from "@keeper.sh/calendar";
import { MS_PER_DAY, OUTLOOK_REQUESTS_PER_MINUTE } from "@keeper.sh/constants";
import { syncRangeSchema } from "@keeper.sh/data-schemas";
import type { Plan } from "@keeper.sh/data-schemas";
import type { RedisLeaseClient, RedisRateLimiter } from "@keeper.sh/calendar";
import type { SafeFetchOptions } from "@keeper.sh/calendar/safe-fetch";
import type {
  BunSQLClient,
  EventMapping,
  DestinationEventReadDiagnostics,
  ListRemoteEventsOptions,
  MaterializedSyncableEvent,
  NativeDuplicateFilterResult,
  ReconciliationScope,
  RefreshLockStore,
  RemoteEvent,
  SyncProgressUpdate,
  SyncWindow,
} from "@keeper.sh/calendar";
import { calendarAccountsTable, calendarsTable } from "@keeper.sh/database/schema";
import { withDatabasePoolWindow } from "@keeper.sh/database";
import type { DatabasePoolWindow } from "@keeper.sh/database";
import { and, arrayContains, eq, inArray, isNull } from "drizzle-orm";
import type { BunSQLDatabase } from "drizzle-orm/bun-sql";
import type Redis from "ioredis";
import {
  getErrorMessage,
  resolveDestinationAttemptVerdict,
  resolveThrownDestinationVerdict,
} from "./destination-errors";
import type { DestinationAttemptVerdict } from "./destination-errors";
import { countEventsBySource, describeFirstSync } from "./first-sync-report";
import { resolveSyncProvider } from "./resolve-provider";
import { withPushPace } from "./push-pace";
import type { OAuthConfig } from "./resolve-provider";
import {
  createMappingMutationLockId,
  createSyncLock,
} from "./sync-lock";
import type { SyncLockHandle } from "./sync-lock";
import { beginGuardedCapture, errorNameOf } from "./destination-run-recorder";
import type {
  DestinationRunCapture,
  DestinationRunRecorder,
  SourceAuthorityRecord,
  SuppressedNativeDuplicate,
} from "./destination-run-recorder";

/*
 * Google's quota is shared across ingest and push, so the push lane claims only its
 * reserved share of the one per-user key. Outlook throttles per mailbox instead, so it
 * gets a key of its own at the mailbox ceiling.
 */
const createProviderRateLimiter = (
  redis: Redis,
  userId: string,
  accountId: string,
  provider: string,
  googleProjectRequestsPerMinute?: number,
): RedisRateLimiter | undefined => {
  const caldavThrottlePolicy = getCalDAVAccountThrottlePolicy(provider);
  if (caldavThrottlePolicy) {
    return createAdaptiveCalDAVAccountLimiter(redis, accountId, caldavThrottlePolicy);
  }
  if (provider === "google") {
    return withGoogleProjectBudget(
      redis,
      createGoogleUserRateLimiter(redis, userId, "push"),
      googleProjectRequestsPerMinute,
    );
  }
  if (provider !== "outlook") {
    return;
  }
  return createRedisRateLimiter(redis, `ratelimit:${userId}:outlook`, {
    requestsPerMinute: OUTLOOK_REQUESTS_PER_MINUTE,
  });
};

const toRedisLeaseClient = (redis: Redis): RedisLeaseClient => ({
  del: (...keys: string[]): Promise<number> => redis.del(...keys),
  set: (key: string, value: string, ...options: string[]): Promise<string | null> =>
    redis.call("set", key, value, ...options) as Promise<string | null>,
});

// Import holds permits from the same per-mailbox budget, so writes and reads never stack past Graph's limit.
const createMailboxLimiter = (
  redis: Redis,
  accountId: string,
  provider: string,
): RedisRateLimiter | undefined => {
  if (provider !== "outlook") {
    return;
  }
  return createOutlookAccountRequestLimiter(toRedisLeaseClient(redis), accountId);
};

const resetDestinationBackoff = async (
  database: BunSQLDatabase,
  calendarId: string,
): Promise<void> => {
  await database
    .update(calendarsTable)
    .set(RESET_CALENDAR_BACKOFF_STATE)
    .where(eq(calendarsTable.id, calendarId));
};

const matchesObservedNextAttempt = (nextAttemptAt: Date | null) => {
  if (nextAttemptAt === null) {
    return isNull(calendarsTable.nextAttemptAt);
  }
  return eq(calendarsTable.nextAttemptAt, nextAttemptAt);
};

// Compare-and-set: a reconnect or another worker's verdict landing mid-run must beat a verdict computed against retry state that no longer exists.
const matchesObservedRetryState = (destination: DestinationAttempt) =>
  and(
    eq(calendarsTable.id, destination.calendarId),
    eq(calendarsTable.failureCount, destination.failureCount),
    matchesObservedNextAttempt(destination.nextAttemptAt),
  );

const applyDestinationBackoff = async (
  database: BunSQLDatabase,
  destination: DestinationAttempt,
): Promise<void> => {
  const backoffState = buildCalendarBackoffState(destination.failureCount);

  await database
    .update(calendarsTable)
    .set(backoffState)
    .where(matchesObservedRetryState(destination));
};

const extractNumericField = (event: Record<string, unknown> | null | undefined, key: string): number => {
  if (!event) {
    return 0;
  }
  const value = event[key];
  if (typeof value === "number") {
    return value;
  }
  return 0;
};

interface SyncConfig {
  destinationCalendarId: string;
  database: BunSQLDatabase;
  redis: Redis;
  encryptionKey?: string;
  googleProjectRequestsPerMinute?: number;
  oauthConfig: OAuthConfig;
  plan: Plan;
  recordFirstSyncs: (destinationCalendarId: string, sourceCalendarIds: string[]) => Promise<string[]>;
  refreshLockStore?: RefreshLockStore | null;
  safeFetchOptions?: SafeFetchOptions;
  deadlineMs?: number;
  abortSignal?: AbortSignal;
  destinationRunRecorder?: DestinationRunRecorder;
}

interface SyncDestinationsResult {
  added: number;
  addFailed: number;
  removed: number;
  removeFailed: number;
  errors: string[];
  syncEvents: Record<string, unknown>[];
}

const EMPTY_RESULT: SyncDestinationsResult = {
  added: 0,
  addFailed: 0,
  removed: 0,
  removeFailed: 0,
  errors: [],
  syncEvents: [],
};

interface DestinationLocalState {
  localEvents: MaterializedSyncableEvent[];
  existingMappings: EventMapping[];
}

interface DestinationReconciliationContext {
  eventReadDiagnostics: DestinationEventReadDiagnostics;
  localReadDurationMs: number;
  authoritativeWindow: SyncWindow | null;
  requestedWindow: SyncWindow;
  remoteReadDurationMs: number;
  sourceCalendarIdsAtLocalRead: string[];
  sourceCalendarIdsBeforeRemoteRead: string[];
  suppressedNativeDuplicateCount: number;
  verifiedSourceCalendarCount: number;
}

const roundDuration = (durationMs: number): number =>
  Math.round(durationMs * 100) / 100;

const measurePhase = async <TResult>(
  run: () => Promise<TResult>,
): Promise<{ durationMs: number; value: TResult }> => {
  const startedAt = performance.now();
  const value = await run();
  return { durationMs: roundDuration(performance.now() - startedAt), value };
};

interface StoredSourceCoverage {
  ingestFutureRange: string | null;
  ingestHistoricRange: string | null;
  ingestWindowEnd: Date | null;
  ingestWindowRecordedAt: Date | null;
  ingestWindowStart: Date | null;
}

const resolveStoredSourceCoverage = (source: StoredSourceCoverage): SyncWindow | null => {
  if (
    !source.ingestWindowStart
    || !source.ingestWindowEnd
    || !source.ingestWindowRecordedAt
    || !Number.isFinite(source.ingestWindowRecordedAt.getTime())
    || !syncRangeSchema.allows(source.ingestHistoricRange)
    || !syncRangeSchema.allows(source.ingestFutureRange)
  ) {
    return null;
  }
  try {
    return createSyncWindow(source.ingestWindowStart, source.ingestWindowEnd);
  } catch (error) {
    if (error instanceof RangeError) {
      return null;
    }
    throw error;
  }
};

interface SourceAuthority {
  aggregateWindow: SyncWindow | null;
  recordedAtBySource: Map<string, Date>;
  sourceWindows: Map<string, SyncWindow>;
}

const createAggregateAuthorityWindow = (
  sourceCalendarIds: string[],
  sourceWindows: ReadonlyMap<string, SyncWindow>,
  requestedWindow: SyncWindow,
): SyncWindow | null => {
  /*
   * A destination with no mapped sources is not authoritative over anything. Granting
   * it the requested window lets a freshly imported, unmapped calendar delete every
   * Keeper-tagged event another calendar row put on that remote calendar.
   */
  if (sourceCalendarIds.length === 0) {
    return null;
  }
  if (sourceWindows.size !== sourceCalendarIds.length) {
    return null;
  }

  let aggregateWindow: SyncWindow | null = requestedWindow;
  for (const sourceCalendarId of sourceCalendarIds) {
    const sourceWindow = sourceWindows.get(sourceCalendarId);
    if (!sourceWindow) {
      return null;
    }
    aggregateWindow = intersectSyncWindows(aggregateWindow, sourceWindow);
    if (!aggregateWindow) {
      return null;
    }
  }
  return aggregateWindow;
};

const resolveSourceAuthority = async (
  database: Pick<BunSQLDatabase, "select">,
  sourceCalendarIds: string[],
  requestedWindow: SyncWindow,
): Promise<SourceAuthority> => {
  if (sourceCalendarIds.length === 0) {
    return { aggregateWindow: null, recordedAtBySource: new Map(), sourceWindows: new Map() };
  }
  const sources = await database
    .select({
      id: calendarsTable.id,
      ingestFutureRange: calendarsTable.ingestFutureRange,
      ingestHistoricRange: calendarsTable.ingestHistoricRange,
      ingestWindowEnd: calendarsTable.ingestWindowEnd,
      ingestWindowRecordedAt: calendarsTable.ingestWindowRecordedAt,
      ingestWindowStart: calendarsTable.ingestWindowStart,
    })
    .from(calendarsTable)
    .where(inArray(calendarsTable.id, sourceCalendarIds));

  const recordedAtBySource = new Map<string, Date>();
  const sourceWindows = new Map<string, SyncWindow>();
  for (const source of sources) {
    if (source.ingestWindowRecordedAt) {
      recordedAtBySource.set(source.id, source.ingestWindowRecordedAt);
    }
    const sourceCoverage = resolveStoredSourceCoverage(source);
    if (!sourceCoverage) {
      continue;
    }
    const sourceWindow = intersectSyncWindows(requestedWindow, sourceCoverage);
    if (sourceWindow) {
      sourceWindows.set(source.id, sourceWindow);
    }
  }
  return {
    aggregateWindow: createAggregateAuthorityWindow(
      sourceCalendarIds,
      sourceWindows,
      requestedWindow,
    ),
    recordedAtBySource,
    sourceWindows,
  };
};

const describeSourceAuthority = (
  sourceCalendarIds: readonly string[],
  sourceWindows: ReadonlyMap<string, SyncWindow>,
  recordedAtBySource: ReadonlyMap<string, Date>,
): SourceAuthorityRecord[] =>
  sourceCalendarIds.map((sourceCalendarId) => ({
    sourceCalendarId,
    window: sourceWindows.get(sourceCalendarId) ?? null,
    recordedAt: recordedAtBySource.get(sourceCalendarId) ?? null,
  }));

const narrowSourceAuthority = (
  initialSourceWindows: ReadonlyMap<string, SyncWindow>,
  currentSourceWindows: ReadonlyMap<string, SyncWindow>,
): Map<string, SyncWindow> => {
  const narrowedSourceWindows = new Map<string, SyncWindow>();
  for (const [sourceCalendarId, initialWindow] of initialSourceWindows) {
    const currentWindow = currentSourceWindows.get(sourceCalendarId);
    if (!currentWindow) {
      continue;
    }
    const narrowedWindow = intersectSyncWindows(initialWindow, currentWindow);
    if (narrowedWindow) {
      narrowedSourceWindows.set(sourceCalendarId, narrowedWindow);
    }
  }
  return narrowedSourceWindows;
};

const getBoundingSourceAuthorityWindow = (
  sourceWindows: ReadonlyMap<string, SyncWindow>,
): SyncWindow | null => {
  let timeMin: Date | null = null;
  let timeMax: Date | null = null;
  for (const sourceWindow of sourceWindows.values()) {
    const { timeMax: sourceTimeMax, timeMin: sourceTimeMin } = sourceWindow;
    if (!timeMin || sourceTimeMin < timeMin) {
      timeMin = sourceTimeMin;
    }
    if (!timeMax || sourceTimeMax > timeMax) {
      timeMax = sourceTimeMax;
    }
  }
  if (!timeMin || !timeMax) {
    return null;
  }
  return createSyncWindow(timeMin, timeMax);
};

interface NativeCopyCalendar extends StoredSourceCoverage {
  calendarId: string;
  provider: string;
}

interface NativeDuplicateSuppressionContext {
  database: BunSQLClient;
  destination: NativeCopyCalendar;
  events: MaterializedSyncableEvent[];
  localReadWindow: SyncWindow;
}

const MAX_OAUTH_NATIVE_COVERAGE_AGE_MS = 2 * OAUTH_SYNC_TOKEN_REFRESH_MS;
const MAX_DAY_ANCHORED_NATIVE_COVERAGE_AGE_MS = 2 * MS_PER_DAY;

const getMaxNativeCoverageAgeMs = (provider: string): number => {
  if (isOAuthProvider(provider)) {
    return MAX_OAUTH_NATIVE_COVERAGE_AGE_MS;
  }
  return MAX_DAY_ANCHORED_NATIVE_COVERAGE_AGE_MS;
};

const isNativeCoverageCurrent = (
  calendar: NativeCopyCalendar,
  now: Date,
): boolean =>
  calendar.ingestWindowRecordedAt !== null
  && now.getTime() - calendar.ingestWindowRecordedAt.getTime()
    <= getMaxNativeCoverageAgeMs(calendar.provider);

const resolveNativeSuppressionWindow = (
  calendar: NativeCopyCalendar,
  localReadWindow: SyncWindow,
  now: Date = new Date(),
): SyncWindow | null => {
  const calendarCoverage = resolveStoredSourceCoverage(calendar);
  if (!calendarCoverage || !isNativeCoverageCurrent(calendar, now)) {
    return null;
  }
  return intersectSyncWindows(localReadWindow, calendarCoverage);
};

const suppressNativeDuplicates = async (
  context: NativeDuplicateSuppressionContext,
): Promise<NativeDuplicateFilterResult> => {
  const suppressionWindow = resolveNativeSuppressionWindow(
    context.destination,
    context.localReadWindow,
  );
  if (!suppressionWindow) {
    return { events: context.events, suppressedCount: 0 };
  }
  const nativeOccurrences = await getNativeOccurrenceIndex(
    context.database,
    context.destination.calendarId,
    suppressionWindow,
  );
  return filterNativeDuplicateOccurrences(context.events, nativeOccurrences);
};

const findSuppressedEvents = (
  events: readonly MaterializedSyncableEvent[],
  retained: readonly MaterializedSyncableEvent[],
): SuppressedNativeDuplicate[] => {
  if (events.length === retained.length) {
    return [];
  }
  const retainedEvents = new Set(retained);
  return events
    .filter((event) => !retainedEvents.has(event))
    .map(({ eventStateId, id, startTime }) => ({
      eventId: id,
      eventStateId: eventStateId ?? null,
      startTime,
    }));
};

const haveSourceCalendarsChanged = (
  beforeRemoteRead: string[],
  atLocalRead: string[],
): boolean => {
  if (beforeRemoteRead.length !== atLocalRead.length) {
    return true;
  }

  const orderedBeforeRemoteRead = beforeRemoteRead.toSorted();
  const orderedAtLocalRead = atLocalRead.toSorted();
  return orderedBeforeRemoteRead.some(
    (calendarId, index) => calendarId !== orderedAtLocalRead[index],
  );
};

/*
 * Every series a calendar withholds for exceeding the occurrence budget lands in this
 * list, so a pathological source can push thousands of UIDs onto one log line. The
 * adjacent over_budget_series_count still carries the uncapped total, which is what
 * makes a truncated sample safe to read.
 */
const OVER_BUDGET_SERIES_UID_SAMPLE_SIZE = 20;

interface DestinationReconciliationScopeContext {
  authoritativeMappingIds: ReadonlySet<string> | null;
  authoritativeSourceWindows: ReadonlyMap<string, SyncWindow>;
  authoritativeWindow: SyncWindow | null;
  eventReadDiagnostics: DestinationEventReadDiagnostics;
  requestedWindow: SyncWindow;
  sourceCalendarIdsAtLocalRead: string[];
}

/*
 * A series withheld for exceeding the occurrence budget is absent from the local read
 * for a technical limit, not because the source dropped it. Reconciliation needs that
 * distinction, or every mirror of the series is deleted at the provider and re-added
 * the moment the series comes back under budget.
 */
const createDestinationReconciliationScope = (
  context: DestinationReconciliationScopeContext,
): ReconciliationScope => ({
  ...(context.authoritativeMappingIds && {
    authoritativeMappingIds: context.authoritativeMappingIds,
  }),
  authoritativeSourceWindows: context.authoritativeSourceWindows,
  authoritativeWindow: context.authoritativeWindow,
  configuredSourceCalendarIds: new Set(context.sourceCalendarIdsAtLocalRead),
  requestedWindow: context.requestedWindow,
  withheldSourceEventStateIds: new Set(
    context.eventReadDiagnostics.overBudgetSourceEventStateIds,
  ),
});

const createDestinationReconciliationWideEventFields = (
  context: DestinationReconciliationContext,
): Record<string, string | number | boolean> => ({
  "local_event_states.candidate_count": context.eventReadDiagnostics.candidateEventStateCount,
  "local_event_states.empty_time_range_count": context.eventReadDiagnostics.emptyTimeRangeCount,
  "local_event_states.excluded_by_sync_policy_count": context.eventReadDiagnostics.excludedBySyncPolicyCount,
  "local_event_states.inverted_time_range_count": context.eventReadDiagnostics.invertedTimeRangeCount,
  "local_event_states.materialized_count": context.eventReadDiagnostics.materializedEventCount,
  "local_event_states.missing_source_event_uid_count": context.eventReadDiagnostics.missingSourceEventUidCount,
  "local_event_states.outside_reconciliation_window_count": context.eventReadDiagnostics.outsideReconciliationWindowCount,
  "local_event_states.over_budget_series_count": context.eventReadDiagnostics.overBudgetSourceEventUids.length,
  "local_event_states.over_budget_series_uids": context.eventReadDiagnostics.overBudgetSourceEventUids
    .slice(0, OVER_BUDGET_SERIES_UID_SAMPLE_SIZE)
    .join(","),
  "local_event_states.suppressed_native_duplicate_count": context.suppressedNativeDuplicateCount,
  "local_event_states.syncable_count": context.eventReadDiagnostics.syncableEventCount,
  "reconciliation.local_read.duration_ms": context.localReadDurationMs,
  "reconciliation.remote_read.duration_ms": context.remoteReadDurationMs,
  "reconciliation.source_calendars.at_local_read_count": context.sourceCalendarIdsAtLocalRead.length,
  "reconciliation.source_calendars.before_remote_read_count": context.sourceCalendarIdsBeforeRemoteRead.length,
  "reconciliation.source_calendars.verified_count": context.verifiedSourceCalendarCount,
  "reconciliation.source_calendars.changed_during_remote_read": haveSourceCalendarsChanged(
    context.sourceCalendarIdsBeforeRemoteRead,
    context.sourceCalendarIdsAtLocalRead,
  ),
  "reconciliation.authority.verified": context.authoritativeWindow !== null,
  "reconciliation.window.requested_time_max": context.requestedWindow.timeMax.toISOString(),
  "reconciliation.window.requested_time_min": context.requestedWindow.timeMin.toISOString(),
  ...(context.authoritativeWindow && {
    "reconciliation.window.authoritative_time_max": context.authoritativeWindow.timeMax.toISOString(),
    "reconciliation.window.authoritative_time_min": context.authoritativeWindow.timeMin.toISOString(),
  }),
});

interface DestinationAttemptTimings {
  attemptStartedAt: number;
  destinationLookupDurationMs: number;
  lockAcquireDurationMs: number;
  providerResolveDurationMs: number;
  readPoolWindow: DatabasePoolWindow;
  sourceAuthorityDurationMs: number;
}

const createDestinationAttemptWideEventFields = (
  timings: DestinationAttemptTimings,
): Record<string, number> => {
  const pool = timings.readPoolWindow();
  return {
    "database.pool.in_flight": pool.inFlight,
    "database.queries.count": pool.queryCount,
    "database.queries.duration_ms": pool.queryDurationMs,
    "database.queries.failed_count": pool.failedQueryCount,
    "database.queries.queued_count": pool.queuedQueryCount,
    "sync.attempt.duration_ms": roundDuration(performance.now() - timings.attemptStartedAt),
    "sync.phase.destination_lookup.duration_ms": timings.destinationLookupDurationMs,
    "sync.phase.lock_acquire.duration_ms": timings.lockAcquireDurationMs,
    "sync.phase.provider_resolve.duration_ms": timings.providerResolveDurationMs,
    "sync.phase.source_authority.duration_ms": timings.sourceAuthorityDurationMs,
  };
};

/*
 * Each targeted lookup is its own round trip, while the windowed list is one request
 * whatever it enumerates. Past this many mappings the round trips cost more than the
 * page they replace, so the read reverts to the single listing.
 */
const TARGETED_DESTINATION_READ_LIMIT = 25;

const DESTINATION_VERIFICATION_LIMIT = 200;

interface TargetedDestinationReadProvider {
  getRemoteEventsByIds?: (ids: string[]) => Promise<RemoteEvent[]>;
  listRemoteEvents: (options: ListRemoteEventsOptions) => Promise<RemoteEvent[]>;
  /**
   * Direct by-id existence check, independent of any time window. The windowed
   * listRemoteEvents pass below can miss an already-mapped event it should still find (e.g. a
   * recurring series whose own start/dateTime is its first, possibly long-past, occurrence) -
   * that must not read as "gone", or the mapping is deleted and re-created every cycle.
   */
  verifyEventsExist?: (deleteIds: string[]) => Promise<RemoteEvent[]>;
}

interface DestinationRemoteReadContext {
  existingMappings: EventMapping[];
  localEvents: MaterializedSyncableEvent[];
  provider: TargetedDestinationReadProvider;
  requestedWindow: SyncWindow;
}

interface DestinationRemoteRead {
  /*
   * Null means the read paged the window and so speaks for every mapping in it. A set
   * names the only mappings whose absence from remoteEvents is evidence of anything.
   */
  authoritativeMappingIds: ReadonlySet<string> | null;
  remoteEvents: RemoteEvent[];
}

interface TargetedDestinationReadPlan {
  deleteIdentifiers: string[];
  mappingIds: Set<string>;
}

const planTargetedDestinationRead = (
  localEvents: MaterializedSyncableEvent[],
  existingMappings: EventMapping[],
): TargetedDestinationReadPlan => {
  const mappingsBySyncEventId = new Map<string, EventMapping[]>();
  for (const mapping of existingMappings) {
    const mappings = mappingsBySyncEventId.get(mapping.syncEventId) ?? [];
    mappings.push(mapping);
    mappingsBySyncEventId.set(mapping.syncEventId, mappings);
  }
  const deleteIdentifiers = new Set<string>();
  const mappingIds = new Set<string>();
  for (const localEvent of localEvents) {
    for (const mapping of mappingsBySyncEventId.get(localEvent.id) ?? []) {
      deleteIdentifiers.add(mapping.deleteIdentifier);
      mappingIds.add(mapping.id);
    }
  }
  return { deleteIdentifiers: [...deleteIdentifiers], mappingIds };
};

/*
 * The windowed listing above is a best-effort, bounded discovery pass (used to find orphaned
 * keeper events not covered by any mapping) - it is not the source of truth for whether an
 * *already-mapped* event still exists. A mapping whose destination uid didn't turn up in that
 * pass gets one more, authoritative check before it is treated as gone: a direct by-id lookup,
 * for providers that expose one.
 */
const withVerifiedUnconfirmedMappings = async (
  provider: TargetedDestinationReadProvider,
  existingMappings: EventMapping[],
  remoteEvents: RemoteEvent[],
  requestedWindow: SyncWindow,
): Promise<RemoteEvent[]> => {
  if (!provider.verifyEventsExist) {
    return remoteEvents;
  }
  const remoteUids = new Set(remoteEvents.map((event) => event.uid));
  const unconfirmedDeleteIds = existingMappings
    .filter((mapping) =>
      !remoteUids.has(mapping.destinationEventUid)
      && overlapsTimeWindow(mapping, requestedWindow.timeMin, requestedWindow.timeMax))
    .map((mapping) => mapping.deleteIdentifier)
    .toSorted((first, second) => first.localeCompare(second))
    .slice(0, DESTINATION_VERIFICATION_LIMIT);
  if (unconfirmedDeleteIds.length === 0) {
    return remoteEvents;
  }
  const verifiedEvents = await provider.verifyEventsExist(unconfirmedDeleteIds);
  return [...remoteEvents, ...verifiedEvents];
};

const readDestinationRemoteEvents = async (
  context: DestinationRemoteReadContext,
): Promise<DestinationRemoteRead> => {
  const plan = planTargetedDestinationRead(context.localEvents, context.existingMappings);
  const { getRemoteEventsByIds: lookUpByIds } = context.provider;
  /*
   * A provider without the lookup, or a change set too large for one to be cheaper than a
   * single page, keeps the windowed listing and its full authority.
   */
  if (!lookUpByIds || plan.deleteIdentifiers.length > TARGETED_DESTINATION_READ_LIMIT) {
    const remoteEvents = await context.provider.listRemoteEvents({
      timeMax: context.requestedWindow.timeMax,
      timeMin: context.requestedWindow.timeMin,
    });
    return {
      authoritativeMappingIds: null,
      remoteEvents: await withVerifiedUnconfirmedMappings(
        context.provider,
        context.existingMappings,
        remoteEvents,
        context.requestedWindow,
      ),
    };
  }
  return {
    authoritativeMappingIds: plan.mappingIds,
    remoteEvents: await lookUpByIds(plan.deleteIdentifiers),
  };
};

const readDestinationReconciliationState = async (
  readRemoteEvents: (localState: DestinationLocalState) => Promise<RemoteEvent[]>,
  readLocalState: () => Promise<DestinationLocalState>,
): Promise<DestinationLocalState & { remoteEvents: RemoteEvent[] }> => {
  const localState = await readLocalState();
  const remoteEvents = await readRemoteEvents(localState);
  return { ...localState, remoteEvents };
};

interface CalendarSyncCompletion {
  provider: string;
  accountId: string;
  calendarId: string;
  userId: string;
  firstSync: Record<string, number | string>;
  firstSyncedSourceCalendarIds: string[];
  added: number;
  addFailed: number;
  removed: number;
  removeFailed: number;
  conflictsResolved: number;
  errors: string[];
  durationMs: number;
  pushRemoved: boolean;
  syncEvent?: Record<string, unknown>;
}

interface CalendarSyncFailure {
  provider: string;
  accountId: string;
  calendarId: string;
  userId: string;
  error: unknown;
  durationMs: number;
  backoffApplied: boolean;
  pushRemoved: boolean;
  syncEvent?: Record<string, unknown>;
}

/*
 * A destination attempt that returns before onCalendarComplete emits a wide event with no
 * counts on it at all, which reads identically whether it mirrored nothing because there
 * was nothing to mirror or because it never got far enough to look. Each way out says so.
 */
const DESTINATION_SKIP_REASONS = [
  "destination_not_pushable",
  "lock_not_acquired",
  "destination_ineligible",
  "provider_unresolved",
] as const;

type DestinationSkipReason = (typeof DESTINATION_SKIP_REASONS)[number];

interface DestinationSyncSkip {
  calendarId: string;
  mappedSourceCount: number;
  reason: DestinationSkipReason;
}

interface SyncCallbacks {
  onSyncEvent?: (event: Record<string, unknown>) => void;
  onProgress?: (update: SyncProgressUpdate) => void;
  onCalendarComplete?: (completion: CalendarSyncCompletion) => void;
  onCalendarError?: (failure: CalendarSyncFailure) => void;
  onCalendarSkipped?: (skip: DestinationSyncSkip) => void;
}

interface DestinationAttempt extends StoredSourceCoverage {
  accountId: string;
  calendarId: string;
  failureCount: number;
  nextAttemptAt: Date | null;
  provider: string;
  syncFutureRange: string;
  syncHistoricRange: string;
  userId: string;
}

const getDestinationAttempt = async (
  database: BunSQLDatabase,
  userId: string,
  calendarId: string,
): Promise<DestinationAttempt | null> => {
  const [destination] = await database
    .select({
      accountId: calendarsTable.accountId,
      calendarId: calendarsTable.id,
      failureCount: calendarsTable.failureCount,
      ingestFutureRange: calendarsTable.ingestFutureRange,
      ingestHistoricRange: calendarsTable.ingestHistoricRange,
      ingestWindowEnd: calendarsTable.ingestWindowEnd,
      ingestWindowRecordedAt: calendarsTable.ingestWindowRecordedAt,
      ingestWindowStart: calendarsTable.ingestWindowStart,
      nextAttemptAt: calendarsTable.nextAttemptAt,
      provider: calendarAccountsTable.provider,
      syncFutureRange: calendarsTable.syncFutureRange,
      syncHistoricRange: calendarsTable.syncHistoricRange,
      userId: calendarsTable.userId,
    })
    .from(calendarsTable)
    .innerJoin(calendarAccountsTable, eq(calendarsTable.accountId, calendarAccountsTable.id))
    .where(and(
      eq(calendarsTable.userId, userId),
      eq(calendarsTable.id, calendarId),
      eq(calendarsTable.disabled, false),
      arrayContains(calendarsTable.capabilities, ["push"]),
    ))
    .limit(1);
  return destination ?? null;
};

const isDestinationAttemptEligible = (
  destination: DestinationAttempt,
  now: Date = new Date(),
): boolean =>
  destination.nextAttemptAt === null || destination.nextAttemptAt <= now;

// The verdict records whether this fired rather than re-reading the clock: a run that found nothing to do and a run truncated at the gate both return all zeros.
const isDestinationAttemptSuperseded = (
  config: SyncConfig,
  sourceCalendarsChanged: boolean,
): boolean => {
  if (sourceCalendarsChanged) {
    return true;
  }
  if (config.abortSignal?.aborted === true) {
    return true;
  }
  if (!config.deadlineMs) {
    return false;
  }
  return Date.now() >= config.deadlineMs;
};

const resetDestinationBackoffIfNeeded = async (
  database: BunSQLDatabase,
  destination: DestinationAttempt,
): Promise<void> => {
  if (destination.failureCount > 0) {
    await resetDestinationBackoff(database, destination.calendarId);
  }
};

const hasSameRetryState = (
  observed: DestinationAttempt,
  current: DestinationAttempt | null,
): boolean =>
  current !== null
  && current.failureCount === observed.failureCount
  && (current.nextAttemptAt?.getTime() ?? null) === (observed.nextAttemptAt?.getTime() ?? null);

const escalateDestinationBackoff = async (
  database: BunSQLDatabase,
  destination: DestinationAttempt,
): Promise<void> => {
  const current = await getDestinationAttempt(
    database,
    destination.userId,
    destination.calendarId,
  );
  if (!hasSameRetryState(destination, current)) {
    return;
  }
  await applyDestinationBackoff(database, destination);
};

const applyDestinationAttemptVerdict = async (
  options: {
    database: BunSQLDatabase;
    destination: DestinationAttempt;
    handle: SyncLockHandle;
    verdict: DestinationAttemptVerdict;
  },
): Promise<boolean> => {
  const { database, destination, handle, verdict } = options;
  if (!await handle.isCurrent()) {
    return false;
  }
  if (verdict === "failed") {
    await escalateDestinationBackoff(database, destination);
  } else if (verdict === "not_writable") {
    await setCalendarWriteAccess(database, destination.calendarId, false);
  } else if (verdict === "succeeded") {
    await resetDestinationBackoffIfNeeded(database, destination);
  }
  return true;
};

const recordDestinationAttemptFailure = async (
  options: {
    callbacks?: SyncCallbacks;
    database: BunSQLDatabase;
    destination: DestinationAttempt;
    durationMs: number;
    error: unknown;
    handle: SyncLockHandle;
    syncEvent: Record<string, unknown> | null;
  },
): Promise<string[]> => {
  const { callbacks, database, destination, durationMs, error, handle, syncEvent } = options;
  const verdict = resolveThrownDestinationVerdict(error);
  const stillOwned = await applyDestinationAttemptVerdict({
    database,
    destination,
    handle,
    verdict,
  });

  callbacks?.onCalendarError?.({
    provider: destination.provider,
    accountId: destination.accountId,
    calendarId: destination.calendarId,
    userId: destination.userId,
    error,
    durationMs,
    backoffApplied: stillOwned && verdict === "failed",
    pushRemoved: stillOwned && verdict === "not_writable",
    ...(syncEvent && { syncEvent }),
  });
  return [getErrorMessage(error)];
};

const recordCompletedFirstSyncs = (options: {
  destinationCalendarId: string;
  recordFirstSyncs: SyncConfig["recordFirstSyncs"];
  superseded: boolean;
  verdict: DestinationAttemptVerdict;
  verifiedSourceCalendarIds: string[];
}): Promise<string[]> => {
  if (options.superseded || options.verdict !== "succeeded") {
    return Promise.resolve([]);
  }
  return options.recordFirstSyncs(options.destinationCalendarId, options.verifiedSourceCalendarIds);
};

const resolveRejectedFirstSyncSources = (
  verdict: DestinationAttemptVerdict,
  existingMappings: EventMapping[],
  verifiedSourceCalendarIds: string[],
): string[] => {
  const refused = verdict === "failed" || verdict === "not_writable";
  if (!refused || existingMappings.length > 0) {
    return [];
  }
  return verifiedSourceCalendarIds;
};

const getEffectiveSourceCalendarIds = async (
  database: Pick<BunSQLDatabase, "select">,
  destinationCalendarId: string,
): Promise<string[]> => {
  const sources = await getEffectiveSourcesForDestination(database, destinationCalendarId);
  return sources.map((source) => source.sourceCalendarId);
};

interface CalendarAttempt {
  superseded: boolean;
  syncEvent: Record<string, unknown> | null;
}

const finishCapture = (
  capture: DestinationRunCapture | null,
  attempt: CalendarAttempt,
  errorName: string | null,
): void => {
  capture?.finished({
    superseded: attempt.superseded,
    errorName,
    syncEvent: attempt.syncEvent,
  });
};

const syncDestinationsForUser = async (
  userId: string,
  config: SyncConfig,
  callbacks?: SyncCallbacks,
): Promise<SyncDestinationsResult> => {
  const { database, redis } = config;

  const destinations = await database
    .select({
      calendarId: calendarsTable.id,
    })
    .from(calendarsTable)
    .where(
      and(
        eq(calendarsTable.userId, userId),
        eq(calendarsTable.id, config.destinationCalendarId),
        eq(calendarsTable.disabled, false),
        arrayContains(calendarsTable.capabilities, ["push"]),
      ),
    );

  const mappedSourceCalendarIds = await getEffectiveSourceCalendarIds(
    database,
    config.destinationCalendarId,
  );
  const mappedSourceCount = mappedSourceCalendarIds.length;

  const reportSkip = (
    calendarId: string,
    reason: DestinationSkipReason,
    capture: DestinationRunCapture | null,
  ): void => {
    callbacks?.onCalendarSkipped?.({ calendarId, mappedSourceCount, reason });
    capture?.skipped(reason);
  };

  if (destinations.length === 0) {
    const capture = beginGuardedCapture(config.destinationRunRecorder, {
      calendarId: config.destinationCalendarId,
      userId,
    });
    reportSkip(config.destinationCalendarId, "destination_not_pushable", capture);
    capture?.released();
    return EMPTY_RESULT;
  }

  const syncLock = createSyncLock(redis, "background");

  let added = 0;
  let addFailed = 0;
  let removed = 0;
  let removeFailed = 0;
  const errors: string[] = [];
  const syncEvents: Record<string, unknown>[] = [];

  const runDestinationAttempt = async (
    destinationCandidate: (typeof destinations)[number],
  ): Promise<void> => {
    await withDatabasePoolWindow(async (readPoolWindow): Promise<void> => {
      const attemptStartedAt = performance.now();
      const capture = beginGuardedCapture(config.destinationRunRecorder, {
        calendarId: destinationCandidate.calendarId,
        userId,
      });
      const lockAcquire = await measurePhase(() => syncLock.acquire(
        destinationCandidate.calendarId,
        config.abortSignal,
        createMappingMutationLockId(userId),
      ));
      const lockResult = lockAcquire.value;
      if (!lockResult.acquired) {
        reportSkip(destinationCandidate.calendarId, "lock_not_acquired", capture);
        capture?.released();
        return;
      }

      const { handle } = lockResult;
      const calendarAttempt: CalendarAttempt = { superseded: false, syncEvent: null };
      let attemptedDestination: DestinationAttempt | null = null;

      try {
        const destinationLookup = await measurePhase(() => getDestinationAttempt(
          database,
          userId,
          destinationCandidate.calendarId,
        ));
        const currentDestination = destinationLookup.value;
        if (!currentDestination || !isDestinationAttemptEligible(currentDestination)) {
          reportSkip(destinationCandidate.calendarId, "destination_ineligible", capture);
          return;
        }
        const destination = currentDestination;
        attemptedDestination = destination;

        const providerResolve = await measurePhase(() => resolveSyncProvider({
          database,
          provider: destination.provider,
          calendarId: destination.calendarId,
          userId: destination.userId,
          accountId: destination.accountId,
          oauthConfig: config.oauthConfig,
          encryptionKey: config.encryptionKey,
          refreshLockStore: config.refreshLockStore,
          safeFetchOptions: config.safeFetchOptions,
          rateLimiter: createProviderRateLimiter(
            redis,
            userId,
            destination.accountId,
            destination.provider,
            config.googleProjectRequestsPerMinute,
          ),
          mailboxLimiter: createMailboxLimiter(redis, destination.accountId, destination.provider),
          signal: config.abortSignal,
        }));
        const syncProvider = providerResolve.value;

        if (!syncProvider) {
          reportSkip(destinationCandidate.calendarId, "provider_unresolved", capture);
          return;
        }

        const providerRef = syncProvider;

        const sourceAuthorityStartedAt = performance.now();
        const sourceCalendarIds = await getEffectiveSourceCalendarIds(
          database,
          destination.calendarId,
        );
        /*
         * The stored ranges are the window, with no plan clamp applied here. Only a Pro
         * account can store a non-default range, so clamping at sync time adds no
         * enforcement — it only retroactively shrinks an already-synced window, and a
         * transient non-active subscription status would delete that history remotely.
         */
        const requestedWindow = getConfigurableSyncWindow(
          syncRangeSchema.assert(destination.syncHistoricRange),
          syncRangeSchema.assert(destination.syncFutureRange),
        );
        const initialSourceAuthority = await resolveSourceAuthority(
          database,
          sourceCalendarIds,
          requestedWindow,
        );
        const sourceAuthorityDurationMs = roundDuration(performance.now() - sourceAuthorityStartedAt);
        let authoritativeSourceWindows = initialSourceAuthority.sourceWindows;
        let authoritativeWindow = initialSourceAuthority.aggregateWindow;
        let { recordedAtBySource } = initialSourceAuthority;
        let localReadAt = new Date();
        let eventReadDiagnostics: DestinationEventReadDiagnostics = {
          candidateEventStateCount: 0,
          emptyTimeRangeCount: 0,
          excludedBySyncPolicyCount: 0,
          invertedTimeRangeCount: 0,
          materializedEventCount: 0,
          missingSourceEventUidCount: 0,
          overBudgetSourceEventStateIds: [],
          overBudgetSourceEventUids: [],
          outsideReconciliationWindowCount: 0,
          syncableEventCount: 0,
        };
        let localReadDurationMs = 0;
        let remoteReadDurationMs = 0;
        let suppressedNativeDuplicateCount = 0;
        let suppressedNativeDuplicates: readonly SuppressedNativeDuplicate[] = [];
        let sourceCalendarIdsAtLocalRead = sourceCalendarIds;
        let sourceCalendarsChangedDuringRemoteRead = false;
        let authoritativeMappingIds: ReadonlySet<string> | null = null;
        const reconciliationState = await readDestinationReconciliationState(
          async (localState) => {
            const startedAt = performance.now();
            try {
              const read = await readDestinationRemoteEvents({
                existingMappings: localState.existingMappings,
                localEvents: localState.localEvents,
                provider: providerRef,
                requestedWindow,
              });
              ({ authoritativeMappingIds } = read);
              return read.remoteEvents;
            } finally {
              remoteReadDurationMs = roundDuration(performance.now() - startedAt);
            }
          },
          async () => {
            const startedAt = performance.now();
            try {
              return await withSourceIngestLocks(
                database,
                sourceCalendarIds,
                async (lockedDatabase) => {
                  localReadAt = new Date();
                  sourceCalendarIdsAtLocalRead = await getEffectiveSourceCalendarIds(
                    lockedDatabase,
                    destination.calendarId,
                  );
                  sourceCalendarsChangedDuringRemoteRead = haveSourceCalendarsChanged(
                    sourceCalendarIds,
                    sourceCalendarIdsAtLocalRead,
                  );
                  if (sourceCalendarsChangedDuringRemoteRead) {
                    /*
                     * The replacement set is not covered by the locks acquired
                     * above. Supersede this run rather than reading an unlocked
                     * source snapshot or acquiring nested locks out of order.
                     */
                    authoritativeWindow = null;
                    authoritativeSourceWindows = new Map();
                    return { existingMappings: [], localEvents: [] };
                  }
                  /*
                   * Source coverage can shrink while the destination provider is
                   * being read. Re-read it under the source ingest locks and only
                   * narrow the original window. Expansions wait for the next run,
                   * because the remote read may not include the newly authoritative
                   * history yet.
                   */
                  const currentSourceAuthority = await resolveSourceAuthority(
                    lockedDatabase,
                    sourceCalendarIdsAtLocalRead,
                    requestedWindow,
                  );
                  ({ recordedAtBySource } = currentSourceAuthority);
                  authoritativeSourceWindows = narrowSourceAuthority(
                    initialSourceAuthority.sourceWindows,
                    currentSourceAuthority.sourceWindows,
                  );
                  authoritativeWindow = createAggregateAuthorityWindow(
                    sourceCalendarIdsAtLocalRead,
                    authoritativeSourceWindows,
                    requestedWindow,
                  );
                  const localEvents: MaterializedSyncableEvent[] = [];
                  const localReadWindow = getBoundingSourceAuthorityWindow(
                    authoritativeSourceWindows,
                  );
                  if (localReadWindow) {
                    const eventRead = await getEventsForCalendarsWithDiagnostics(
                      lockedDatabase,
                      [...authoritativeSourceWindows.keys()],
                      localReadWindow,
                      { destinationCalendarId: destination.calendarId },
                    );
                    eventReadDiagnostics = eventRead.diagnostics;
                    if (eventRead.events.length > 0) {
                      const withoutNativeDuplicates = await suppressNativeDuplicates({
                        database: lockedDatabase,
                        destination,
                        events: eventRead.events,
                        localReadWindow,
                      });
                      suppressedNativeDuplicateCount = withoutNativeDuplicates.suppressedCount;
                      if (capture) {
                        suppressedNativeDuplicates = findSuppressedEvents(
                          eventRead.events,
                          withoutNativeDuplicates.events,
                        );
                      }
                      localEvents.push(...withoutNativeDuplicates.events);
                    }
                  }
                  return {
                    localEvents,
                    existingMappings: await getEventMappingsForDestination(
                      lockedDatabase,
                      destination.calendarId,
                    ),
                  };
                },
              );
            } finally {
              localReadDurationMs = roundDuration(performance.now() - startedAt);
            }
          },
        );
        const reconciliationWideEventFields = createDestinationReconciliationWideEventFields({
          authoritativeWindow,
          eventReadDiagnostics,
          localReadDurationMs,
          requestedWindow,
          remoteReadDurationMs,
          sourceCalendarIdsAtLocalRead,
          sourceCalendarIdsBeforeRemoteRead: sourceCalendarIds,
          suppressedNativeDuplicateCount,
          verifiedSourceCalendarCount: authoritativeSourceWindows.size,
        });
        const isAttemptCurrent = (): Promise<boolean> => {
          if (isDestinationAttemptSuperseded(config, sourceCalendarsChangedDuringRemoteRead)) {
            calendarAttempt.superseded = true;
            return Promise.resolve(false);
          }
          return handle.isCurrent();
        };
        capture?.read({
          destination: {
            accountId: destination.accountId,
            calendarId: destination.calendarId,
            provider: destination.provider,
            userId: destination.userId,
          },
          requestedWindow,
          authoritativeWindow,
          sources: describeSourceAuthority(
            sourceCalendarIdsAtLocalRead,
            authoritativeSourceWindows,
            recordedAtBySource,
          ),
          sourceCalendarsChangedDuringRead: sourceCalendarsChangedDuringRemoteRead,
          authoritativeMappingIds,
          eventReadDiagnostics,
          suppressedNativeDuplicateCount,
          suppressedNativeDuplicates,
          localReadAt,
        });
        const result = await syncCalendar({
          userId: destination.userId,
          calendarId: destination.calendarId,
          provider: providerRef,
          readState: () => Promise.resolve(reconciliationState),
          isCurrent: isAttemptCurrent,
          flush: createDatabaseFlush(database),
          onProgress: withPushPace(destination.provider, callbacks?.onProgress),
          onSyncEvent: (event) => {
            const enrichedEvent = {
              ...event,
              ...reconciliationWideEventFields,
              ...createDestinationAttemptWideEventFields({
                attemptStartedAt,
                destinationLookupDurationMs: destinationLookup.durationMs,
                lockAcquireDurationMs: lockAcquire.durationMs,
                providerResolveDurationMs: providerResolve.durationMs,
                readPoolWindow,
                sourceAuthorityDurationMs,
              }),
              "provider.name": destination.provider,
              "provider.account_id": destination.accountId,
              "provider.calendar_id": destination.calendarId,
              "user.id": destination.userId,
            };
            calendarAttempt.syncEvent = enrichedEvent;
            syncEvents.push(enrichedEvent);
            if (callbacks?.onSyncEvent) {
              callbacks.onSyncEvent(enrichedEvent);
            }
          },
          reconciliationScope: createDestinationReconciliationScope({
            authoritativeMappingIds,
            authoritativeSourceWindows,
            authoritativeWindow,
            eventReadDiagnostics,
            requestedWindow,
            sourceCalendarIdsAtLocalRead,
          }),
          ...(capture && { observer: capture.syncObserver }),
        });
        finishCapture(capture, calendarAttempt, null);

        const verdict = resolveDestinationAttemptVerdict(result, calendarAttempt.superseded);
        const verifiedSourceCalendarIds = [...authoritativeSourceWindows.keys()];
        const firstSyncedSourceCalendarIds = await recordCompletedFirstSyncs({
          destinationCalendarId: destination.calendarId,
          recordFirstSyncs: config.recordFirstSyncs,
          superseded: calendarAttempt.superseded,
          verdict,
          verifiedSourceCalendarIds,
        });

        const firstSync = describeFirstSync({
          awaitingSourceCalendarIds: sourceCalendarIdsAtLocalRead
            .filter((sourceCalendarId) => !authoritativeSourceWindows.has(sourceCalendarId)),
          completedSourceCalendarIds: firstSyncedSourceCalendarIds,
          eventsAdded: result.added,
          eventsAddFailed: result.addFailed,
          rejectedSourceCalendarIds: resolveRejectedFirstSyncSources(
            verdict,
            reconciliationState.existingMappings,
            verifiedSourceCalendarIds,
          ),
          sourceEventCounts: countEventsBySource(reconciliationState.localEvents),
        });

        const stillOwned = await applyDestinationAttemptVerdict({
          database,
          destination,
          handle,
          verdict,
        });

        callbacks?.onCalendarComplete?.({
          provider: destination.provider,
          accountId: destination.accountId,
          calendarId: destination.calendarId,
          userId: destination.userId,
          firstSync,
          firstSyncedSourceCalendarIds,
          added: result.added,
          addFailed: result.addFailed,
          removed: result.removed,
          removeFailed: result.removeFailed,
          conflictsResolved: result.conflictsResolved,
          errors: result.errors,
          durationMs: extractNumericField(calendarAttempt.syncEvent, "duration_ms"),
          pushRemoved: stillOwned && verdict === "not_writable",
          ...(calendarAttempt.syncEvent && { syncEvent: calendarAttempt.syncEvent }),
        });

        if (!stillOwned) {
          return;
        }

        added += result.added;
        addFailed += result.addFailed;
        removed += result.removed;
        removeFailed += result.removeFailed;
        errors.push(...result.errors);
      } catch (error) {
        finishCapture(capture, calendarAttempt, errorNameOf(error));
        const destination = attemptedDestination;
        if (!destination) {
          throw error;
        }

        errors.push(...await recordDestinationAttemptFailure({
          callbacks,
          database,
          destination,
          durationMs: extractNumericField(calendarAttempt.syncEvent, "duration_ms"),
          error,
          handle,
          syncEvent: calendarAttempt.syncEvent,
        }));
      } finally {
        await handle.release();
        capture?.released();
      }
    });
  };

  for (const destinationCandidate of destinations) {
    if (config.abortSignal?.aborted) {
      break;
    }

    await runDestinationAttempt(destinationCandidate);
  }

  return { added, addFailed, removed, removeFailed, errors, syncEvents };
};

export {
  createAggregateAuthorityWindow,
  createDestinationAttemptWideEventFields,
  createDestinationReconciliationScope,
  createDestinationReconciliationWideEventFields,
  OVER_BUDGET_SERIES_UID_SAMPLE_SIZE,
  TARGETED_DESTINATION_READ_LIMIT,
  readDestinationReconciliationState,
  readDestinationRemoteEvents,
  resolveSourceAuthority,
  resolveStoredSourceCoverage,
  suppressNativeDuplicates,
  syncDestinationsForUser,
};
export type {
  CalendarSyncCompletion,
  CalendarSyncFailure,
  DestinationSkipReason,
  DestinationSyncSkip,
  NativeCopyCalendar,
  SyncConfig,
  SyncDestinationsResult,
};
