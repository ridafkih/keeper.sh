import type { MaterializedSyncableEvent } from "../types";
import { detectMeetingLink, mentionsLink } from "./meeting-link-detection";
import { resolveMeetingLinkLabel } from "./meeting-link-labels";

const MEETING_LINK_SEPARATOR = "\n\n";
const WEB_PROTOCOLS = new Set(["https:", "http:"]);

const parseUrl = (value: string): URL | null => {
  try {
    return new URL(value);
  } catch {
    return null;
  }
};

const toMeetingLink = (value: string | null | undefined): string | undefined => {
  const trimmed = value?.trim();
  if (!trimmed) {
    return;
  }
  const url = parseUrl(trimmed);
  if (!url || !WEB_PROTOCOLS.has(url.protocol)) {
    return;
  }
  return trimmed;
};

interface MeetingLinkSources {
  /** Fields a provider sets aside for the join link, most trusted first. */
  structured: (string | null | undefined)[];
  /** Free text a link may have been written into, searched only for known providers. */
  written: (string | null | undefined)[];
}

const resolveMeetingLink = (sources: MeetingLinkSources): string | undefined => {
  for (const candidate of sources.structured) {
    const link = toMeetingLink(candidate);
    if (link) {
      return link;
    }
  }
  return detectMeetingLink(...sources.written);
};

const formatMeetingLinkLine = (link: string): string =>
  `${resolveMeetingLinkLabel(link)}: ${link}`;

const appendMeetingLink = (description: string | undefined, link: string): string => {
  if (!description) {
    return formatMeetingLinkLine(link);
  }
  if (mentionsLink(description, link)) {
    return description;
  }
  return `${description}${MEETING_LINK_SEPARATOR}${formatMeetingLinkLine(link)}`;
};

/*
 * A destination with no structured field for a join link carries it as a line
 * of the description. A link the location already shows is not repeated.
 */
const withMeetingLinkLine = (event: MaterializedSyncableEvent): MaterializedSyncableEvent => {
  if (!event.meetingLink || mentionsLink(event.location, event.meetingLink)) {
    return event;
  }
  return { ...event, description: appendMeetingLink(event.description, event.meetingLink) };
};

/** Empty when absent so an event with no link keeps the hash it already had. */
const meetingLinkIdentityValues = (meetingLink: string | undefined): string[] => {
  if (!meetingLink) {
    return [];
  }
  return [`meeting-link:${meetingLink}`];
};

export {
  appendMeetingLink,
  formatMeetingLinkLine,
  meetingLinkIdentityValues,
  resolveMeetingLink,
  toMeetingLink,
  withMeetingLinkLine,
};
