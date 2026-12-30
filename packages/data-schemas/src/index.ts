import { type } from "arktype";

const proxyableMethods = type("'GET' | 'POST' | 'PUT' | 'DELETE' | 'HEAD' | 'OPTIONS'");

type ProxyableMethods = typeof proxyableMethods.infer;

const planSchema = type("'free' | 'pro'");

const icsFeedFailureReasonSchema = type(
  "'auth-required' | 'not-found' | 'not-calendar' | 'too-large' | 'unreachable'",
);
const oauthConnectFailureReasonSchema = type(
  "'access-declined' | 'account-limit' | 'admin-approval-required' | 'expired' | 'no-mailbox' | 'unknown'",
);
type IcsFeedFailureReason = typeof icsFeedFailureReasonSchema.infer;
type OAuthConnectFailureReason = typeof oauthConnectFailureReasonSchema.infer;
type Plan = typeof planSchema.infer;

const SYNC_RANGE_DEFINITIONS = [
  { label: "1 Week", shift: { amount: 7, unit: "days" }, value: "1_week" },
  { label: "1 Month", shift: { amount: 1, unit: "months" }, value: "1_month" },
  { label: "3 Months", shift: { amount: 3, unit: "months" }, value: "3_months" },
  { label: "6 Months", shift: { amount: 6, unit: "months" }, value: "6_months" },
  { label: "12 Months", shift: { amount: 12, unit: "months" }, value: "12_months" },
  { label: "2 Years", shift: { amount: 24, unit: "months" }, value: "2_years" },
] as const;

const DEFAULT_HISTORIC_SYNC_RANGE = "1_month" as const;
const DEFAULT_FUTURE_SYNC_RANGE = "2_years" as const;

const DEFAULT_FEED_SETTINGS = {
  includeEventName: false,
  includeEventDescription: false,
  includeEventLocation: false,
  excludeAllDayEvents: false,
  excludeFocusTime: false,
  excludeOutOfOffice: false,
  customEventName: "Busy",
} as const;

const DEFAULT_FEED_NAME = "My Calendar" as const;

/* A feed name is shown to the user and must survive a round trip, so an
 * all-whitespace name is rejected rather than silently stored. */
const icalFeedNameSchema = type("string >= 1").narrow(
  (value) => value.trim().length > 0,
);

const syncRangeSchema = type.enumerated(
  ...SYNC_RANGE_DEFINITIONS.map(({ value }) => value),
);
type SyncRange = typeof syncRangeSchema.infer;

const EXCLUDABLE_AVAILABILITY_DEFINITIONS = [
  { label: "Busy", value: "busy" },
  { label: "Free", value: "free" },
  { label: "Tentative", providers: ["outlook", "ics"], value: "tentative" },
] as const;

const excludableAvailabilitySchema = type.enumerated(
  ...EXCLUDABLE_AVAILABILITY_DEFINITIONS.map(({ value }) => value),
);
type ExcludableAvailability = typeof excludableAvailabilitySchema.infer;
type ExcludableAvailabilityDefinition = (typeof EXCLUDABLE_AVAILABILITY_DEFINITIONS)[number];

const getExcludableAvailabilities = (
  provider: string,
): readonly ExcludableAvailabilityDefinition[] =>
  EXCLUDABLE_AVAILABILITY_DEFINITIONS.filter(
    (definition) =>
      !("providers" in definition) || definition.providers.some((id) => id === provider),
  );

const canExcludeAvailability = (provider: string, availability: string): boolean =>
  getExcludableAvailabilities(provider).some(({ value }) => value === availability);

const MAX_EXCLUDE_TITLE_KEYWORDS = 50;
const MAX_EXCLUDE_TITLE_KEYWORD_LENGTH = 100;

const normalizeTitleKeywords = (keywords: readonly string[]): string[] => {
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const keyword of keywords) {
    const trimmed = keyword.trim().slice(0, MAX_EXCLUDE_TITLE_KEYWORD_LENGTH).trim();
    const key = trimmed.toLowerCase();
    if (trimmed && !seen.has(key)) {
      seen.add(key);
      normalized.push(trimmed);
    }
  }
  return normalized.slice(0, MAX_EXCLUDE_TITLE_KEYWORDS);
};

const excludeTitleKeywordsSchema = type(`0 < string <= ${MAX_EXCLUDE_TITLE_KEYWORD_LENGTH}`)
  .array()
  .atMostLength(MAX_EXCLUDE_TITLE_KEYWORDS);

const billingPeriodSchema = type("'monthly' | 'yearly'");
type BillingPeriod = typeof billingPeriodSchema.infer;

const feedbackRequestSchema = type({
  message: "string",
  type: "'feedback' | 'report'",
  "wantsFollowUp?": "boolean",
  "+": "reject",
});
type FeedbackRequest = typeof feedbackRequestSchema.infer;

const createSourceSchema = type({
  "name?": "string",
  url: "string",
  "+": "reject",
});

type CreateSource = typeof createSourceSchema.infer;

const stringSchema = type("string");

const googleConferenceDataSchema = type({
  "conferenceId?": "string",
  "conferenceSolution?": { "key?": { "type?": "string" }, "name?": "string" },
  "entryPoints?": type({
    "entryPointType?": "string",
    "label?": "string",
    "pin?": "string",
    "uri?": "string",
  }).array(),
});
type GoogleConferenceData = typeof googleConferenceDataSchema.infer;

const googleEventSchema = type({
  "conferenceData?": googleConferenceDataSchema,
  "description?": "string",
  "end?": { "date?": "string", "dateTime?": "string", "timeZone?": "string" },
  "eventType?": "string",
  "hangoutLink?": "string",
  "iCalUID?": "string",
  "id?": "string",
  "location?": "string",
  "recurrence?": "string[]",
  "reminders?": {
    "overrides?": type({ method: "string", minutes: "number" }).array(),
    useDefault: "boolean",
  },
  "start?": { "date?": "string", "dateTime?": "string", "timeZone?": "string" },
  "status?": "'confirmed' | 'tentative' | 'cancelled'",
  "summary?": "string",
  "transparency?": "string",
  "visibility?": "string",
  "workingLocationProperties?": {
    "customLocation?": { "label?": "string" },
    "homeOffice?": "unknown",
    "officeLocation?": { "buildingId?": "string", "deskId?": "string", "floorId?": "string", "floorSectionId?": "string", "label?": "string" },
    "type?": "string",
  },
});
type GoogleEvent = typeof googleEventSchema.infer;

const googleEventListSchema = type({
  "items?": googleEventSchema.array(),
  "nextPageToken?": "string",
  "nextSyncToken?": "string",
});
type GoogleEventList = typeof googleEventListSchema.infer;

const googleAttendeeSchema = type({
  "email?": "string",
  "responseStatus?": "string",
  "self?": "boolean",
});
type GoogleAttendee = typeof googleAttendeeSchema.infer;

const googleEventWithAttendeesSchema = googleEventSchema.and({
  "attendees?": googleAttendeeSchema.array(),
  "organizer?": { "email?": "string", "displayName?": "string" },
});
type GoogleEventWithAttendees = typeof googleEventWithAttendeesSchema.infer;

const googleEventWithAttendeesListSchema = type({
  "items?": googleEventWithAttendeesSchema.array(),
  "nextPageToken?": "string",
});
type GoogleEventWithAttendeesList = typeof googleEventWithAttendeesListSchema.infer;

const googleSeriesEventSchema = googleEventWithAttendeesSchema.and({
  "organizer?": { "self?": "boolean" },
  "originalStartTime?": { "date?": "string", "dateTime?": "string", "timeZone?": "string" },
  "recurringEventId?": "string",
});
type GoogleSeriesEvent = typeof googleSeriesEventSchema.infer;

const googleSeriesInstanceListSchema = type({
  "items?": googleSeriesEventSchema.array(),
  "nextPageToken?": "string",
});

const googleApiErrorSchema = type({
  "error?": {
    "code?": "number",
    "message?": "string",
    "status?": "string",
    "errors?": type({ "reason?": "string" }).array(),
    "details?": type({ "reason?": "string" }).array(),
  },
});
type GoogleApiError = typeof googleApiErrorSchema.infer;

const googleTokenResponseSchema = type({
  access_token: "string",
  expires_in: "number",
  "refresh_token?": "string",
  scope: "string",
  token_type: "string",
});
type GoogleTokenResponse = typeof googleTokenResponseSchema.infer;

const googleUserInfoSchema = type({
  email: "string",
  "family_name?": "string",
  "given_name?": "string",
  id: "string",
  "name?": "string",
  "picture?": "string",
  "verified_email?": "boolean",
});
type GoogleUserInfo = typeof googleUserInfoSchema.infer;

const microsoftTokenResponseSchema = type({
  access_token: "string",
  expires_in: "number",
  "refresh_token?": "string",
  scope: "string",
  token_type: "string",
});
type MicrosoftTokenResponse = typeof microsoftTokenResponseSchema.infer;

const microsoftUserInfoSchema = type({
  "displayName?": "string",
  id: "string",
  "mail?": "string | null",
  "userPrincipalName?": "string",
});
type MicrosoftUserInfo = typeof microsoftUserInfoSchema.infer;

const outlookRecurrenceSchema = type({
  pattern: {
    type: "string",
    interval: "number",
    "daysOfWeek?": "string[]",
    "dayOfMonth?": "number",
    "index?": "string",
    "month?": "number",
    "firstDayOfWeek?": "string",
  },
  range: {
    type: "string",
    startDate: "string",
    "endDate?": "string",
    "numberOfOccurrences?": "number",
    "recurrenceTimeZone?": "string | null",
  },
});

const outlookEventSchema = type({
  "@removed?": { "reason?": "'deleted' | 'changed'" },
  "body?": type({ "content?": "string", "contentType?": "string" }).or(type("null")),
  "categories?": "string[]",
  "createdDateTime?": "string",
  "end?": { "dateTime?": "string", "timeZone?": "string" },
  "iCalUId?": "string | null",
  "id?": "string",
  "isAllDay?": "boolean",
  "isCancelled?": "boolean",
  "isReminderOn?": "boolean",
  "lastModifiedDateTime?": "string",
  "location?": { "displayName?": "string" },
  "onlineMeeting?": type({ "joinUrl?": "string | null" }).or(type("null")),
  "onlineMeetingUrl?": "string | null",
  "originalEndTimeZone?": "string",
  "originalStartTimeZone?": "string",
  "recurrence?": outlookRecurrenceSchema.or(type("null")),
  "sensitivity?": "string",
  "showAs?": "string",
  "start?": { "dateTime?": "string", "timeZone?": "string" },
  "subject?": "string | null",
  "seriesMasterId?": "string | null",
  "type?": "string",
});
type OutlookEvent = typeof outlookEventSchema.infer;

const outlookEventListSchema = type({
  "@odata.deltaLink?": "string",
  "@odata.nextLink?": "string",
  "value?": outlookEventSchema.array(),
});
type OutlookEventList = typeof outlookEventListSchema.infer;

const outlookSeriesEventSchema = outlookEventSchema.and({
  "attendees?": type({ "emailAddress?": "unknown", "type?": "string" }).array(),
  "cancelledOccurrences?": type("string[]").or(type("null")),
  "exceptionOccurrences?": type({ "id?": "string" }).array().or(type("null")),
  "isOrganizer?": "boolean",
  "occurrenceId?": "string | null",
  "originalStart?": "string | null",
});
type OutlookSeriesEvent = typeof outlookSeriesEventSchema.infer;
type OutlookRecurrence = typeof outlookRecurrenceSchema.infer;

const outlookSeriesInstanceListSchema = type({
  "@odata.nextLink?": "string",
  "value?": outlookSeriesEventSchema.array(),
});

const outlookCalendarViewEventSchema = type({
  "id?": "string",
  "iCalUId?": "string | null",
  "subject?": "string | null",
  "bodyPreview?": "string",
  "location?": { "displayName?": "string" },
  "start?": { "dateTime?": "string", "timeZone?": "string" },
  "end?": { "dateTime?": "string", "timeZone?": "string" },
  "isAllDay?": "boolean",
  "responseStatus?": { "response?": "string" },
  "organizer?": { "emailAddress?": { "address?": "string", "name?": "string" } },
});
type OutlookCalendarViewEvent = typeof outlookCalendarViewEventSchema.infer;

const outlookCalendarViewListSchema = type({
  "value?": outlookCalendarViewEventSchema.array(),
  "@odata.nextLink?": "string",
});
type OutlookCalendarViewList = typeof outlookCalendarViewListSchema.infer;

const microsoftApiErrorSchema = type({
  "error?": { "code?": "string", "message?": "string" },
});
type MicrosoftApiError = typeof microsoftApiErrorSchema.infer;

const microsoftGraphBatchResponseSchema = type({
  responses: type({
    "body?": "unknown",
    "headers?": "Record<string, string>",
    id: "string",
    status: "number",
  }).array(),
});
type MicrosoftGraphBatchResponse = typeof microsoftGraphBatchResponseSchema.infer;

const authSocialProvidersSchema = type({
  google: "boolean",
  microsoft: "boolean",
  "oidc?": "boolean",
  "+": "reject",
});
type AuthSocialProviders = typeof authSocialProvidersSchema.infer;

const authCapabilitiesSchema = type({
  commercialMode: "boolean",
  credentialMode: "'email' | 'username'",
  "disableLocalAuth?": "boolean",
  "disableSignUp?": "boolean",
  "oidcProviderName?": "string",
  requiresEmailVerification: "boolean",
  socialProviders: authSocialProvidersSchema,
  supportsChangePassword: "boolean",
  supportsPasskeys: "boolean",
  supportsPasswordReset: "boolean",
  "+": "reject",
});
type AuthCapabilities = typeof authCapabilitiesSchema.infer;

const socketMessageSchema = type({
  "data?": "unknown",
  event: "string",
});
type SocketMessage = typeof socketMessageSchema.infer;

const syncOperationSchema = type({
  eventTime: "string",
  type: "'add' | 'remove'",
});
type SyncOperation = typeof syncOperationSchema.infer;

const syncStatusSchema = type({
  destinationId: "string",
  "error?": "string",
  inSync: "boolean",
  "lastOperation?": syncOperationSchema,
  "lastSyncedAt?": "string",
  localEventCount: "number",
  "needsReauthentication?": "boolean",
  "progress?": { current: "number", total: "number" },
  remoteEventCount: "number",
  "stage?": "'fetching' | 'comparing' | 'processing' | 'error'",
  status: "'idle' | 'syncing' | 'error'",
});
type SyncStatus = typeof syncStatusSchema.infer;

const syncAggregateSchema = type({
  "emittedAt?": "string",
  progressPercent: "number",
  seq: "number",
  syncEventsProcessed: "number",
  syncEventsRemaining: "number",
  syncEventsTotal: "number",
  "syncSecondsRemaining?": "number",
  syncing: "boolean",
  "lastSyncedAt?": "string | null",
});
type SyncAggregate = typeof syncAggregateSchema.infer;

const broadcastMessageSchema = type({
  data: "unknown",
  event: "string",
  userId: "string",
});
type BroadcastMessage = typeof broadcastMessageSchema.infer;

const userSchema = type({
  "email?": "string",
  "emailVerified?": "boolean",
  id: "string",
  "name?": "string",
  "username?": "string",
});
type User = typeof userSchema.infer;

const signUpBodySchema = type({
  email: "string",
  "name?": "string",
  "password?": "string",
  "+": "reject",
});
type SignUpBody = typeof signUpBodySchema.infer;

const caldavDiscoverRequestSchema = type({
  password: "string",
  serverUrl: "string",
  username: "string",
  "+": "reject",
});
type CalDAVDiscoverRequest = typeof caldavDiscoverRequestSchema.infer;

const caldavConnectRequestSchema = type({
  calendarUrl: "string",
  password: "string",
  "provider?": "string",
  serverUrl: "string",
  username: "string",
  "+": "reject",
});
type CalDAVConnectRequest = typeof caldavConnectRequestSchema.infer;

const updateSourceDestinationsSchema = type({
  destinationIds: "string[]",
  "+": "reject",
});
type UpdateSourceDestinations = typeof updateSourceDestinationsSchema.infer;

const checkoutSuccessEventSchema = type({
  "currency?": "string",
  "id?": "string",
  "totalAmount?": "number",
});
type CheckoutSuccessEvent = typeof checkoutSuccessEventSchema.infer;

const googleCalendarListEntrySchema = type({
  accessRole: "'freeBusyReader' | 'reader' | 'writer' | 'owner'",
  "backgroundColor?": "string",
  "description?": "string",
  "foregroundColor?": "string",
  id: "string",
  "primary?": "boolean",
  "summary?": "string",
});
type GoogleCalendarListEntry = typeof googleCalendarListEntrySchema.infer;

/*
 * Google omits empty arrays, and entries are validated one by one so an unusual calendar
 * costs that calendar rather than the whole account.
 */
const googleCalendarListResponseSchema = type({
  "items?": "unknown[]",
  kind: "'calendar#calendarList'",
  "nextPageToken?": "string",
});
type GoogleCalendarListResponse = typeof googleCalendarListResponseSchema.infer;

const createOAuthSourceSchema = type({
  "destinationId?": "string",
  externalCalendarId: "string",
  name: "string",
  "oauthSourceCredentialId?": "string",
  "syncFocusTime?": "boolean",
  "syncOutOfOffice?": "boolean",
  "+": "reject",
});
type CreateOAuthSource = typeof createOAuthSourceSchema.infer;

const caldavCalendarSelectionSchema = type({
  calendarUrl: "string",
  name: "string",
  "+": "reject",
});

const importCalDAVCalendarsSchema = type({
  authMethod: "'basic' | 'digest'",
  calendars: caldavCalendarSelectionSchema.array().atLeastLength(1),
  password: "string",
  provider: "'caldav' | 'fastmail' | 'icloud'",
  serverUrl: "string",
  username: "string",
  "+": "reject",
});
type ImportCalDAVCalendars = typeof importCalDAVCalendarsSchema.infer;

const caldavDiscoverSourceSchema = type({
  password: "string",
  serverUrl: "string",
  username: "string",
  "+": "reject",
});
type CalDAVDiscoverSource = typeof caldavDiscoverSourceSchema.infer;

const oauthCalendarSourceSchema = type({
  createdAt: "string",
  destinationId: "string",
  email: "string | null",
  externalCalendarId: "string",
  id: "string",
  name: "string",
  provider: "string",
});
type OAuthCalendarSource = typeof oauthCalendarSourceSchema.infer;

const updateOAuthSourceDestinationsSchema = type({
  destinationIds: "string[]",
  "+": "reject",
});
type UpdateOAuthSourceDestinations = typeof updateOAuthSourceDestinationsSchema.infer;

/*
 * ICS recurrence-related shapes mirroring ts-ics's IcsDateObject and IcsRecurrenceRule.
 * Date fields use `string.date.iso.parse` so values stored as ISO strings in JSON text
 * are validated and morphed back into Date instances on read — ts-ics requires real Date
 * objects on its in-memory shape.
 */
const icsWeekDaySchema = type("'SU' | 'MO' | 'TU' | 'WE' | 'TH' | 'FR' | 'SA'");

const icsDateObjectSchema = type({
  date: "string.date.iso.parse",
  "type?": "'DATE' | 'DATE-TIME'",
  "local?": {
    date: "string.date.iso.parse",
    timezone: "string",
    tzoffset: "string",
  },
});
type StoredIcsDateObject = typeof icsDateObjectSchema.infer;

const icsDurationSchema = type({
  "before?": "boolean",
  "weeks?": "number",
  "days?": "number",
  "hours?": "number",
  "minutes?": "number",
  "seconds?": "number",
});

const icsRecurrenceRuleSchema = type({
  frequency: "'SECONDLY' | 'MINUTELY' | 'HOURLY' | 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY'",
  "until?": icsDateObjectSchema,
  "count?": "number",
  "interval?": "number",
  "bySecond?": "number[]",
  "byMinute?": "number[]",
  "byHour?": "number[]",
  "byDay?": type({ day: icsWeekDaySchema, "occurrence?": "number" }).array(),
  "byMonthday?": "number[]",
  "byYearday?": "number[]",
  "byWeekNo?": "number[]",
  "byMonth?": "number[]",
  "bySetPos?": "number[]",
  "workweekStart?": icsWeekDaySchema,
});
const storedIcsRecurrenceRuleSchema = icsRecurrenceRuleSchema.and({
  "recurrenceDuration?": icsDurationSchema,
});
type StoredIcsRecurrenceRule = typeof storedIcsRecurrenceRuleSchema.infer;

const icsExceptionDatesSchema = icsDateObjectSchema.array();
type StoredIcsExceptionDates = typeof icsExceptionDatesSchema.infer;

const DEFAULT_SOURCE_SYNC_RULES = {
  customEventName: "{{calendar_name}}",
  excludeEventDescription: true,
  excludeEventLocation: true,
  excludeEventName: true,
  includeInIcalFeed: true,
} as const;

const applySourceSyncDefaults = <TValues extends object>(
  values: TValues,
): TValues & typeof DEFAULT_SOURCE_SYNC_RULES => ({
  ...DEFAULT_SOURCE_SYNC_RULES,
  ...values,
});

const SYNC_RULE_FIELDS = [
  "customEventName",
  "disableEventReminders",
  "excludeAllDayEvents",
  "excludeAvailabilities",
  "excludeEventDescription",
  "excludeEventLocation",
  "excludeEventMeetingLink",
  "excludeEventName",
  "excludeFocusTime",
  "excludeOutOfOffice",
  "excludeTitleKeywords",
  "markEventsAsPrivate",
] as const;
type SyncRuleField = (typeof SYNC_RULE_FIELDS)[number];

interface SyncRules<TAvailability extends string = string> {
  customEventName: string;
  disableEventReminders: boolean;
  excludeAllDayEvents: boolean;
  excludeAvailabilities: TAvailability[];
  excludeEventDescription: boolean;
  excludeEventLocation: boolean;
  excludeEventMeetingLink: boolean;
  excludeEventName: boolean;
  excludeFocusTime: boolean;
  excludeOutOfOffice: boolean;
  excludeTitleKeywords: string[];
  markEventsAsPrivate: boolean;
}

type SyncRuleOverrides<TAvailability extends string = string> = {
  [Field in SyncRuleField]: SyncRules<TAvailability>[Field] | null;
};

const NO_SYNC_RULE_OVERRIDES: Readonly<SyncRuleOverrides<never>> = Object.freeze({
  customEventName: null,
  disableEventReminders: null,
  excludeAllDayEvents: null,
  excludeAvailabilities: null,
  excludeEventDescription: null,
  excludeEventLocation: null,
  excludeEventMeetingLink: null,
  excludeEventName: null,
  excludeFocusTime: null,
  excludeOutOfOffice: null,
  excludeTitleKeywords: null,
  markEventsAsPrivate: null,
});

const resolveSyncRules = <TAvailability extends string>(
  source: SyncRules<TAvailability>,
  overrides: Readonly<SyncRuleOverrides<TAvailability>> | null | undefined,
): SyncRules<TAvailability> => {
  const applied = overrides ?? NO_SYNC_RULE_OVERRIDES;
  return {
    customEventName: applied.customEventName ?? source.customEventName,
    disableEventReminders: applied.disableEventReminders ?? source.disableEventReminders,
    excludeAllDayEvents: applied.excludeAllDayEvents ?? source.excludeAllDayEvents,
    excludeAvailabilities: applied.excludeAvailabilities ?? source.excludeAvailabilities,
    excludeEventDescription: applied.excludeEventDescription ?? source.excludeEventDescription,
    excludeEventLocation: applied.excludeEventLocation ?? source.excludeEventLocation,
    excludeEventMeetingLink: applied.excludeEventMeetingLink ?? source.excludeEventMeetingLink,
    excludeEventName: applied.excludeEventName ?? source.excludeEventName,
    excludeFocusTime: applied.excludeFocusTime ?? source.excludeFocusTime,
    excludeOutOfOffice: applied.excludeOutOfOffice ?? source.excludeOutOfOffice,
    excludeTitleKeywords: applied.excludeTitleKeywords ?? source.excludeTitleKeywords,
    markEventsAsPrivate: applied.markEventsAsPrivate ?? source.markEventsAsPrivate,
  };
};

const listOverriddenSyncRuleFields = (
  overrides: Readonly<SyncRuleOverrides> | null | undefined,
): SyncRuleField[] => {
  if (!overrides) {
    return [];
  }
  return SYNC_RULE_FIELDS.filter((field) => overrides[field] !== null);
};

const hasSyncRuleOverrides = (
  overrides: Readonly<SyncRuleOverrides> | null | undefined,
): boolean => listOverriddenSyncRuleFields(overrides).length > 0;

const syncRuleOverridesPatchSchema = type({
  "customEventName?": "string | null",
  "disableEventReminders?": "boolean | null",
  "excludeAllDayEvents?": "boolean | null",
  "excludeAvailabilities?": excludableAvailabilitySchema.array().or("null"),
  "excludeEventDescription?": "boolean | null",
  "excludeEventLocation?": "boolean | null",
  "excludeEventMeetingLink?": "boolean | null",
  "excludeEventName?": "boolean | null",
  "excludeFocusTime?": "boolean | null",
  "excludeOutOfOffice?": "boolean | null",
  "excludeTitleKeywords?": excludeTitleKeywordsSchema.or("null"),
  "includeUpstreamSources?": "boolean",
  "markEventsAsPrivate?": "boolean | null",
  "+": "reject",
});
type SyncRuleOverridesPatch = typeof syncRuleOverridesPatchSchema.infer;

const apiErrorBodySchema = type({ error: "string | null" });
type ApiErrorBody = typeof apiErrorBodySchema.infer;

const readApiErrorMessage = (body: unknown): string | null => {
  if (!apiErrorBodySchema.allows(body)) {
    return null;
  }
  return body.error;
};
const pushChannelStateSchema = type(
  "'active' | 'degraded' | 'failed' | 'registering' | 'removed'",
);
type PushChannelStateValue = typeof pushChannelStateSchema.infer;

const graphNotificationSchema = type({
  subscriptionId: "string",
  "changeType?": "string",
  "clientState?": "string | null",
  "id?": "string",
  "lifecycleEvent?": "string",
  "resource?": "string",
  "resourceData?": "unknown",
  "subscriptionExpirationDateTime?": "string",
  "tenantId?": "string",
});
type GraphNotification = typeof graphNotificationSchema.infer;

const graphNotificationCollectionSchema = type({
  value: graphNotificationSchema.array(),
});
type GraphNotificationCollection = typeof graphNotificationCollectionSchema.infer;

const googleWatchHeadersSchema = type({
  channelId: "string",
  token: "string",
  "messageNumber?": "string",
  "resourceId?": "string",
  "resourceState?": "string",
});
type GoogleWatchHeaders = typeof googleWatchHeadersSchema.infer;

export {
  icsFeedFailureReasonSchema,
  oauthConnectFailureReasonSchema,
  DEFAULT_FEED_NAME,
  DEFAULT_FEED_SETTINGS,
  DEFAULT_SOURCE_SYNC_RULES,
  NO_SYNC_RULE_OVERRIDES,
  SYNC_RULE_FIELDS,
  hasSyncRuleOverrides,
  listOverriddenSyncRuleFields,
  resolveSyncRules,
  syncRuleOverridesPatchSchema,
  apiErrorBodySchema,
  applySourceSyncDefaults,
  readApiErrorMessage,
  DEFAULT_FUTURE_SYNC_RANGE,
  DEFAULT_HISTORIC_SYNC_RANGE,
  SYNC_RANGE_DEFINITIONS,
  EXCLUDABLE_AVAILABILITY_DEFINITIONS,
  MAX_EXCLUDE_TITLE_KEYWORDS,
  MAX_EXCLUDE_TITLE_KEYWORD_LENGTH,
  canExcludeAvailability,
  excludableAvailabilitySchema,
  excludeTitleKeywordsSchema,
  getExcludableAvailabilities,
  normalizeTitleKeywords,
  proxyableMethods,
  planSchema,
  syncRangeSchema,
  icalFeedNameSchema,
  billingPeriodSchema,
  feedbackRequestSchema,
  createSourceSchema,
  stringSchema,
  googleConferenceDataSchema,
  googleEventSchema,
  googleEventListSchema,
  googleAttendeeSchema,
  googleEventWithAttendeesSchema,
  googleEventWithAttendeesListSchema,
  googleSeriesEventSchema,
  googleSeriesInstanceListSchema,
  googleApiErrorSchema,
  googleTokenResponseSchema,
  googleUserInfoSchema,
  microsoftTokenResponseSchema,
  microsoftUserInfoSchema,
  outlookEventSchema,
  outlookEventListSchema,
  outlookSeriesEventSchema,
  outlookSeriesInstanceListSchema,
  outlookCalendarViewEventSchema,
  outlookCalendarViewListSchema,
  microsoftApiErrorSchema,
  microsoftGraphBatchResponseSchema,
  authSocialProvidersSchema,
  authCapabilitiesSchema,
  socketMessageSchema,
  syncOperationSchema,
  syncStatusSchema,
  syncAggregateSchema,
  broadcastMessageSchema,
  userSchema,
  signUpBodySchema,
  caldavDiscoverRequestSchema,
  caldavConnectRequestSchema,
  updateSourceDestinationsSchema,
  checkoutSuccessEventSchema,
  googleCalendarListEntrySchema,
  googleCalendarListResponseSchema,
  createOAuthSourceSchema,
  importCalDAVCalendarsSchema,
  caldavDiscoverSourceSchema,
  oauthCalendarSourceSchema,
  updateOAuthSourceDestinationsSchema,
  icsWeekDaySchema,
  icsDateObjectSchema,
  icsDurationSchema,
  icsRecurrenceRuleSchema,
  storedIcsRecurrenceRuleSchema,
  icsExceptionDatesSchema,
  googleWatchHeadersSchema,
  graphNotificationCollectionSchema,
  graphNotificationSchema,
  pushChannelStateSchema,
};

export type {
  IcsFeedFailureReason,
  OAuthConnectFailureReason,
  ProxyableMethods,
  Plan,
  SyncRange,
  ExcludableAvailability,
  BillingPeriod,
  FeedbackRequest,
  CreateSource,
  GoogleConferenceData,
  GoogleEvent,
  GoogleEventList,
  GoogleAttendee,
  GoogleEventWithAttendees,
  GoogleEventWithAttendeesList,
  GoogleSeriesEvent,
  GoogleApiError,
  GoogleTokenResponse,
  GoogleUserInfo,
  MicrosoftTokenResponse,
  MicrosoftUserInfo,
  OutlookEvent,
  OutlookEventList,
  OutlookRecurrence,
  OutlookSeriesEvent,
  OutlookCalendarViewEvent,
  OutlookCalendarViewList,
  MicrosoftApiError,
  MicrosoftGraphBatchResponse,
  AuthSocialProviders,
  AuthCapabilities,
  SocketMessage,
  SyncOperation,
  SyncStatus,
  SyncAggregate,
  BroadcastMessage,
  User,
  SignUpBody,
  CalDAVDiscoverRequest,
  CalDAVConnectRequest,
  UpdateSourceDestinations,
  CheckoutSuccessEvent,
  GoogleCalendarListEntry,
  GoogleCalendarListResponse,
  CreateOAuthSource,
  ImportCalDAVCalendars,
  CalDAVDiscoverSource,
  OAuthCalendarSource,
  UpdateOAuthSourceDestinations,
  StoredIcsDateObject,
  StoredIcsRecurrenceRule,
  StoredIcsExceptionDates,
  ApiErrorBody,
  GoogleWatchHeaders,
  GraphNotification,
  GraphNotificationCollection,
  PushChannelStateValue,
  SyncRuleField,
  SyncRuleOverrides,
  SyncRuleOverridesPatch,
  SyncRules,
};

export {
  AGENT_FEEDBACK_CATEGORIES,
  AGENT_FEEDBACK_DEPLOYMENTS,
  AGENT_FEEDBACK_SEVERITIES,
  AGENT_FEEDBACK_TOOL_NAME_PATTERN,
  AGENT_FEEDBACK_USER_AGENT_PREFIX,
  DEFAULT_AGENT_FEEDBACK_SEVERITY,
  MAX_AGENT_FEEDBACK_BODY_BYTES,
  MAX_AGENT_FEEDBACK_MESSAGE_LENGTH,
  MAX_AGENT_INTENT_LENGTH,
  agentFeedbackRequestSchema,
} from "./agent-feedback";
export type {
  AgentFeedbackCategory,
  AgentFeedbackDeployment,
  AgentFeedbackRequest,
  AgentFeedbackSeverity,
} from "./agent-feedback";
export {
  MAX_LANDING_PATH_LENGTH,
  MAX_REFERRER_ORIGIN_LENGTH,
  MAX_UTM_VALUE_LENGTH,
  SIGN_UP_ATTRIBUTION_FIELDS,
  parseSignUpAttribution,
} from "./sign-up-attribution";
export type { SignUpAttribution } from "./sign-up-attribution";
export { BILLING_LIMIT_TYPES, FUNNEL_EVENT_PATH, ONBOARDING_FUNNEL_STEPS } from "./funnel-events";
export type {
  BillingLimitShownEvent,
  BillingLimitType,
  BillingUpgradeViewedEvent,
  FunnelEvent,
  OnboardingFunnelStep,
  OnboardingStepViewedEvent,
} from "./funnel-events";
