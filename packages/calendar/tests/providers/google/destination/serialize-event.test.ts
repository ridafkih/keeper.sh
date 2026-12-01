import { describe, expect, it } from "vitest";
import { serializeGoogleEvent } from "../../../../src/providers/google/destination/serialize-event";

describe("serializeGoogleEvent", () => {
  it("returns null for working-elsewhere events", () => {
    const event = serializeGoogleEvent(
      {
        availability: "workingElsewhere",
        calendarId: "calendar-id",
        calendarName: "Calendar",
        calendarUrl: null,
        endTime: new Date("2026-03-09T00:00:00.000Z"),
        id: "event-id",
        location: "Home",
        sourceEventUid: "source-uid",
        startTime: new Date("2026-03-08T00:00:00.000Z"),
        summary: "Working elsewhere",
      },
      "destination-uid",
    );

    expect(event).toBeNull();
  });

  it("sets visibility to private when isPrivate is true", () => {
    const event = serializeGoogleEvent(
      {
        calendarId: "calendar-id",
        calendarName: "Calendar",
        calendarUrl: null,
        endTime: new Date("2026-03-09T00:00:00.000Z"),
        id: "event-id",
        isPrivate: true,
        sourceEventUid: "source-uid",
        startTime: new Date("2026-03-08T00:00:00.000Z"),
        summary: "Team lunch",
      },
      "destination-uid",
    );

    expect(event?.visibility).toBe("private");
  });

  it("omits visibility when isPrivate is not set", () => {
    const event = serializeGoogleEvent(
      {
        calendarId: "calendar-id",
        calendarName: "Calendar",
        calendarUrl: null,
        endTime: new Date("2026-03-09T00:00:00.000Z"),
        id: "event-id",
        sourceEventUid: "source-uid",
        startTime: new Date("2026-03-08T00:00:00.000Z"),
        summary: "Team lunch",
      },
      "destination-uid",
    );

    expect(event?.visibility).toBeUndefined();
  });

  it("writes a zoned timed event as UTC instants with no time zone label or recurrence", () => {
    const event = serializeGoogleEvent(
      {
        calendarId: "calendar-id",
        calendarName: "Calendar",
        calendarUrl: null,
        endTime: new Date("2026-11-03T16:00:00.000Z"),
        id: "event-id",
        sourceEventUid: "source-uid",
        startTime: new Date("2026-11-03T15:00:00.000Z"),
        startTimeZone: "America/Edmonton",
        summary: "Standup",
      },
      "destination-uid",
    );

    expect(event?.start).toStrictEqual({ dateTime: "2026-11-03T15:00:00.000Z" });
    expect(event?.end).toStrictEqual({ dateTime: "2026-11-03T16:00:00.000Z" });
    expect(event).not.toHaveProperty("recurrence");
  });

  it("writes an all-day event as dates", () => {
    const event = serializeGoogleEvent(
      {
        calendarId: "calendar-id",
        calendarName: "Calendar",
        calendarUrl: null,
        endTime: new Date("2026-11-04T00:00:00.000Z"),
        id: "event-id",
        isAllDay: true,
        sourceEventUid: "source-uid",
        startTime: new Date("2026-11-03T00:00:00.000Z"),
        summary: "Holiday",
      },
      "destination-uid",
    );

    expect(event?.start).toStrictEqual({ date: "2026-11-03" });
    expect(event?.end).toStrictEqual({ date: "2026-11-04" });
  });

  it("writes out of office as a timed Google event with a deterministic id", () => {
    const event = serializeGoogleEvent(
      {
        availability: "oof",
        calendarId: "calendar-id",
        calendarName: "Calendar",
        calendarUrl: null,
        endTime: new Date("2026-03-15T10:00:00.000Z"),
        id: "event-id",
        sourceEventUid: "source-uid",
        startTime: new Date("2026-03-15T09:00:00.000Z"),
        summary: "Away",
      },
      "destination-uid@keeper.sh",
    );

    expect(event?.eventType).toBe("outOfOffice");
    expect(event?.iCalUID).toBeUndefined();
    expect(event?.id).toMatch(/^[0-9a-f]{64}$/);
    expect(event?.extendedProperties?.private?.keeperEventUid).toBe("destination-uid@keeper.sh");
    expect(event?.outOfOfficeProperties).toEqual({
      autoDeclineMode: "declineAllConflictingInvitations",
    });
    expect(event?.transparency).toBe("opaque");
    expect(event?.start).toStrictEqual({ dateTime: "2026-03-15T09:00:00.000Z" });
  });

  it("writes all-day out of office as destination-local offsets", () => {
    const event = serializeGoogleEvent(
      {
        availability: "oof",
        calendarId: "calendar-id",
        calendarName: "Calendar",
        calendarUrl: null,
        endTime: new Date("2026-09-01T00:00:00.000Z"),
        id: "event-id",
        isAllDay: true,
        sourceEventUid: "source-uid",
        startTime: new Date("2026-08-22T00:00:00.000Z"),
        summary: "Gamescom",
      },
      "destination-uid@keeper.sh",
      { destinationTimeZone: "Europe/Berlin" },
    );

    expect(event?.start).toStrictEqual({ dateTime: "2026-08-22T00:00:00+02:00" });
    expect(event?.end).toStrictEqual({ dateTime: "2026-08-31T23:59:59+02:00" });
  });

  it("takes only the event and its uid", () => {
    expect(serializeGoogleEvent).toHaveLength(2);
  });
});
