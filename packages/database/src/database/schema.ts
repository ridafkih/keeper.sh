import {
  boolean,
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { eq, isNotNull, isNull, sql } from "drizzle-orm";
import {
  AGENT_FEEDBACK_CATEGORIES,
  AGENT_FEEDBACK_DEPLOYMENTS,
  AGENT_FEEDBACK_SEVERITIES,
  DEFAULT_FEED_NAME,
  DEFAULT_FEED_SETTINGS,
  DEFAULT_FUTURE_SYNC_RANGE,
  DEFAULT_HISTORIC_SYNC_RANGE,
  SYNC_RANGE_DEFINITIONS,
} from "@keeper.sh/data-schemas";
import { user } from "./auth-schema";

const DEFAULT_EVENT_COUNT = 0;

const toSqlValueList = (values: readonly string[]): string =>
  values.map((value) => `'${value}'`).join(", ");

const SYNC_RANGE_SQL_VALUES = SYNC_RANGE_DEFINITIONS
  .map(({ value }) => `'${value}'`)
  .join(", ");

const oauthCredentialsTable = pgTable(
  "oauth_credentials",
  {
    accessToken: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    email: text(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    id: uuid().notNull().primaryKey().defaultRandom(),
    needsReauthentication: boolean().notNull().default(false),
    provider: text().notNull(),
    refreshToken: text().notNull(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
    userId: text()
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
  },
  (table) => [
    index("oauth_credentials_user_idx").on(table.userId),
    index("oauth_credentials_provider_idx").on(table.provider),
    index("oauth_credentials_expires_at_idx").on(table.expiresAt),
  ],
);

const caldavCredentialsTable = pgTable("caldav_credentials", {
  authMethod: text().notNull().default("basic"),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  encryptedPassword: text().notNull(),
  id: uuid().notNull().primaryKey().defaultRandom(),
  serverUrl: text().notNull(),
  updatedAt: timestamp({ withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
  username: text().notNull(),
});

const calendarAccountsTable = pgTable(
  "calendar_accounts",
  {
    accountId: text(),
    authType: text().notNull(),
    caldavCredentialId: uuid().references(() => caldavCredentialsTable.id, {
      onDelete: "cascade",
    }),
    calendarsRefreshAttemptedAt: timestamp({ withTimezone: true }),
    calendarsRefreshedAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    displayName: text(),
    email: text(),
    id: uuid().notNull().primaryKey().defaultRandom(),
    needsReauthentication: boolean().notNull().default(false),
    oauthCredentialId: uuid().references(() => oauthCredentialsTable.id, {
      onDelete: "cascade",
    }),
    provider: text().notNull(),
    reauthenticationSource: text(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
    userId: text()
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
  },
  (table) => [
    index("calendar_accounts_user_idx").on(table.userId),
    index("calendar_accounts_provider_idx").on(table.provider),
    index("calendar_accounts_needs_reauth_idx").on(table.needsReauthentication),
    index("calendar_accounts_oauth_credential_idx").on(table.oauthCredentialId),
    index("calendar_accounts_caldav_credential_idx").on(table.caldavCredentialId),
    uniqueIndex("calendar_accounts_provider_account_idx").on(
      table.userId,
      table.provider,
      table.accountId,
    ),
  ],
);

const calendarsTable = pgTable(
  "calendars",
  {
    accountId: uuid()
      .notNull()
      .references(() => calendarAccountsTable.id, { onDelete: "cascade" }),
    calendarType: text().notNull(),
    calendarUrl: text(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    excludeAllDayEvents: boolean().notNull().default(false),
    excludeAvailabilities: text().array().notNull().default([]),
    excludeEventDescription: boolean().notNull().default(true),
    excludeEventLocation: boolean().notNull().default(true),
    excludeEventName: boolean().notNull().default(true),
    excludeFocusTime: boolean().notNull().default(false),
    excludeOutOfOffice: boolean().notNull().default(false),
    excludeTitleKeywords: text().array().notNull().default([]),
    includeInIcalFeed: boolean().notNull().default(false),
    treatFullDayTimedEventsAsAllDay: boolean().notNull().default(false),
    customEventName: text().notNull().default("{{calendar_name}}"),
    markEventsAsPrivate: boolean().notNull().default(false),
    disableEventReminders: boolean().notNull().default(false),
    disabled: boolean().notNull().default(false),
    failureCount: integer().notNull().default(0),
    lastFailureAt: timestamp({ withTimezone: true }),
    nextAttemptAt: timestamp({ withTimezone: true }),
    ingestFailureCount: integer().notNull().default(0),
    ingestLastFailureAt: timestamp({ withTimezone: true }),
    ingestNextAttemptAt: timestamp({ withTimezone: true }),
    ingestFutureRange: text().notNull().default(DEFAULT_FUTURE_SYNC_RANGE),
    ingestHistoricRange: text().notNull().default(DEFAULT_HISTORIC_SYNC_RANGE),
    ingestSeq: integer().notNull().default(0),
    ingestWindowEnd: timestamp({ withTimezone: true }),
    ingestWindowRecordedAt: timestamp({ withTimezone: true }),
    ingestWindowStart: timestamp({ withTimezone: true }),
    providerMissingSince: timestamp({ withTimezone: true }),
    externalCalendarId: text(),
    id: uuid().notNull().primaryKey().defaultRandom(),
    capabilities: text().array().notNull().default(["pull"]),
    name: text().notNull(),
    originalName: text(),
    syncToken: text(),
    storedEventCount: integer(),
    syncFutureRange: text().notNull().default(DEFAULT_FUTURE_SYNC_RANGE),
    syncHistoricRange: text().notNull().default(DEFAULT_HISTORIC_SYNC_RANGE),
    unavailableSince: timestamp({ withTimezone: true }),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
    url: text(),
    userId: text()
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
  },
  (table) => [
    index("calendars_user_idx").on(table.userId),
    index("calendars_account_idx").on(table.accountId),
    index("calendars_capabilities_idx").on(table.capabilities),
    index("calendars_type_idx").on(table.calendarType),
    /*
     * Range columns are plain text so a bad write is only caught when a reader
     * asserts it, far from the writer that caused it. Constraining them here
     * keeps a corrupt persisted value distinguishable from a corrupt read.
     */
    check(
      "calendars_sync_ranges_check",
      sql`"syncHistoricRange" IN (${sql.raw(SYNC_RANGE_SQL_VALUES)}) AND "syncFutureRange" IN (${sql.raw(SYNC_RANGE_SQL_VALUES)})`,
    ),
    check(
      "calendars_ingest_coverage_check",
      sql`"ingestHistoricRange" IN (${sql.raw(SYNC_RANGE_SQL_VALUES)}) AND "ingestFutureRange" IN (${sql.raw(SYNC_RANGE_SQL_VALUES)}) AND (("ingestWindowStart" IS NULL AND "ingestWindowEnd" IS NULL AND "ingestWindowRecordedAt" IS NULL) OR ("ingestWindowStart" IS NOT NULL AND "ingestWindowEnd" IS NOT NULL AND "ingestWindowRecordedAt" IS NOT NULL AND "ingestWindowStart" < "ingestWindowEnd"))`,
    ),
  ],
);

const INGEST_SCHEDULE_PARKED_REASONS = ["ineligible", "credential-rejected", "unresolvable"] as const;

const INGEST_SCHEDULE_PARKED_REASON_SQL_VALUES = INGEST_SCHEDULE_PARKED_REASONS
  .map((reason) => `'${reason}'`)
  .join(", ");

const sourceIngestScheduleTable = pgTable(
  "source_ingest_schedule",
  {
    calendarId: uuid()
      .notNull()
      .primaryKey()
      .references(() => calendarsTable.id, { onDelete: "cascade" }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    dueAt: timestamp({ withTimezone: true }),
    failureCount: integer().notNull().default(0),
    lastAttemptAt: timestamp({ withTimezone: true }),
    lastFailureAt: timestamp({ withTimezone: true }),
    lastSuccessAt: timestamp({ withTimezone: true }),
    leaseToken: uuid(),
    leasedUntil: timestamp({ withTimezone: true }),
    parkedReason: text(),
    releaseSeq: integer().notNull().default(0),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
    wakeCorrelationId: text(),
    wakeDueAt: timestamp({ withTimezone: true }),
    wakeReceivedAt: timestamp({ withTimezone: true }),
    wakeSeq: integer().notNull().default(0),
  },
  (table) => [
    index("source_ingest_schedule_due_idx").on(table.dueAt).where(isNotNull(table.dueAt)),
    index("source_ingest_schedule_wake_idx").on(table.wakeDueAt).where(isNotNull(table.wakeDueAt)),
    check(
      "source_ingest_schedule_parked_reason_check",
      sql`"parkedReason" IS NULL OR "parkedReason" IN (${sql.raw(INGEST_SCHEDULE_PARKED_REASON_SQL_VALUES)})`,
    ),
  ],
);

const calendarRemovalsTable = pgTable(
  "calendar_removals",
  {
    accountId: uuid()
      .notNull()
      .references(() => calendarAccountsTable.id, { onDelete: "cascade" }),
    calendarType: text().notNull(),
    calendarUrl: text(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    externalCalendarId: text(),
    id: uuid().notNull().primaryKey().defaultRandom(),
    userId: text()
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
  },
  (table) => [
    index("calendar_removals_account_idx").on(table.accountId),
    uniqueIndex("calendar_removals_external_idx")
      .on(table.accountId, table.externalCalendarId)
      .where(isNotNull(table.externalCalendarId)),
    uniqueIndex("calendar_removals_url_idx")
      .on(table.accountId, table.calendarUrl)
      .where(isNotNull(table.calendarUrl)),
  ],
);

const calendarPushChannelsTable = pgTable(
  "calendar_push_channels",
  {
    accountId: uuid()
      .notNull()
      .references(() => calendarAccountsTable.id, { onDelete: "cascade" }),
    calendarId: uuid().references(() => calendarsTable.id, { onDelete: "cascade" }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp({ withTimezone: true }),
    failureCount: integer().notNull().default(0),
    id: uuid().notNull().primaryKey().defaultRandom(),
    lastFailureAt: timestamp({ withTimezone: true }),
    lastNotificationAt: timestamp({ withTimezone: true }),
    nextAttemptAt: timestamp({ withTimezone: true }),
    provider: text().notNull(),
    providerChannelId: text(),
    providerResourceId: text(),
    reauthorizeRequestedAt: timestamp({ withTimezone: true }),
    resourcePath: text(),
    secretHash: text().notNull(),
    state: text().notNull().default("registering"),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
    userId: text()
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    verifiedAt: timestamp({ withTimezone: true }),
  },
  (table) => [
    index("calendar_push_channels_account_idx").on(table.accountId),
    index("calendar_push_channels_expiry_idx").on(table.state, table.expiresAt),
    uniqueIndex("calendar_push_channels_provider_channel_idx")
      .on(table.provider, table.providerChannelId)
      .where(isNotNull(table.providerChannelId)),
    uniqueIndex("calendar_push_channels_scope_idx")
      .on(table.provider, table.calendarId)
      .where(sql`${table.calendarId} is not null and ${table.state} in ('registering', 'active', 'degraded')`),
  ],
);

const calendarSnapshotsTable = pgTable("calendar_snapshots", {
  calendarId: uuid()
    .notNull()
    .references(() => calendarsTable.id, { onDelete: "cascade" })
    .unique(),
  contentHash: text(),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  ical: text().notNull(),
  id: uuid().notNull().primaryKey().defaultRandom(),
  public: boolean().notNull().default(false),
});

const eventStatesTable = pgTable(
  "event_states",
  {
    availability: text(),
    calendarId: uuid()
      .notNull()
      .references(() => calendarsTable.id, { onDelete: "cascade" }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    description: text(),
    endTime: timestamp({ withTimezone: true }).notNull(),
    id: uuid().notNull().primaryKey().defaultRandom(),
    location: text(),
    recurrenceRule: text(),
    exceptionDates: text(),
    recurrenceId: timestamp({ withTimezone: true }),
    isAllDay: boolean(),
    sourceEventId: text(),
    sourceEventType: text(),
    sourceEventUid: text(),
    startTime: timestamp({ withTimezone: true }).notNull(),
    startTimeZone: text(),
    title: text(),
  },
  (table) => [
    index("event_states_start_time_idx").on(table.startTime),
    index("event_states_end_time_idx").on(table.endTime),
    index("event_states_calendar_idx").on(table.calendarId),
    uniqueIndex("event_states_source_event_idx")
      .on(table.calendarId, table.sourceEventId)
      .where(isNotNull(table.sourceEventId)),
    uniqueIndex("event_states_recurring_instance_idx")
      .on(table.calendarId, table.sourceEventUid, table.recurrenceId)
      .where(sql`${table.sourceEventId} is null and ${table.recurrenceId} is not null`),
    uniqueIndex("event_states_non_recurring_instance_idx")
      .on(table.calendarId, table.sourceEventUid, table.startTime, table.endTime)
      .where(sql`${table.sourceEventId} is null and ${table.recurrenceId} is null`),
  ],
);

const userEventsTable = pgTable(
  "user_events",
  {
    id: uuid().notNull().primaryKey().defaultRandom(),
    calendarId: uuid()
      .notNull()
      .references(() => calendarsTable.id, { onDelete: "cascade" }),
    userId: text()
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    sourceEventUid: text(),
    title: text(),
    description: text(),
    location: text(),
    availability: text(),
    isAllDay: boolean(),
    startTime: timestamp({ withTimezone: true }).notNull(),
    endTime: timestamp({ withTimezone: true }).notNull(),
    startTimeZone: text(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    index("user_events_user_idx").on(table.userId),
    index("user_events_calendar_idx").on(table.calendarId),
    index("user_events_start_time_idx").on(table.startTime),
    index("user_events_end_time_idx").on(table.endTime),
  ],
);

const userSubscriptionsTable = pgTable("user_subscriptions", {
  plan: text().notNull().default("free"),
  polarSubscriptionId: text(),
  updatedAt: timestamp({ withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
  userId: text()
    .notNull()
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
});

const syncStatusTable = pgTable(
  "sync_status",
  {
    calendarId: uuid()
      .notNull()
      .references(() => calendarsTable.id, { onDelete: "cascade" }),
    id: uuid().notNull().primaryKey().defaultRandom(),
    lastSyncedAt: timestamp({ withTimezone: true }),
    localEventCount: integer().notNull().default(DEFAULT_EVENT_COUNT),
    remoteEventCount: integer().notNull().default(DEFAULT_EVENT_COUNT),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [uniqueIndex("sync_status_calendar_idx").on(table.calendarId)],
);

const userSyncRequestsTable = pgTable("user_sync_requests", {
  requestId: uuid().notNull().defaultRandom(),
  requestedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  userId: text()
    .notNull()
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
});

const eventMappingsTable = pgTable(
  "event_mappings",
  {
    calendarId: uuid()
      .notNull()
      .references(() => calendarsTable.id, { onDelete: "cascade" }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    deleteIdentifier: text(),
    destinationEventUid: text().notNull(),
    endTime: timestamp({ withTimezone: true }).notNull(),
    // Kept as the legacy cascade in Drizzle metadata so 0077 remains additive.
    // The migration runner upgrades the live FK to SET NULL before applying 0077.
    eventStateId: uuid()
      .references(() => eventStatesTable.id, { onDelete: "set null" }),
    id: uuid().notNull().primaryKey().defaultRandom(),
    remoteAvailability: text(),
    remoteContentHash: text(),
    remoteEndTime: timestamp({ withTimezone: true }),
    remoteStartTime: timestamp({ withTimezone: true }),
    syncEventId: text(),
    syncEventHash: text(),
    // Nullable for rolling compatibility with writers from before this column existed.
    // The migration runner backfills it and installs its validated index/checks.
    sourceCalendarId: uuid(),
    startTime: timestamp({ withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex("event_mappings_sync_event_cal_idx")
      .on(table.calendarId, table.syncEventId)
      .where(isNotNull(table.syncEventId)),
    index("event_mappings_calendar_idx").on(table.calendarId),
    index("event_mappings_event_state_idx").on(table.eventStateId),
    index("event_mappings_source_calendar_idx").on(table.sourceCalendarId),
    check(
      "event_mappings_identity_check",
      sql`${table.eventStateId} is not null or ${table.syncEventId} is not null`,
    ),
    index("event_mappings_missing_sync_event_idx")
      .on(table.id)
      .where(isNull(table.syncEventId)),
    index("event_mappings_sync_hash_idx").on(table.syncEventHash),
  ],
);

const sourceDestinationMappingsTable = pgTable(
  "source_destination_mappings",
  {
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    customEventName: text(),
    destinationCalendarId: uuid()
      .notNull()
      .references(() => calendarsTable.id, { onDelete: "cascade" }),
    disableEventReminders: boolean(),
    excludeAllDayEvents: boolean(),
    excludeAvailabilities: text().array(),
    excludeEventDescription: boolean(),
    excludeEventLocation: boolean(),
    excludeEventName: boolean(),
    excludeFocusTime: boolean(),
    excludeOutOfOffice: boolean(),
    excludeTitleKeywords: text().array(),
    firstSyncedAt: timestamp({ withTimezone: true }),
    id: uuid().notNull().primaryKey().defaultRandom(),
    includeUpstreamSources: boolean().notNull().default(false),
    markEventsAsPrivate: boolean(),
    sourceCalendarId: uuid()
      .notNull()
      .references(() => calendarsTable.id, { onDelete: "cascade" }),
  },
  (table) => [
    uniqueIndex("source_destination_mapping_idx").on(
      table.sourceCalendarId,
      table.destinationCalendarId,
    ),
    index("source_destination_mappings_source_idx").on(table.sourceCalendarId),
    index("source_destination_mappings_destination_idx").on(table.destinationCalendarId),
  ],
);

const feedbackTable = pgTable(
  "feedback",
  {
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    id: uuid().notNull().primaryKey().defaultRandom(),
    message: text().notNull(),
    type: text().notNull(),
    userId: text()
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    wantsFollowUp: boolean().notNull().default(false),
  },
  (table) => [index("feedback_user_idx").on(table.userId)],
);

const agentFeedbackTable = pgTable(
  "agent_feedback",
  {
    category: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    deployment: text().notNull(),
    id: uuid().notNull().primaryKey().defaultRandom(),
    intent: text(),
    message: text().notNull(),
    severity: text().notNull(),
    toolName: text(),
    version: text().notNull(),
  },
  (table) => [
    index("agent_feedback_created_at_idx").on(table.createdAt),
    check(
      "agent_feedback_category_check",
      sql`"category" IN (${sql.raw(toSqlValueList(AGENT_FEEDBACK_CATEGORIES))})`,
    ),
    check(
      "agent_feedback_severity_check",
      sql`"severity" IN (${sql.raw(toSqlValueList(AGENT_FEEDBACK_SEVERITIES))})`,
    ),
    check(
      "agent_feedback_deployment_check",
      sql`"deployment" IN (${sql.raw(toSqlValueList(AGENT_FEEDBACK_DEPLOYMENTS))})`,
    ),
  ],
);

const apiTokensTable = pgTable(
  "api_tokens",
  {
    id: uuid().notNull().primaryKey().defaultRandom(),
    userId: text()
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    name: text().notNull(),
    tokenHash: text().notNull().unique(),
    tokenPrefix: text().notNull(),
    lastUsedAt: timestamp({ withTimezone: true }),
    expiresAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("api_tokens_user_idx").on(table.userId),
    uniqueIndex("api_tokens_hash_idx").on(table.tokenHash),
  ],
);

const icalFeedSettingsTable = pgTable("ical_feed_settings", {
  userId: text()
    .notNull()
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  includeEventName: boolean().notNull().default(DEFAULT_FEED_SETTINGS.includeEventName),
  includeEventDescription: boolean()
    .notNull()
    .default(DEFAULT_FEED_SETTINGS.includeEventDescription),
  includeEventLocation: boolean().notNull().default(DEFAULT_FEED_SETTINGS.includeEventLocation),
  excludeAllDayEvents: boolean().notNull().default(DEFAULT_FEED_SETTINGS.excludeAllDayEvents),
  customEventName: text().notNull().default(DEFAULT_FEED_SETTINGS.customEventName),
  updatedAt: timestamp({ withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

const icalFeedsTable = pgTable(
  "ical_feeds",
  {
    id: uuid().notNull().primaryKey().defaultRandom(),
    userId: text()
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    name: text().notNull().default(DEFAULT_FEED_NAME),
    token: text().notNull(),
    isDefault: boolean().notNull().default(false),
    legacyAlias: boolean().notNull().default(false),
    includeEventName: boolean().notNull().default(DEFAULT_FEED_SETTINGS.includeEventName),
    includeEventDescription: boolean()
      .notNull()
      .default(DEFAULT_FEED_SETTINGS.includeEventDescription),
    includeEventLocation: boolean().notNull().default(DEFAULT_FEED_SETTINGS.includeEventLocation),
    excludeAllDayEvents: boolean().notNull().default(DEFAULT_FEED_SETTINGS.excludeAllDayEvents),
    excludeFocusTime: boolean().notNull().default(DEFAULT_FEED_SETTINGS.excludeFocusTime),
    excludeOutOfOffice: boolean().notNull().default(DEFAULT_FEED_SETTINGS.excludeOutOfOffice),
    customEventName: text().notNull().default(DEFAULT_FEED_SETTINGS.customEventName),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    index("ical_feeds_user_idx").on(table.userId),
    uniqueIndex("ical_feeds_token_idx").on(table.token),
    uniqueIndex("ical_feeds_default_idx")
      .on(table.userId)
      .where(eq(table.isDefault, sql`true`)),
  ],
);

const icalFeedCalendarsTable = pgTable(
  "ical_feed_calendars",
  {
    id: uuid().notNull().primaryKey().defaultRandom(),
    feedId: uuid()
      .notNull()
      .references(() => icalFeedsTable.id, { onDelete: "cascade" }),
    calendarId: uuid()
      .notNull()
      .references(() => calendarsTable.id, { onDelete: "cascade" }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("ical_feed_calendar_idx").on(table.feedId, table.calendarId),
    index("ical_feed_calendars_feed_idx").on(table.feedId),
    index("ical_feed_calendars_calendar_idx").on(table.calendarId),
  ],
);

const USER_MILESTONES = [
  "first_calendar_connected",
  "first_sync_created",
  "first_events_copied",
] as const;

type UserMilestone = (typeof USER_MILESTONES)[number];

const USER_MILESTONE_SQL_VALUES = USER_MILESTONES.map((milestone) => `'${milestone}'`).join(", ");

const userMilestonesTable = pgTable(
  "user_milestones",
  {
    id: uuid().notNull().primaryKey().defaultRandom(),
    milestone: text().notNull().$type<UserMilestone>(),
    reachedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    userId: text()
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
  },
  (table) => [
    uniqueIndex("user_milestones_user_milestone_idx").on(table.userId, table.milestone),
    check(
      "user_milestones_milestone_check",
      sql`"milestone" IN (${sql.raw(USER_MILESTONE_SQL_VALUES)})`,
    ),
  ],
);

const userSignUpAttributionsTable = pgTable("user_sign_up_attributions", {
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  landingPath: text(),
  referrerOrigin: text(),
  userId: text()
    .notNull()
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  utmCampaign: text(),
  utmMedium: text(),
  utmSource: text(),
});

const meetingPollsTable = pgTable(
  "meeting_polls",
  {
    id: uuid().notNull().primaryKey().defaultRandom(),
    title: text().notNull(),
    firstDate: text().notNull(),
    lastDate: text().notNull(),
    dayStartMinute: integer().notNull(),
    dayEndMinute: integer().notNull(),
    durationMinutes: integer().notNull(),
    timeZone: text().notNull(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("meeting_polls_expires_at_idx").on(table.expiresAt),
    check("meeting_polls_day_window_check", sql`${table.dayStartMinute} < ${table.dayEndMinute}`),
    check("meeting_polls_duration_check", sql`${table.durationMinutes} > 0`),
  ],
);

const meetingPollParticipantsTable = pgTable(
  "meeting_poll_participants",
  {
    id: uuid().notNull().primaryKey().defaultRandom(),
    pollId: uuid()
      .notNull()
      .references(() => meetingPollsTable.id, { onDelete: "cascade" }),
    name: text().notNull(),
    nameKey: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("meeting_poll_participants_name_idx").on(table.pollId, table.nameKey),
  ],
);

const meetingPollBusyBlocksTable = pgTable(
  "meeting_poll_busy_blocks",
  {
    id: uuid().notNull().primaryKey().defaultRandom(),
    participantId: uuid()
      .notNull()
      .references(() => meetingPollParticipantsTable.id, { onDelete: "cascade" }),
    startsAt: timestamp({ withTimezone: true }).notNull(),
    endsAt: timestamp({ withTimezone: true }).notNull(),
  },
  (table) => [
    index("meeting_poll_busy_blocks_participant_idx").on(table.participantId),
    check("meeting_poll_busy_blocks_span_check", sql`${table.startsAt} < ${table.endsAt}`),
  ],
);

export {
  agentFeedbackTable,
  apiTokensTable,
  caldavCredentialsTable,
  calendarAccountsTable,
  calendarPushChannelsTable,
  calendarRemovalsTable,
  calendarSnapshotsTable,
  calendarsTable,
  eventMappingsTable,
  eventStatesTable,
  feedbackTable,
  icalFeedCalendarsTable,
  icalFeedSettingsTable,
  icalFeedsTable,
  INGEST_SCHEDULE_PARKED_REASONS,
  meetingPollBusyBlocksTable,
  meetingPollParticipantsTable,
  meetingPollsTable,
  oauthCredentialsTable,
  sourceDestinationMappingsTable,
  sourceIngestScheduleTable,
  syncStatusTable,
  userSyncRequestsTable,
  userEventsTable,
  USER_MILESTONES,
  userMilestonesTable,
  userSignUpAttributionsTable,
  userSubscriptionsTable,
};
export type { UserMilestone };
