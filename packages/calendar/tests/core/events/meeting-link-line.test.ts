import { describe, expect, it } from "vitest";
import { createSyncEventContentHash } from "../../../src/core/events/content-hash";
import {
  formatMeetingLinkLine,
  toMeetingLink,
  withMeetingLinkLine,
} from "../../../src/core/events/meeting-link";
import type { MaterializedSyncableEvent } from "../../../src/core/types";

const TEAMS_LINK = "https://teams.microsoft.com/l/meetup-join/19%3ameeting_abc%40thread.v2/0?context=%7b%7d";

const createEvent = (
  overrides: Partial<MaterializedSyncableEvent> = {},
): MaterializedSyncableEvent => ({
  calendarId: "source-calendar",
  calendarName: "Work",
  calendarUrl: null,
  endTime: new Date("2026-09-10T11:00:00Z"),
  id: "event-state-id",
  sourceEventUid: "source-event",
  startTime: new Date("2026-09-10T10:00:00Z"),
  summary: "Weekly sync",
  ...overrides,
});

describe("toMeetingLink", () => {
  it("keeps a web link as it was given", () => {
    expect(toMeetingLink(` ${TEAMS_LINK} `)).toBe(TEAMS_LINK);
  });

  it.each([globalThis.undefined, null, "", "not a url", "tel:+15550100", "sip:room@example.com"])(
    "has no link for %s",
    (value) => {
      expect(toMeetingLink(value)).toBeUndefined();
    },
  );
});

describe("withMeetingLinkLine", () => {
  it("leaves an event with no meeting link untouched", () => {
    const event = createEvent({ description: "Agenda" });

    expect(withMeetingLinkLine(event)).toBe(event);
  });

  it("adds the link as the last line of the description", () => {
    expect(withMeetingLinkLine(createEvent({ description: "Agenda", meetingLink: TEAMS_LINK })).description)
      .toBe(`Agenda\n\n${formatMeetingLinkLine(TEAMS_LINK)}`);
  });

  it("adds nothing when the location already is the link", () => {
    const event = createEvent({ location: TEAMS_LINK, meetingLink: TEAMS_LINK });

    expect(withMeetingLinkLine(event).description).toBeUndefined();
  });

  it("adds the line once however often it is applied", () => {
    const once = withMeetingLinkLine(createEvent({ meetingLink: TEAMS_LINK }));

    expect(withMeetingLinkLine(once).description).toBe(once.description);
  });
});

describe("a meeting link in the content hash", () => {
  it("leaves the hash of an event with no link as it was", () => {
    expect(createSyncEventContentHash(createEvent({ meetingLink: globalThis.undefined })))
      .toBe(createSyncEventContentHash(createEvent()));
  });

  it("changes the hash when an event gains a link", () => {
    expect(createSyncEventContentHash(createEvent({ meetingLink: TEAMS_LINK })))
      .not.toBe(createSyncEventContentHash(createEvent()));
  });
});
