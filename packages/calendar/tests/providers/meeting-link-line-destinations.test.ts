import { describe, expect, it } from "vitest";
import { formatMeetingLinkLine } from "../../src/core/events/meeting-link";
import type { MaterializedSyncableEvent } from "../../src/core/types";
import { normalizeCalDAVEvent } from "../../src/providers/caldav/destination/normalize-event";
import { eventToICalString, parseICalToRemoteEvent } from "../../src/providers/caldav/shared/ics";
import { normalizeOutlookEvent } from "../../src/providers/outlook/destination/normalize-event";
import { serializeOutlookEvent } from "../../src/providers/outlook/destination/serialize-event";

const MEET_LINK = "https://meet.google.com/abc-defg-hij";
const LINK_LINE = formatMeetingLinkLine(MEET_LINK);

const createEvent = (
  overrides: Partial<MaterializedSyncableEvent> = {},
): MaterializedSyncableEvent => ({
  calendarId: "source-calendar",
  calendarName: "Work",
  calendarUrl: null,
  description: "Agenda",
  endTime: new Date("2026-09-10T11:00:00Z"),
  id: "event-state-id",
  meetingLink: MEET_LINK,
  sourceEventUid: "source-event@google.com",
  startTime: new Date("2026-09-10T10:00:00Z"),
  summary: "Weekly sync",
  ...overrides,
});

describe("a meeting link written to an Outlook destination", () => {
  it("writes the link as the last line of the text body", () => {
    const written = serializeOutlookEvent(normalizeOutlookEvent(createEvent()));

    expect(written.body).toEqual({ content: `Agenda\n\n${LINK_LINE}`, contentType: "text" });
  });

  it("writes only the link line for an event whose description is withheld", () => {
    const written = serializeOutlookEvent(
      normalizeOutlookEvent(createEvent({ description: globalThis.undefined })),
    );

    expect(written.body).toEqual({ content: LINK_LINE, contentType: "text" });
  });

  it("writes no body for an event with neither a description nor a link", () => {
    const written = serializeOutlookEvent(normalizeOutlookEvent(createEvent({
      description: globalThis.undefined,
      meetingLink: globalThis.undefined,
    })));

    expect(written).not.toHaveProperty("body");
  });
});

describe("a meeting link written to a CalDAV destination", () => {
  it("writes the link as the last line of the description and reads it back unchanged", () => {
    const normalized = normalizeCalDAVEvent(createEvent());
    const readBack = parseICalToRemoteEvent(eventToICalString(normalized, "destination-uid"));

    expect(normalized.description).toBe(`Agenda\n\n${LINK_LINE}`);
    expect(readBack?.description).toBe(normalized.description);
  });

  it("adds the line after markup is projected to text, once", () => {
    const normalized = normalizeCalDAVEvent(createEvent({ description: "<p>Agenda</p>" }));

    expect(normalized.description).toBe(`Agenda\n\n${LINK_LINE}`);
    expect(normalizeCalDAVEvent(normalized).description).toBe(normalized.description);
  });
});
