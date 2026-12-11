import { resolveMeetingLink } from "../../../../core/events/meeting-link";
import type { OutlookCalendarEvent } from "../types";

/*
 * Graph sets `onlineMeeting` only for the providers it hosts. A Zoom or Webex
 * meeting, or a Teams link pasted by hand, exists only in the location or body.
 */
const resolveOutlookMeetingLink = (event: OutlookCalendarEvent): string | undefined =>
  resolveMeetingLink({
    structured: [event.onlineMeeting?.joinUrl, event.onlineMeetingUrl],
    written: [event.location?.displayName, event.body?.content],
  });

export { resolveOutlookMeetingLink };
