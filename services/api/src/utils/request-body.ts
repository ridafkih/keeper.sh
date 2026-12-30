import { type } from "arktype";
import {
  excludableAvailabilitySchema,
  excludeTitleKeywordsSchema,
  syncRangeSchema,
} from "@keeper.sh/data-schemas";

const calendarIdsBodySchema = type({
  calendarIds: "string[]",
  "+": "reject",
});
type CalendarIdsBody = typeof calendarIdsBodySchema.infer;

const calendarToggleBodySchema = type({
  calendarId: "string",
  enabled: "boolean",
  "+": "reject",
});

const sourcePatchBodySchema = type({
  "name?": "string",
  "customEventName?": "string",
  "excludeAllDayEvents?": "boolean",
  "excludeAvailabilities?": excludableAvailabilitySchema.array(),
  "excludeEventDescription?": "boolean",
  "excludeEventLocation?": "boolean",
  "excludeEventMeetingLink?": "boolean",
  "excludeEventName?": "boolean",
  "excludeFocusTime?": "boolean",
  "excludeFreeEvents?": "boolean",
  "excludeOutOfOffice?": "boolean",
  "excludeTitleKeywords?": excludeTitleKeywordsSchema,
  "includeInIcalFeed?": "boolean",
  "treatFullDayTimedEventsAsAllDay?": "boolean",
  "syncHistoricRange?": syncRangeSchema,
  "syncFutureRange?": syncRangeSchema,
  "markEventsAsPrivate?": "boolean",
  "disableEventReminders?": "boolean",
  "+": "reject",
});
type SourcePatchBody = typeof sourcePatchBodySchema.infer;

const icalSettingsPatchBodySchema = type({
  "includeEventName?": "boolean",
  "includeEventDescription?": "boolean",
  "includeEventLocation?": "boolean",
  "excludeAllDayEvents?": "boolean",
  "customEventName?": "string",
  "+": "reject",
});
type IcalSettingsPatchBody = typeof icalSettingsPatchBodySchema.infer;

const icalFeedCreateBodySchema = type({
  name: "string",
  "+": "reject",
});
type IcalFeedCreateBody = typeof icalFeedCreateBodySchema.infer;

const icalFeedPatchBodySchema = type({
  "name?": "string",
  "includeEventName?": "boolean",
  "includeEventDescription?": "boolean",
  "includeEventLocation?": "boolean",
  "excludeAllDayEvents?": "boolean",
  "excludeFocusTime?": "boolean",
  "excludeOutOfOffice?": "boolean",
  "customEventName?": "string",
  "+": "reject",
});
type IcalFeedPatchBody = typeof icalFeedPatchBodySchema.infer;

const eventCreateBodySchema = type({
  calendarId: "string",
  title: "string",
  "description?": "string",
  "location?": "string",
  startTime: "string",
  endTime: "string",
  "isAllDay?": "boolean",
  "availability?": "'busy' | 'free'",
  "timezone?": "string",
  "+": "reject",
});
type EventCreateBody = typeof eventCreateBodySchema.infer;

const eventEditScopeSchema = type("'this' | 'this_and_following' | 'all'");

const eventPatchBodySchema = type({
  "title?": "string",
  "description?": "string",
  "location?": "string",
  "startTime?": "string",
  "endTime?": "string",
  "isAllDay?": "boolean",
  "availability?": "'busy' | 'free'",
  "timezone?": "string",
  "scope?": eventEditScopeSchema,
  "rsvpStatus?": "'accepted' | 'declined' | 'tentative'",
  "+": "reject",
});
type EventPatchBody = typeof eventPatchBodySchema.infer;

const calendarPausePatchBodySchema = type({
  paused: "boolean",
  "+": "reject",
});
type CalendarPausePatchBody = typeof calendarPausePatchBodySchema.infer;

const tokenCreateBodySchema = type({
  name: "string",
  "+": "reject",
});
type TokenCreateBody = typeof tokenCreateBodySchema.infer;

const accountSettingsPatchBodySchema = type({
  agentFeedbackEnabled: "boolean",
  "+": "reject",
});

export {
  accountSettingsPatchBodySchema,
  calendarIdsBodySchema,
  calendarToggleBodySchema,
  calendarPausePatchBodySchema,
  sourcePatchBodySchema,
  icalSettingsPatchBodySchema,
  icalFeedCreateBodySchema,
  icalFeedPatchBodySchema,
  eventCreateBodySchema,
  eventEditScopeSchema,
  eventPatchBodySchema,
  tokenCreateBodySchema,
};
export type {
  CalendarIdsBody,
  CalendarPausePatchBody,
  SourcePatchBody,
  IcalSettingsPatchBody,
  IcalFeedCreateBody,
  IcalFeedPatchBody,
  EventCreateBody,
  EventPatchBody,
  TokenCreateBody,
};
