import type { RedisRateLimiter } from "../../../core/utils/redis-rate-limiter";

interface OutlookCalendarListEntry {
  id: string;
  name: string;
  color?: string;
  isDefaultCalendar?: boolean;
  canEdit?: boolean;
  owner?: {
    name?: string;
    address?: string;
  };
}

interface OutlookCalendarListResponse {
  value: OutlookCalendarListEntry[];
  "@odata.nextLink"?: string;
}

interface OutlookEventDateTime {
  dateTime?: string;
  timeZone?: string;
}

interface OutlookRemovedInfo {
  reason?: "deleted" | "changed";
}

interface OutlookCalendarEvent {
  id?: string;
  iCalUId?: string | null;
  categories?: string[];
  isAllDay?: boolean;
  isCancelled?: boolean;
  subject?: string | null;
  body?: { contentType?: string; content?: string } | null;
  location?: { displayName?: string };
  onlineMeeting?: { joinUrl?: string | null } | null;
  onlineMeetingUrl?: string | null;
  showAs?: string;
  start?: OutlookEventDateTime;
  end?: OutlookEventDateTime;
  createdDateTime?: string;
  lastModifiedDateTime?: string;
  originalEndTimeZone?: string;
  originalStartTimeZone?: string;
  seriesMasterId?: string | null;
  type?: string;
  "@removed"?: OutlookRemovedInfo;
}

interface OutlookEventsListResponse {
  value?: OutlookCalendarEvent[];
  "@odata.nextLink"?: string;
  "@odata.deltaLink"?: string;
}

interface FetchEventsOptions {
  accessToken: string;
  calendarId: string;
  deltaLink?: string;
  timeMin?: Date;
  timeMax?: Date;
  rateLimiter?: RedisRateLimiter;
  signal?: AbortSignal;
}

interface FetchEventsResult {
  events: OutlookCalendarEvent[];
  nextDeltaLink?: string;
  fullSyncRequired: boolean;
  isDeltaSync?: boolean;
  changedEventIds?: string[];
  cancelledEventIds?: string[];
  /** Series masters whose instance expansion returned nothing for the range. */
  unexpandedSeriesMasterCount?: number;
}

interface EventTimeSlot {
  uid: string;
  sourceEventId?: string;
  startTime: Date;
  endTime: Date;
  sourceEventType?: "tentative";
  availability?: "busy" | "free" | "oof" | "workingElsewhere";
  isAllDay?: boolean;
  startTimeZone?: string;
  title?: string;
  description?: string;
  location?: string;
  meetingLink?: string;
}

export type {
  OutlookCalendarListEntry,
  OutlookCalendarListResponse,
  OutlookEventDateTime,
  OutlookCalendarEvent,
  OutlookEventsListResponse,
  FetchEventsOptions,
  FetchEventsResult,
  EventTimeSlot,
};
