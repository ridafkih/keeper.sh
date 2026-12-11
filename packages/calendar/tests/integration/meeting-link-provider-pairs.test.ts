import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { EventConference } from "../../src/core/events/conference";
import { formatMeetingLinkLine } from "../../src/core/events/meeting-link";
import type { MaterializedSyncableEvent } from "../../src/core/types";
import { parseIcsCalendar } from "../../src/ics/utils/parse-ics-calendar";
import { parseIcsEvents } from "../../src/ics/utils/parse-ics-events";
import { normalizeCalDAVEvent } from "../../src/providers/caldav/destination/normalize-event";
import { eventToICalString, parseICalToRemoteEvent } from "../../src/providers/caldav/shared/ics";
import { normalizeGoogleEvent } from "../../src/providers/google/destination/normalize-event";
import { serializeGoogleEvent } from "../../src/providers/google/destination/serialize-event";
import type { GoogleCalendarEvent } from "../../src/providers/google/source/types";
import { parseGoogleEvents } from "../../src/providers/google/source/utils/fetch-events";
import { normalizeOutlookEvent } from "../../src/providers/outlook/destination/normalize-event";
import { serializeOutlookEvent } from "../../src/providers/outlook/destination/serialize-event";
import type { OutlookCalendarEvent } from "../../src/providers/outlook/source/types";
import { parseOutlookEvents } from "../../src/providers/outlook/source/utils/fetch-events";

const FIXTURES = `${import.meta.dirname}/../fixtures/meeting-links`;

const readFixture = (name: string): string => readFileSync(`${FIXTURES}/${name}`, "utf8");
const readJsonFixture = <Payload>(name: string): Payload => JSON.parse(readFixture(name)) as Payload;

const MEET_LINK = "https://meet.google.com/abc-defg-hij";
const ZOOM_LINK = "https://acme.zoom.us/j/98765432100?pwd=QWxhZGRpbjpvcGVu";
const TEAMS_LINK = "https://teams.microsoft.com/l/meetup-join/19%3ameeting_NTg0NmQ3NTctZDVkZC00YzRhLThmNmEtOGQxMTQ4NGQ3ZGUz%40thread.v2/0?context=%7b%22Tid%22%3a%2272f988bf-86f1-41af-91ab-2d7cd011db47%22%2c%22Oid%22%3a%2290dea1a0-bcd5-40f2-b9e7-4b2b9a9d3a0f%22%7d";
const WEBEX_LINK = "https://acme.webex.com/meet/design.critique";

interface ReadEvent {
  conference?: EventConference;
  description?: string;
  location?: string;
  meetingLink?: string;
}

const first = <Event>(events: Event[]): Event => {
  const [event] = events;
  if (!event) {
    throw new Error("The fixture held no readable event");
  }
  return event;
};

const readGoogle = (fixture: string): ReadEvent =>
  first(parseGoogleEvents([readJsonFixture<GoogleCalendarEvent>(fixture)]));

const readOutlook = (fixture: string): ReadEvent =>
  first(parseOutlookEvents([readJsonFixture<OutlookCalendarEvent>(fixture)]));

const readCalDAV = (fixture: string): ReadEvent => {
  const event = parseICalToRemoteEvent(readFixture(fixture));
  if (!event) {
    throw new Error("The fixture held no readable event");
  }
  return event;
};

const readIcsFeed = (fixture: string): ReadEvent =>
  first(parseIcsEvents(parseIcsCalendar({ icsString: readFixture(fixture) })));

interface SourceCase {
  link: string;
  name: string;
  read: () => ReadEvent;
}

const SOURCES: SourceCase[] = [
  { link: MEET_LINK, name: "Google, a native Meet", read: () => readGoogle("google-meet.json") },
  { link: ZOOM_LINK, name: "Google, a Zoom add-on conference", read: () => readGoogle("google-zoom-add-on.json") },
  {
    link: "https://teams.microsoft.com/l/meetup-join/19%3ameeting_NjA5ZTk3YzktYzQ4Ni00NDU5%40thread.v2/0?context=%7b%22Tid%22%3a%2272f988bf%22%2c%22Oid%22%3a%224b444206%22%7d&lang=en",
    name: "Google, a Teams invitation with the link in its description",
    read: () => readGoogle("google-teams-in-description.json"),
  },
  { link: TEAMS_LINK, name: "Outlook, a Teams meeting", read: () => readOutlook("graph-teams.json") },
  { link: ZOOM_LINK, name: "Outlook, a Zoom link in the location and body", read: () => readOutlook("graph-zoom-in-body.json") },
  { link: TEAMS_LINK, name: "CalDAV, an Exchange Teams invitation", read: () => readCalDAV("exchange-teams.ics") },
  { link: WEBEX_LINK, name: "CalDAV, an RFC 7986 conference", read: () => readCalDAV("rfc7986-conference.ics") },
  { link: ZOOM_LINK, name: "CalDAV, a Zoom link as the location", read: () => readCalDAV("zoom-in-location.ics") },
  { link: MEET_LINK, name: "ICS feed, a Google export", read: () => readIcsFeed("google-export-meet.ics") },
  { link: TEAMS_LINK, name: "ICS feed, an Exchange Teams invitation", read: () => readIcsFeed("exchange-teams.ics") },
  { link: WEBEX_LINK, name: "ICS feed, an RFC 7986 conference", read: () => readIcsFeed("rfc7986-conference.ics") },
];

interface Shared {
  description: boolean;
  location: boolean;
  meetingLink: boolean;
}

const shareIf = <Value>(shared: boolean, value: Value | undefined): Value | undefined => {
  if (!shared) {
    return;
  }
  return value;
};

const toCopy = (read: ReadEvent, shared: Shared): MaterializedSyncableEvent => ({
  calendarId: "source-calendar",
  calendarName: "Work",
  calendarUrl: null,
  conference: shareIf(shared.meetingLink, read.conference),
  description: shareIf(shared.description, read.description),
  endTime: new Date("2026-09-10T11:00:00Z"),
  id: "event-state-id",
  location: shareIf(shared.location, read.location),
  meetingLink: shareIf(shared.meetingLink, read.meetingLink),
  sourceEventUid: "source-event",
  startTime: new Date("2026-09-10T10:00:00Z"),
  summary: "Busy",
});

const LINK_ONLY: Shared = { description: false, location: false, meetingLink: true };
const EVERYTHING: Shared = { description: true, location: true, meetingLink: true };
const DETAILS_WITHOUT_LINK: Shared = { description: false, location: false, meetingLink: false };

interface Written {
  description: string | undefined;
  payload: string;
  structuredLink: string | undefined;
}

const FOLDED_LINE = /\r\n[ \t]/g;

const writeGoogle = (copy: MaterializedSyncableEvent): Written => {
  const resource = serializeGoogleEvent(copy, "destination-uid");
  if (!resource) {
    throw new Error("The copy was not serialized");
  }
  return {
    description: resource.description,
    payload: JSON.stringify(resource),
    structuredLink: resource.conferenceData?.entryPoints
      ?.find((entryPoint) => entryPoint.entryPointType === "video")
      ?.uri,
  };
};

const writeOutlook = (copy: MaterializedSyncableEvent): Written => {
  const resource = serializeOutlookEvent(normalizeOutlookEvent(copy));
  return {
    description: resource.body?.content,
    payload: JSON.stringify(resource),
    structuredLink: globalThis.undefined,
  };
};

const writeCalDAV = (copy: MaterializedSyncableEvent): Written => {
  const normalized = normalizeCalDAVEvent(copy);
  const ics = eventToICalString(normalized, "destination-uid");
  return {
    description: normalized.description,
    payload: ics.replaceAll(FOLDED_LINE, ""),
    structuredLink: parseICalToRemoteEvent(ics)?.meetingLink,
  };
};

const DESTINATIONS = [
  { name: "Google", normalize: normalizeGoogleEvent, write: writeGoogle },
  { name: "Outlook", normalize: normalizeOutlookEvent, write: writeOutlook },
  { name: "CalDAV", normalize: normalizeCalDAVEvent, write: writeCalDAV },
] as const;

const countOccurrences = (text: string | undefined, part: string): number =>
  (text ?? "").split(part).length - 1;

describe.each(SOURCES)("a meeting link read from $name", ({ link, read }) => {
  it("is read as the join link", () => {
    expect(read().meetingLink).toBe(link);
  });

  describe.each(DESTINATIONS)("written to $name", ({ normalize, write }) => {
    it("reaches a copy that shares nothing but the meeting link", () => {
      const written = write(toCopy(read(), LINK_ONLY));

      expect(written.payload).toContain(link);
      expect([formatMeetingLinkLine(link), globalThis.undefined]).toContain(written.description);
    });

    it("is written once in the description however often the copy is synced", () => {
      const once = normalize(toCopy(read(), EVERYTHING));
      const twice = normalize(once);

      expect(twice.description).toBe(once.description);
      expect(countOccurrences(twice.description, formatMeetingLinkLine(link))).toBeLessThanOrEqual(1);
    });

    it("never reaches a copy whose meeting link is withheld", () => {
      expect(write(toCopy(read(), DETAILS_WITHOUT_LINK)).payload).not.toContain(link);
    });
  });
});

describe("a native Google Meet written to Google", () => {
  it("is the conference and not also a line of the description", () => {
    const written = writeGoogle(toCopy(readGoogle("google-meet.json"), EVERYTHING));

    expect(written.structuredLink).toBe(MEET_LINK);
    expect(written.description).toBe("Agenda in the doc.");
  });
});

describe("a third-party meeting written to Google", () => {
  it("is one line of the description, with no conference Google would refuse", () => {
    const written = writeGoogle(toCopy(readGoogle("google-zoom-add-on.json"), LINK_ONLY));

    expect(written.structuredLink).toBeUndefined();
    expect(written.description).toBe(formatMeetingLinkLine(ZOOM_LINK));
  });
});

describe("a meeting written to CalDAV", () => {
  it("carries the link as an RFC 7986 conference beside the description line", () => {
    const written = writeCalDAV(toCopy(readOutlook("graph-teams.json"), LINK_ONLY));

    expect(written.payload).toContain(`CONFERENCE;FEATURE=VIDEO;VALUE=URI:${TEAMS_LINK}`);
    expect(written.description).toBe(formatMeetingLinkLine(TEAMS_LINK));
  });
});

describe("an event with no meeting", () => {
  it.each([
    ["CalDAV", () => readCalDAV("no-meeting.ics")],
    ["an ICS feed", () => readIcsFeed("no-meeting.ics")],
  ])("has no meeting link when read from %s", (_name, read) => {
    expect(read().meetingLink).toBeUndefined();
  });

  it.each(DESTINATIONS)("is written to $name with no link line", ({ write }) => {
    const written = write(toCopy(readCalDAV("no-meeting.ics"), EVERYTHING));

    expect(written.description).toBe("Forms: https://example.com/forms/new-patient.");
    expect(written.payload).not.toContain("CONFERENCE");
    expect(written.structuredLink).toBeUndefined();
  });
});
