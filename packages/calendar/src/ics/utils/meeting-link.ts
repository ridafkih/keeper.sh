import type { IcsEvent } from "ts-ics";
import { isMeetingLink } from "../../core/events/meeting-link-detection";
import { resolveMeetingLink } from "../../core/events/meeting-link";

const readText = (value: unknown): string | undefined => {
  if (typeof value !== "string") {
    return;
  }
  return value;
};

/** RFC 5545 URL names a page about the event, so it counts only when it leads to a meeting. */
const readMeetingUrl = (url: string | undefined): string | undefined => {
  if (!url || !isMeetingLink(url)) {
    return;
  }
  return url;
};

const resolveIcsMeetingLink = (event: IcsEvent): string | undefined =>
  resolveMeetingLink({
    structured: [
      readText(event.nonStandard?.["conference"]),
      readText(event.nonStandard?.["googleConference"]),
      readText(event.nonStandard?.["teamsMeetingUrl"]),
      readText(event.nonStandard?.["onlineMeetingExternalLink"]),
      readMeetingUrl(event.url),
    ],
    written: [event.location, event.description],
  });

export { resolveIcsMeetingLink };
