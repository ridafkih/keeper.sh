import { resolveMeetingLink } from "../../../../core/events/meeting-link";
import type { GoogleCalendarEvent } from "../types";

const VIDEO_ENTRY_POINT_TYPE = "video";

const readVideoEntryPointUri = (event: GoogleCalendarEvent): string | undefined =>
  event.conferenceData?.entryPoints
    ?.find((entryPoint) => entryPoint.entryPointType === VIDEO_ENTRY_POINT_TYPE)
    ?.uri;

const resolveGoogleMeetingLink = (event: GoogleCalendarEvent): string | undefined =>
  resolveMeetingLink({
    structured: [readVideoEntryPointUri(event), event.hangoutLink],
    written: [event.location, event.description],
  });

export { resolveGoogleMeetingLink };
