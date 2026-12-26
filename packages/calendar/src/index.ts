export {
  createOAuthProviders,
  type ValidatedState,
  type AuthorizationUrlOptions,
  type NormalizedUserInfo,
  type OAuthTokens,
  type OAuthProvider,
  type OAuthProvidersConfig,
  type OAuthProviders,
  type OAuthStateStore,
} from "./core/oauth/providers";
export {
  buildOAuthConfigs,
  type OAuthCredentials,
  type OAuthEnv,
  type OAuthConfigs,
} from "./core/oauth/config";
export {
  type OAuthRefreshResult,
  type OAuthTokenProvider,
} from "./core/oauth/token-provider";
export {
  ensureValidToken,
  type TokenState,
  type TokenRefresher,
} from "./core/oauth/ensure-valid-token";
export {
  runWithCredentialRefreshLock,
  type RefreshLockStore,
} from "./core/oauth/refresh-coordinator";
export {
  ACCOUNTED_SEGMENT_KEY,
  measureProviderRequest,
  measureRedisCommand,
  measureSegment,
  measureSyncSegment,
  recordRedisCommandDuration,
  recordSegment,
  REDIS_COMMAND_MAX_KEY,
  type IngestSegmentKey,
} from "./core/telemetry/segments";
export { isOAuthReauthRequiredError } from "./core/oauth/error-classification";
export {
  buildReauthenticationDemandFields,
  resolveReauthenticationDemandAction,
  type ReauthenticationDemandAction,
  type ReauthenticationDemandFields,
  type ReauthenticationDemandFieldsParams,
} from "./core/reauthentication/demand-telemetry";
export {
  createCoordinatedRefresher,
  type CoordinatedRefresherOptions,
} from "./core/oauth/coordinated-refresher";
export {
  OAUTH_SYNC_TOKEN_REFRESH_MS,
  OAUTH_SYNC_WINDOW_VERSION,
  getDeterministicRefreshOffset,
  getOAuthSyncTokenVersion,
} from "./core/oauth/sync-window";
export {
  LIVE_PUSH_CHANNEL_STATES,
  STALE_REGISTERING_MS,
  isPushChannelGoneError,
  planPushChannelActions,
  resolveAffectedCalendarIds,
  isIngestPushHealthy,
  resolvePushChannelHealth,
  shouldRetainPushChannelAction,
  toPushChannelState,
} from "./core/source/push-channel";
export type {
  AccountCalendarRow,
  AffectedCalendarDependencies,
  EligibleSourceCalendar,
  ListedPushChannel,
  PushChannelAction,
  PushChannelActionType,
  PushChannelHealth,
  PushChannelRegistration,
  PushChannelRenewalMode,
  PushChannelScope,
  PushChannelState,
  PushClaimKind,
  PushPlanSkipReason,
  PushRateLimiter,
  RegistrarContext,
  SourcePushRegistrar,
  StoredPushChannel,
} from "./core/source/push-channel";
export {
  clampToProviderLifetime,
  resolvePushProviderProfile,
  resolveRenewalLeadMs,
} from "./core/source/push-provider-profile";
export type { PushProviderProfile } from "./core/source/push-provider-profile";
export { buildUnknownChannelKey } from "./core/source/push-keys";
export { resolvePushRegistrar } from "./core/source/push-registry";
export {
  generatePushSecret,
  hashPushSecret,
  verifyPushSecret,
} from "./core/source/push-secret";
export { resolveWebhookConfig } from "./core/source/push-webhook-url";
export type { WebhookConfig } from "./core/source/push-webhook-url";
export type {
  PushClaim,
  PushHttpRequest,
  PushParseFailureReason,
  PushParseResult,
} from "./core/source/push-notification";
export { parseGooglePushNotification } from "./providers/google/push/receiver";
export {
  parseOutlookPushNotification,
  readGraphValidationToken,
} from "./providers/outlook/push/receiver";
export {
  decodeStoredSyncToken,
  encodeStoredSyncToken,
  resolveSyncTokenForWindow,
} from "./core/oauth/sync-token";
export { generateDeterministicEventUid, isKeeperEvent } from "./core/events/identity";
export { inferAllDayEvent, resolveIsAllDayEvent } from "./core/events/all-day";
export {
  type EventTimeRange,
  overlapsRepresentableTimeWindow,
  overlapsTimeWindow,
  REPRESENTABLE_RANGE_SLACK_MS,
  resolvePointInTimeRange,
  resolveRepresentableTimeRange,
  resolveWholeDayTimeRange,
} from "./core/events/time-range";
export {
  instantToWallTime,
  resolveTimeZone,
  wallTimeToInstant,
} from "./ics/utils/timezone-instant";
export { offsetPartsToMinutes } from "./ics/utils/utc-offset";
export { RateLimiter, type RateLimiterConfig } from "./core/utils/rate-limiter";
export { CALDAV_ACCOUNT_REQUESTS_PER_MINUTE, FASTMAIL_ACCOUNT_REQUESTS_PER_MINUTE, ICLOUD_ACCOUNT_REQUESTS_PER_MINUTE, createCalDAVAccountRateLimiter, createGoogleUserRateLimiter, createHostRateLimiter, createOutlookAccountRequestLimiter, createOutlookAccountSemaphore, createOutlookRequestLimiter, createRedisRateLimiter, createGoogleInteractiveRateLimiter, GoogleProjectBudgetExhaustedError, resolveGoogleProjectRequestsPerMinute, withGoogleProjectBudget, type HostRateLimiterOptions, type OutlookAccountSemaphore, type RedisRateLimiter, type RedisRateLimiterConfig } from "./core/utils/redis-rate-limiter";
export { ProviderThrottledError, readProviderThrottle, type ProviderThrottle } from "./core/utils/provider-throttle";
export { AccountThrottledError, createAdaptiveCalDAVAccountLimiter, isAccountThrottledError, type AdaptiveAccountLimiter } from "./core/utils/adaptive-account-throttle";
export { createLeasedSemaphore, type LeasedSemaphore, type LeasedSemaphoreConfig, type RedisLeaseClient, type SemaphoreLease } from "./core/utils/leased-semaphore";
export { flagPacingParkAbortReason, isIngestPacingParkAbortError } from "./core/utils/pacing-park";
export { allSettledGroupedWithConcurrency, allSettledWithConcurrency, type AllSettledGroupedOptions, type AllSettledWithConcurrencyOptions } from "./core/utils/concurrency";
export { getErrorMessage } from "./core/utils/error";
export { createSerialFlushWorker, isSerialFlushReserveAbortError, isSerialFlushRunDeadlineError, isSerialFlushWorkerClosedError, SerialFlushRunDeadlineError, SerialFlushWorkerClosedError, type FlushReservation, type FlushWorkerDepth, type SerialFlushWorker, type SerialFlushWorkerOptions } from "./core/utils/serial-flush-worker";
export {
  buildCalendarBackoffState,
  RESET_CALENDAR_BACKOFF_STATE,
  resolveCalendarBackoffDelayMs,
  type CalendarBackoffState,
} from "./core/utils/calendar-backoff";
export {
  BASELINE_MOVED_RETRY_MS,
  CREDENTIAL_PROBE_MS,
  DEFAULT_INGEST_INTERVAL_DIALS,
  LOCK_HELD_RETRY_MS,
  UNBACKED_FAILURE_RETRY_MS,
  UNRESOLVABLE_PROBE_MS,
  resolveIngestIntervalMs,
  resolveIngestJitterMs,
  resolveIngestScheduleDecision,
  resolveWakeDebounceMs,
  type IngestIntervalDials,
  type IngestIntervalInput,
  type IngestOutcome,
  type IngestParkedReason,
  type IngestPlan,
  type IngestScheduleDecision,
  type IngestScheduleDecisionInput,
} from "./core/source/ingest-schedule-policy";
export {
  RequestTimeoutError,
  fetchWithTimeout,
  buildTimeoutSignal,
  isTimeoutError,
  mergeAbortSignals,
} from "./core/utils/fetch-with-timeout";
export { isResponseTooLargeError } from "./utils/bounded-response";
export { REDIS_UNAVAILABLE_SLUG, isRedisUnavailableError } from "./core/utils/redis-errors";
export {
  getEventsForCalendars,
  getEventsForCalendarsWithDiagnostics,
  getEventsForDestination,
  shouldExcludeSyncEvent,
  type DestinationEventReadDiagnostics,
  type DestinationEventReadResult,
} from "./core/events/events";
export { getEffectiveDestinationRangesForSource } from "./core/sync/effective-destination-ranges";
export {
  getEffectiveDestinationIdsForOwnedSources,
  getEffectiveDestinationIdsForSource,
  getEffectiveSourcesForDestination,
  getUserSyncMappings,
  type StoredSyncMapping,
} from "./core/sync/effective-sources";
export {
  isInheritedSource,
  listEffectiveMappings,
  resolveDownstreamDestinationIds,
  resolveEffectiveDestinationIds,
  resolveEffectiveSources,
  type EffectiveMapping,
  type EffectiveSource,
  type SyncMapping,
} from "./core/sync/source-chain";
export {
  filterNativeDuplicateOccurrences,
  getNativeOccurrenceIndex,
  type NativeDuplicateFilterResult,
  type NativeOccurrenceIndex,
} from "./core/events/native-duplicates";
export { type BunSQLClient } from "./core/database-client";
export {
  findSourceEventsExceedingRecurrenceBudget,
  materializeRecurrenceEvents,
  RecurrenceMaterializationLimitError,
  type RecurrenceMaterializationOptions,
  type RecurrenceMaterializationWindow,
} from "./core/events/recurrence-materializer";
export {
  parseStoredIcsExceptionDates,
  parseStoredIcsRecurrence,
  parseStoredIcsRecurrenceRule,
  parseStoredRecurrenceForMaterialization,
  type MaterializedRecurrenceFields,
  type ParsedStoredRecurrenceRule,
  type StoredRecurrenceMaterializationInput,
} from "./core/events/stored-recurrence";
export {
  buildSourceEventIdentityKey,
  buildSourceEventsToAdd,
  buildSourceEventStateIdsToRemove,
  type ExistingSourceEventState,
  type SourceEventDiffOptions,
} from "./core/source/event-diff";
export {
  MAPPING_SYNC_STATE_EVENT,
  createMappingSyncStatePublisher,
  createMappingSyncStateReader,
  readMappingSyncSummary,
  type MappingSyncState,
  type MappingSyncStateConfig,
  type MappingSyncSummary,
} from "./core/sync/mapping-sync-state";
export {
  isCalDAVPrivilegeSetWritable,
  isGoogleAccessRoleWritable,
  isOutlookCalendarWritable,
  resolveCalendarCapabilities,
  type CalendarCapability,
} from "./core/source/calendar-capabilities";
export { setCalendarWriteAccess } from "./core/source/calendar-write-access";
export {
  planCalendarRediscovery,
  resolveRediscoveryCalendarType,
  toDiscoveredCalDAVCalendars,
  toDiscoveredGoogleCalendars,
  toDiscoveredOutlookCalendars,
  toExistingCalendars,
  toRemovedIdentityKeys,
  type CalendarIdentityRow,
  type CalendarRediscoveryPlan,
  type CalendarRetarget,
  type DiscoveredCalendar,
  type ExistingCalendar,
  type RediscoveryCalendarType,
  type StoredCalendarRow,
} from "./core/source/calendar-rediscovery";
export {
  isCalendarListFailure,
  isProviderAuthFailure,
  isProviderTokenRefreshFailure,
  isReauthenticationRequired,
} from "./core/source/rediscovery-failures";
export {
  applyCalendarRediscoveryPlan,
  markCalendarRediscoveryAttempt,
  type CalendarRediscoveryApplyInput,
  type CalendarRediscoveryApplyResult,
  type InsertedCalendar,
} from "./core/source/apply-calendar-rediscovery";
export {
  findUserCalDAVCalendarsOnServer,
  type UserCalDAVCalendar,
  type UserCalDAVCalendarsQuery,
} from "./core/source/user-caldav-calendars";
export {
  SOURCE_INGEST_LOCK_NAMESPACE,
  SOURCE_INGEST_LOCK_TIMEOUT_MS,
  withSourceIngestLock,
  withSourceIngestLocks,
} from "./core/source/ingest-lock";
export {
  parseStoredSourceEventState,
  parseStoredSourceEventStates,
  type StoredSourceEventState,
} from "./core/source/stored-event-state";
export {
  filterSourceEventsToSyncWindow,
  resolveSourceSyncTokenAction,
  splitSourceEventsByPersistenceIdentity,
  type SourceEventsInWindowResult,
  type SourceEventStoragePartition,
  type SourceSyncTokenAction,
} from "./core/source/sync-diagnostics";
export {
  buildEventStateInsertRow,
  insertEventStatesWithConflictResolution,
  type EventStateInsertRow,
  type EventStateInsertClient,
} from "./core/source/write-event-states";
export {
  computeSyncOperations,
  identifyStaleMappings,
  matchRemoteEventsToMappings,
} from "./core/sync/operations";
export type {
  MappingUpdate,
  ReconciliationScope,
  StaleMappingResult,
  StaleReasonCounts,
} from "./core/sync/operations";
export {
  createEditableEventContentHash,
  createSyncEventContentHash,
} from "./core/events/content-hash";
export {
  DEFAULT_FUTURE_SYNC_RANGE,
  DEFAULT_HISTORIC_SYNC_RANGE,
  createSyncWindow,
  createSourceIngestionPlan,
  getConfigurableSyncWindow,
  getSyncRangeOrder,
  getWiderSyncRange,
  intersectSyncWindows,
  type SourceIngestionPlan,
  type SyncWindow,
} from "./core/sync/sync-range";
export {
  BASE_SOURCE_SYNC_RANGES,
  createRequiredSourceRanges,
  type RequiredSourceRanges,
  type StoredDestinationRanges,
} from "./core/sync/required-source-ranges";
export {
  type DestinationSyncResult,
  type SyncPace,
  type SyncProgressUpdate,
  type SyncStage,
} from "./core/sync/types";
export {
  SyncAggregateTracker,
  type SyncAggregateSnapshot,
  type SyncAggregateMessage,
  type SyncAggregateTrackerConfig,
} from "./core/sync/aggregate-tracker";
export {
  createSyncAggregateRuntime,
  type SyncAggregateRuntimeConfig,
  type SyncAggregateRuntime,
} from "./core/sync/aggregate-runtime";
export {
  getEventMappingsForDestination,
  createEventMapping,
  deleteEventMapping,
  type EventMapping,
} from "./core/events/mappings";
export {
  getOAuthAccountsByPlan,
  getOAuthAccountsForUser,
  type OAuthAccount,
} from "./core/oauth/accounts";
export {
  createGoogleOAuthService,
  createGoogleTokenRefresher,
  type GoogleOAuthCredentials,
  type GoogleOAuthService,
} from "./core/oauth/google";
export {
  createMicrosoftOAuthService,
  createMicrosoftTokenRefresher,
  type MicrosoftOAuthCredentials,
  type MicrosoftOAuthService,
} from "./core/oauth/microsoft";
export {
  generateState,
  validateState,
} from "./core/oauth/state";
export type {
  AuthType,
  CalDAVProviderConfig,
  ProviderCapabilities,
  ProviderDefinition,
  SourcePreferenceOption,
  SourcePreferencesConfig,
  MaterializedSyncableEvent,
  SyncableEvent,
  PushResult,
  DeleteResult,
  SyncResult,
  RemoteEvent,
  EventAvailability,
  ProviderConfig,
  OAuthProviderConfig,
  GoogleCalendarConfig,
  OutlookCalendarConfig,
  CalDAVConfig,
  ListRemoteEventsOptions,
  BroadcastSyncStatus,
  SourceEvent,
  SyncOperation,
} from "./core/types";

export {
  PROVIDER_DEFINITIONS,
  getProvider,
  getProvidersByAuthType,
  getOAuthProviders,
  getCalDAVProviders,
  getCalDAVAccountRequestsPerMinute,
  getCalDAVAccountThrottlePolicy,
  isCalDAVProvider,
  isHostedCalDAVProvider,
  isOAuthProvider,
  isProviderId,
  getActiveProviders,
} from "./utils/registry/registry";
export type {
  ProviderId,
  OAuthProviderId,
  CalDAVProviderId,
  OAuthProviderDefinition,
  CalDAVProviderDefinition,
} from "./utils/registry/registry";

export {
  executeRemoteOperations,
  syncCalendar,
} from "./core/sync-engine";
export type {
  CalendarSyncProvider,
  PendingChanges,
  SyncCalendarOptions,
} from "./core/sync-engine";
export type { EventUpdate, PendingUpdate } from "./core/sync-engine/types";
export type {
  ObservedProviderWrite,
  ProviderWriteOutcome,
  ProviderWritePhase,
  SyncRunDecision,
  SyncRunObserver,
} from "./core/sync-engine/run-observer";
export { createRedisGenerationCheck } from "./core/sync-engine/generation";
export type { GenerationStore } from "./core/sync-engine/generation";
export { createDatabaseFlush } from "./core/sync-engine/flush";
export { ingestSource } from "./core/sync-engine/ingest";
export { createConcurrencyGate } from "./core/utils/concurrency-gate";
export type { ConcurrencyGate } from "./core/utils/concurrency-gate";
export {
  JOB_OWNED_WIDE_EVENT_KEYS,
  selectIngestWideEventFields,
} from "./core/sync-engine/ingest-wide-event";
export { buildSourceEventInstanceKey } from "./core/source/event-instance";
export type {
  IngestSourceOptions,
  IngestionResult,
  IngestionChanges,
  IngestionPersistence,
  IngestionPersistenceWork,
  CalendarSnapshotChange,
  DiscardedSourceEventCounts,
  IngestWideEventFields,
  FetchEventsResult as IngestionFetchEventsResult,
} from "./core/sync-engine/ingest";

export {
  MAX_DEREGISTER_ATTEMPTS,
  PUSH_ACTIONS_PER_TICK,
  runManagePushChannels,
} from "./core/source/manage-push-channels";
export type {
  ManagePushChannelsDependencies,
  RegistrarContextRequest,
} from "./core/source/manage-push-channels";
export { createManagePushChannelsDependencies } from "./core/source/manage-push-channels-dependencies";
export type { ManagePushChannelsConfig } from "./core/source/manage-push-channels-dependencies";
export { createRegistrarContextFactory } from "./core/source/push-registrar-context";
export type { RegistrarContextConfig } from "./core/source/push-registrar-context";
export { REQUIRED_TIME_ZONE_DATA_VERSION, exitUnlessTimeZoneDataCurrent } from "./utils/timezone-data-currency";
