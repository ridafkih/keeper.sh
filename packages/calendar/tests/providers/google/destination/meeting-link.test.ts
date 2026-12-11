import { describe, expect, it } from "vitest";
import type { EventConference } from "../../../../src/core/events/conference";
import { createSyncEventContentHash } from "../../../../src/core/events/content-hash";
import { formatMeetingLinkLine } from "../../../../src/core/events/meeting-link";
import type { MaterializedSyncableEvent } from "../../../../src/core/types";
import { withoutConferenceData } from "../../../../src/providers/google/destination/conference-data";
import { normalizeGoogleEvent } from "../../../../src/providers/google/destination/normalize-event";
import { serializeGoogleEvent } from "../../../../src/providers/google/destination/serialize-event";

const MEET_LINK = "https://meet.google.com/abc-defg-hij";
const ZOOM_LINK = "https://example.zoom.us/j/123456789?pwd=abc";

const conference: EventConference = {
  conferenceId: "abc-defg-hij",
  entryPoints: [{ type: "video", uri: MEET_LINK }],
  solution: "hangoutsMeet",
};

const createEvent = (
  overrides: Partial<MaterializedSyncableEvent> = {},
): MaterializedSyncableEvent => ({
  calendarId: "source-calendar",
  calendarName: "Work",
  calendarUrl: null,
  description: "Agenda",
  endTime: new Date("2026-09-10T11:00:00Z"),
  id: "event-state-id",
  sourceEventUid: "source-event@google.com",
  startTime: new Date("2026-09-10T10:00:00Z"),
  summary: "Weekly sync",
  ...overrides,
});

const serialize = (event: MaterializedSyncableEvent) => {
  const resource = serializeGoogleEvent(event, "destination-uid");
  if (!resource) {
    throw new Error("The event was not serialized");
  }
  return resource;
};

describe("a meeting link written to a Google destination", () => {
  it("writes a native Meet as the conference alone, with no link line beside it", () => {
    const resource = serialize(createEvent({ conference, meetingLink: MEET_LINK }));

    expect(resource.conferenceData?.entryPoints?.[0]?.uri).toBe(MEET_LINK);
    expect(resource.description).toBe("Agenda");
    expect(resource.description).not.toContain(MEET_LINK);
  });

  it("writes a link Google holds no conference for as one line of the description", () => {
    const resource = serialize(createEvent({ meetingLink: ZOOM_LINK }));

    expect(resource).not.toHaveProperty("conferenceData");
    expect(resource.description).toBe(`Agenda\n\n${formatMeetingLinkLine(ZOOM_LINK)}`);
  });

  it("writes only the link line for an event whose description is withheld", () => {
    const resource = serialize(createEvent({ description: globalThis.undefined, meetingLink: ZOOM_LINK }));

    expect(resource.description).toBe(formatMeetingLinkLine(ZOOM_LINK));
  });

  it.each([
    { description: `Join here: ${ZOOM_LINK}` },
    { location: ZOOM_LINK },
  ])("does not repeat a link the copy already shows: %o", (shown) => {
    const event = createEvent({ ...shown, meetingLink: ZOOM_LINK });

    expect(normalizeGoogleEvent(event).description).toBe(event.description);
  });

  it("settles on one link line however many times the copy is projected", () => {
    const once = normalizeGoogleEvent(createEvent({ meetingLink: ZOOM_LINK }));
    const twice = normalizeGoogleEvent(once);

    expect(twice.description).toBe(once.description);
    expect(createSyncEventContentHash(twice)).toBe(createSyncEventContentHash(once));
  });

  it("carries the link as a line once Google has refused the conference", () => {
    const fallback = withoutConferenceData(
      serialize(createEvent({ conference, meetingLink: MEET_LINK })),
    );

    expect(fallback).not.toHaveProperty("conferenceData");
    expect(fallback.description).toBe(`Agenda\n\n${formatMeetingLinkLine(MEET_LINK)}`);
  });
});
