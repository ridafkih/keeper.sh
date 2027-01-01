export { createGoogleSourceFetcher, type GoogleSourceFetcherConfig } from "./source/fetch-adapter";
export { listUserCalendars, CalendarListError } from "./source/utils/list-calendars";
export {
  fetchCalendarEvents,
  parseGoogleEvents,
  EventsFetchError,
} from "./source/utils/fetch-events";
export type {
  GoogleCalendarListEntry,
  GoogleCalendarListResponse,
  GoogleEventDateTime,
  GoogleCalendarEvent,
  GoogleEventsListResponse,
  FetchEventsOptions,
  FetchEventsResult,
  EventTimeSlot,
} from "./source/types";

export {
  createGoogleSyncProvider,
  type GoogleSyncProviderConfig,
} from "./destination/provider";
export {
  getGoogleAccountsByPlan,
  getGoogleAccountsForUser,
  type GoogleAccount,
} from "./destination/sync";

export {
  GOOGLE_CALENDAR_API,
  GOOGLE_CALENDAR_EVENTS_URL,
  GOOGLE_CALENDAR_LIST_URL,
  GOOGLE_CALENDAR_MAX_RESULTS,
  GONE_STATUS,
} from "./shared/api";
export {
  GoogleBatchApiError,
  GoogleCalendarApiError,
  hasRateLimitMessage,
  isAuthError,
  isGoogleQuotaExceededError,
  isGoogleWriteAccessDeniedError,
  isSimpleAuthError,
} from "./shared/errors";
export { parseEventDateTime, parseEventTime } from "./shared/date-time";
export type { GoogleDateTime, PartialGoogleDateTime, GoogleApiError } from "./types";
