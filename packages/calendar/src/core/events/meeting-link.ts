import type { MaterializedSyncableEvent } from "../types";
import { MEETING_LINK_LABELS } from "./meeting-link-labels";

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

const resolveMeetingLinkLabel = (link: string): string =>
  MEETING_LINK_LABELS.byHost[new URL(link).hostname] ?? MEETING_LINK_LABELS.unknownHost;

const formatMeetingLinkLine = (link: string): string =>
  `${resolveMeetingLinkLabel(link)}: ${link}`;

const appendMeetingLink = (description: string | undefined, link: string): string => {
  if (!description) {
    return formatMeetingLinkLine(link);
  }
  if (description.includes(link)) {
    return description;
  }
  return `${description}${MEETING_LINK_SEPARATOR}${formatMeetingLinkLine(link)}`;
};

const hasWrittenLink = (value: string | undefined, link: string): boolean =>
  value?.includes(link) ?? false;

/*
 * A destination with no structured field for a join link carries it as a line
 * of the description. A link the location already shows is not repeated.
 */
const withMeetingLinkLine = (event: MaterializedSyncableEvent): MaterializedSyncableEvent => {
  if (!event.meetingLink || hasWrittenLink(event.location, event.meetingLink)) {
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
  toMeetingLink,
  withMeetingLinkLine,
};
