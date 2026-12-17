import { describe, it, expect, vi, beforeEach } from "vitest";
import { createCalDAVEvent, updateCalDAVEvent, deleteCalDAVEvent, rsvpCalDAVEvent, getPendingCalDAVInvites } from "../../../src/mutations/providers/caldav";
import { completeUpdateRange } from "../../../src/mutations";

const {
  calendarMultiGetMock,
  calendarQueryMock,
  createCalendarObjectMock,
  fetchCalendarObjectsMock,
  updateCalendarObjectMock,
  deleteCalendarObjectMock,
} = vi.hoisted(() => ({
  calendarMultiGetMock: vi.fn(),
  calendarQueryMock: vi.fn(),
  createCalendarObjectMock: vi.fn(),
  fetchCalendarObjectsMock: vi.fn(),
  updateCalendarObjectMock: vi.fn(),
  deleteCalendarObjectMock: vi.fn(),
}));

vi.mock("../../../src/env", () => ({
  default: {
    ENCRYPTION_KEY: "test-key",
  },
}));

vi.mock("tsdav", async (importOriginal) => ({
  ...await importOriginal<object>(),
  createDAVClient: vi.fn(() => ({
    calendarMultiGet: calendarMultiGetMock,
    calendarQuery: calendarQueryMock,
    createCalendarObject: createCalendarObjectMock,
    fetchCalendarObjects: fetchCalendarObjectsMock,
    updateCalendarObject: updateCalendarObjectMock,
    deleteCalendarObject: deleteCalendarObjectMock,
  })),
}));

vi.mock("@keeper.sh/database", () => ({
  decryptPassword: vi.fn(() => "decrypted"),
}));

vi.mock("@keeper.sh/calendar/safe-fetch", () => ({
  createSafeFetch: vi.fn(() => vi.fn()),
}));

vi.mock("@keeper.sh/calendar/digest-fetch", () => ({
  createDigestAwareFetch: vi.fn(() => ({ fetch: vi.fn() })),
  resolveAuthMethod: vi.fn(),
}));

const SIMPLE_EVENT = "BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:uid\nEND:VEVENT\nEND:VCALENDAR";

const davRows = (objects: { href: string; data: string; etag?: string }[]) =>
  objects.map(({ href, data, etag }) => ({
    href,
    ok: true,
    props: { calendarData: data, ...(etag && { getetag: etag }) },
    status: 200,
  }));

describe("caldav provider mutations", () => {
  const mockCredentials = {
    serverUrl: "https://dav.com",
    calendarUrl: "https://dav.com/cal",
    username: "user",
    encryptedPassword: "enc",
    encryptionKey: "key",
    authMethod: "basic",
  };

  beforeEach(() => {
    vi.clearAllMocks();
    createCalendarObjectMock.mockResolvedValue(new Response(null, { status: 201 }));
    calendarMultiGetMock.mockResolvedValue(davRows([{ href: "/cal/uid.ics", data: SIMPLE_EVENT, etag: '"etag-1"' }]));
    calendarQueryMock.mockResolvedValue([]);
    fetchCalendarObjectsMock.mockResolvedValue([{ url: "url", data: SIMPLE_EVENT }]);
    updateCalendarObjectMock.mockResolvedValue(new Response(null, { status: 204 }));
    deleteCalendarObjectMock.mockResolvedValue(new Response(null, { status: 204 }));
  });

  describe("createCalDAVEvent", () => {
    it("calls tsdav createCalendarObject and returns UID", async () => {
      const result = await createCalDAVEvent(mockCredentials, {
        title: "Test",
        startTime: "2026-01-01T10:00:00Z",
        endTime: "2026-01-01T11:00:00Z",
        calendarId: "cal-1",
      });

      expect(result.success).toBe(true);
      expect(result.sourceEventUid).toBeDefined();
    });

    it("emits a TZID-qualified DTSTART when startTimeZone is provided", async () => {
      const result = await createCalDAVEvent(mockCredentials, {
        title: "Appointment",
        startTime: "2026-06-17T10:45:00Z",
        endTime: "2026-06-17T11:45:00Z",
        calendarId: "cal-1",
        startTimeZone: "America/Montevideo",
      });

      expect(result.success).toBe(true);
      const icsString = createCalendarObjectMock.mock.calls[0]?.[0]?.iCalString as string;
      expect(icsString).toContain("DTSTART;TZID=America/Montevideo:20260617T074500");
      expect(icsString).not.toContain("DTSTART:20260617T104500Z");
    });

    it("emits a bare UTC DTSTART when no timezone is provided", async () => {
      await createCalDAVEvent(mockCredentials, {
        title: "Appointment",
        startTime: "2026-06-17T10:45:00Z",
        endTime: "2026-06-17T11:45:00Z",
        calendarId: "cal-1",
      });

      const icsString = createCalendarObjectMock.mock.calls[0]?.[0]?.iCalString as string;
      expect(icsString).toContain("DTSTART:20260617T104500Z");
      expect(icsString).not.toContain("TZID=");
    });

    it("keeps all-day events timezone-less even with a timezone", async () => {
      await createCalDAVEvent(mockCredentials, {
        title: "Holiday",
        startTime: "2026-03-08T00:00:00Z",
        endTime: "2026-03-09T00:00:00Z",
        calendarId: "cal-1",
        isAllDay: true,
        startTimeZone: "America/Montevideo",
      });

      const icsString = createCalendarObjectMock.mock.calls[0]?.[0]?.iCalString as string;
      expect(icsString).toContain("DTSTART;VALUE=DATE:20260308");
      expect(icsString).not.toContain("TZID=");
    });
  });

  describe("updateCalDAVEvent", () => {
    it("finds event and updates it", async () => {
      const result = await updateCalDAVEvent(mockCredentials, "uid", { title: "New" });
      expect(result.success).toBe(true);
    });

    it("looks the event up by UID when it is not at the Keeper.sh object URL", async () => {
      calendarMultiGetMock.mockRejectedValueOnce(new Error("404"));
      calendarQueryMock.mockResolvedValueOnce(davRows([{ href: "/cal/server-assigned.ics", data: SIMPLE_EVENT }]));

      const result = await updateCalDAVEvent(mockCredentials, "uid", { title: "New" });

      expect(result.success).toBe(true);
      expect(calendarQueryMock.mock.calls[0]?.[0]?.filters).toBeDefined();
      expect(updateCalendarObjectMock.mock.calls[0]?.[0]?.calendarObject?.url).toBe(
        "https://dav.com/cal/server-assigned.ics",
      );
    });

    it("emits a TZID-qualified DTSTART when the update carries a timezone", async () => {
      const result = await updateCalDAVEvent(mockCredentials, "uid", {
        startTime: "2026-06-17T10:45:00Z",
        endTime: "2026-06-17T11:45:00Z",
        startTimeZone: "America/Montevideo",
      });

      expect(result.success).toBe(true);
      const icsString = updateCalendarObjectMock.mock.calls[0]?.[0]?.calendarObject?.data as string;
      expect(icsString).toContain("DTSTART;TZID=America/Montevideo:20260617T074500");
    });

    it("preserves the event's existing timezone when the update omits one", async () => {
      calendarMultiGetMock.mockResolvedValueOnce(davRows([
        {
          href: "/cal/uid.ics",
          data: [
            "BEGIN:VCALENDAR",
            "VERSION:2.0",
            "PRODID:-//Test//Test//EN",
            "BEGIN:VEVENT",
            "UID:uid",
            "SUMMARY:Existing",
            "DTSTART;TZID=America/Montevideo:20260617T074500",
            "DTEND;TZID=America/Montevideo:20260617T084500",
            "END:VEVENT",
            "END:VCALENDAR",
          ].join("\r\n"),
        },
      ]));

      const result = await updateCalDAVEvent(mockCredentials, "uid", {
        startTime: "2026-06-18T10:45:00Z",
        endTime: "2026-06-18T11:45:00Z",
      });

      expect(result.success).toBe(true);
      const icsString = updateCalendarObjectMock.mock.calls[0]?.[0]?.calendarObject?.data as string;
      expect(icsString).toContain("DTSTART;TZID=America/Montevideo:20260618T074500");
    });
  });

  describe("a zone-only update", () => {
    const storedRange = {
      endTime: new Date("2026-11-05T15:00:00.000Z"),
      startTime: new Date("2026-11-05T14:00:00.000Z"),
    };

    const torontoEvent = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//Test//Test//EN",
      "BEGIN:VEVENT",
      "UID:uid",
      "SUMMARY:Existing",
      "DTSTART;TZID=America/Toronto:20261105T090000",
      "DTEND;TZID=America/Toronto:20261105T100000",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");

    it("fills both stored instants when only the timezone changes", () => {
      expect(completeUpdateRange({ startTimeZone: "America/Edmonton" }, storedRange)).toEqual({
        endTime: "2026-11-05T15:00:00.000Z",
        startTime: "2026-11-05T14:00:00.000Z",
        startTimeZone: "America/Edmonton",
      });
    });

    it("leaves an update without time or timezone changes as it is", () => {
      expect(completeUpdateRange({ title: "Renamed" }, storedRange)).toEqual({ title: "Renamed" });
    });

    it("re-expresses the stored instants in the new timezone on the server", async () => {
      calendarMultiGetMock.mockResolvedValueOnce(davRows([{ href: "/cal/uid.ics", data: torontoEvent }]));

      const result = await updateCalDAVEvent(
        mockCredentials,
        "uid",
        completeUpdateRange({ startTimeZone: "America/Edmonton" }, storedRange),
      );
      const icsString = String(updateCalendarObjectMock.mock.calls[0]?.[0]?.calendarObject?.data ?? "");
      const eventBlock = icsString.slice(icsString.indexOf("BEGIN:VEVENT"));

      expect(result.success).toBe(true);
      expect({
        end: /^DTEND[^\r\n]*/m.exec(eventBlock)?.[0],
        start: /^DTSTART[^\r\n]*/m.exec(eventBlock)?.[0],
      }).toEqual({
        end: "DTEND;TZID=America/Edmonton:20261105T090000",
        start: "DTSTART;TZID=America/Edmonton:20261105T080000",
      });
    });
  });

  describe("deleteCalDAVEvent", () => {
    it("deletes event", async () => {
      const result = await deleteCalDAVEvent(mockCredentials, "uid");
      expect(result.success).toBe(true);
      expect(deleteCalendarObjectMock).toHaveBeenCalledWith({
        calendarObject: { url: "https://dav.com/cal/uid.ics", etag: '"etag-1"' },
      });
    });

    it("deletes an event stored at a server-assigned href", async () => {
      calendarMultiGetMock.mockResolvedValueOnce([]);
      calendarQueryMock.mockResolvedValueOnce(davRows([{ href: "/cal/server-assigned.ics", data: SIMPLE_EVENT }]));

      const result = await deleteCalDAVEvent(mockCredentials, "uid");

      expect(result.success).toBe(true);
      expect(deleteCalendarObjectMock.mock.calls[0]?.[0]?.calendarObject?.url).toBe(
        "https://dav.com/cal/server-assigned.ics",
      );
    });

    it("fails when no object on the server has the UID", async () => {
      calendarMultiGetMock.mockResolvedValueOnce([]);

      const result = await deleteCalDAVEvent(mockCredentials, "uid");

      expect(result).toEqual({ success: false, error: "Event not found on CalDAV server." });
      expect(deleteCalendarObjectMock).not.toHaveBeenCalled();
    });
  });

  describe("rsvpCalDAVEvent", () => {
    it("updates the master when no occurrence is requested and preserves calendar data", async () => {
      calendarMultiGetMock.mockResolvedValueOnce(davRows([{
        href: "/cal/uid.ics",
        data: [
          "BEGIN:VCALENDAR",
          "VERSION:2.0",
          "PRODID:-//Test//Test//EN",
          "X-APPLE-CALENDAR-COLOR:#123456",
          "BEGIN:VEVENT",
          "UID:uid",
          "DTSTART:20260302T090000Z",
          "DTEND:20260302T100000Z",
          "RRULE:FREQ=WEEKLY;COUNT=2",
          "ATTENDEE;CN=Test;PARTSTAT=NEEDS-ACTION:mailto:test@",
          " example.com",
          "X-MOZ-GENERATION:7",
          "SUMMARY:Master",
          "END:VEVENT",
          "BEGIN:VEVENT",
          "UID:uid",
          "RECURRENCE-ID:20260309T090000Z",
          "DTSTART:20260309T110000Z",
          "DTEND:20260309T120000Z",
          "ATTENDEE;PARTSTAT=DECLINED:mailto:test@example.com",
          "X-KEEPER-UNKNOWN:sibling-data",
          "SUMMARY:Detached override",
          "END:VEVENT",
          "END:VCALENDAR",
        ].join("\r\n"),
      }]));

      const result = await rsvpCalDAVEvent(mockCredentials, "uid", null, "accepted", "test@example.com");

      expect(result.success).toBe(true);
      const data = updateCalendarObjectMock.mock.calls[0]?.[0]?.calendarObject?.data;
      if (typeof data !== "string") {
        throw new TypeError("Expected updated CalDAV payload");
      }
      expect(data).toContain("X-APPLE-CALENDAR-COLOR:#123456");
      expect(data).toContain("X-MOZ-GENERATION:7");
      expect(data).toContain("X-KEEPER-UNKNOWN:sibling-data");
      const master = data.split("BEGIN:VEVENT").find((segment) => segment.includes("SUMMARY:Master"));
      const override = data.split("BEGIN:VEVENT").find(
        (segment) => segment.includes("SUMMARY:Detached override"),
      );
      expect(master).toContain("CN=Test;PARTSTAT=ACCEPTED");
      expect(override).toContain("PARTSTAT=DECLINED");
    });

    it("updates only the selected detached occurrence and preserves sibling VEVENTs", async () => {
      calendarMultiGetMock.mockResolvedValueOnce(davRows([{
        href: "/cal/uid.ics",
        data: [
          "BEGIN:VCALENDAR",
          "VERSION:2.0",
          "PRODID:-//Test//Test//EN",
          "X-WR-CALNAME:Shared calendar",
          "X-APPLE-CALENDAR-COLOR:#abcdef",
          "BEGIN:VEVENT",
          "UID:uid",
          "DTSTART:20260302T090000Z",
          "DTEND:20260302T100000Z",
          "RRULE:FREQ=WEEKLY;COUNT=3",
          "ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:test@example.com",
          "X-MOZ-GENERATION:9",
          "SUMMARY:Master",
          "END:VEVENT",
          "BEGIN:VEVENT",
          "UID:uid",
          "RECURRENCE-ID:20260309T090000Z",
          "DTSTART:20260309T110000Z",
          "DTEND:20260309T120000Z",
          "ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:test@example.com",
          "SUMMARY:First override",
          "END:VEVENT",
          "BEGIN:VEVENT",
          "UID:uid",
          "RECURRENCE-ID:20260316T090000Z",
          "DTSTART:20260316T130000Z",
          "DTEND:20260316T140000Z",
          "ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:test@example.com",
          "SUMMARY:Selected override",
          "END:VEVENT",
          "END:VCALENDAR",
        ].join("\r\n"),
      }]));

      const result = await rsvpCalDAVEvent(
        mockCredentials,
        "uid",
        new Date("2026-03-16T09:00:00.000Z"),
        "accepted",
        "test@example.com",
      );

      expect(result.success).toBe(true);
      const data = updateCalendarObjectMock.mock.calls[0]?.[0]?.calendarObject?.data;
      if (typeof data !== "string") {
        throw new TypeError("Expected updated CalDAV payload");
      }
      expect(data.match(/BEGIN:VEVENT/g)).toHaveLength(3);
      expect(data).toContain("X-WR-CALNAME:Shared calendar");
      expect(data).toContain("X-APPLE-CALENDAR-COLOR:#abcdef");
      expect(data).toContain("X-MOZ-GENERATION:9");
      const firstOverride = data.split("BEGIN:VEVENT").find(
        (segment) => segment.includes("SUMMARY:First override"),
      );
      const selectedOverride = data.split("BEGIN:VEVENT").find(
        (segment) => segment.includes("SUMMARY:Selected override"),
      );
      expect(firstOverride).toContain("PARTSTAT=NEEDS-ACTION");
      expect(selectedOverride).toContain("PARTSTAT=ACCEPTED");
    });

    it("selects an all-day detached occurrence by its parsed occurrence identity", async () => {
      calendarMultiGetMock.mockResolvedValueOnce(davRows([{
        href: "/cal/uid.ics",
        data: [
          "BEGIN:VCALENDAR",
          "VERSION:2.0",
          "PRODID:-//Test//Test//EN",
          "BEGIN:VEVENT",
          "UID:uid",
          "DTSTART;VALUE=DATE:20260302",
          "DTEND;VALUE=DATE:20260303",
          "RRULE:FREQ=WEEKLY;COUNT=2",
          "ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:test@example.com",
          "SUMMARY:All-day master",
          "END:VEVENT",
          "BEGIN:VEVENT",
          "UID:uid",
          "RECURRENCE-ID;VALUE=DATE:20260309",
          "DTSTART;VALUE=DATE:20260310",
          "DTEND;VALUE=DATE:20260311",
          "ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:test@example.com",
          "SUMMARY:All-day override",
          "END:VEVENT",
          "END:VCALENDAR",
        ].join("\r\n"),
      }]));

      const result = await rsvpCalDAVEvent(
        mockCredentials,
        "uid",
        new Date("2026-03-09T00:00:00.000Z"),
        "accepted",
        "test@example.com",
      );

      expect(result.success).toBe(true);
      const data = updateCalendarObjectMock.mock.calls[0]?.[0]?.calendarObject?.data;
      if (typeof data !== "string") {
        throw new TypeError("Expected updated CalDAV payload");
      }
      const master = data.split("BEGIN:VEVENT").find(
        (segment) => segment.includes("SUMMARY:All-day master"),
      );
      const override = data.split("BEGIN:VEVENT").find(
        (segment) => segment.includes("SUMMARY:All-day override"),
      );
      expect(master).toContain("PARTSTAT=NEEDS-ACTION");
      expect(override).toContain("PARTSTAT=ACCEPTED");
    });

    it("creates one detached RSVP override for an unmodified recurrence", async () => {
      calendarMultiGetMock.mockResolvedValueOnce(davRows([{
        href: "/cal/uid.ics",
        data: [
          "BEGIN:VCALENDAR",
          "VERSION:2.0",
          "PRODID:-//Test//Test//EN",
          "X-APPLE-CALENDAR-COLOR:#fedcba",
          "BEGIN:VEVENT",
          "UID:uid",
          "DTSTART:20260302T090000Z",
          "DTEND:20260302T100000Z",
          "RRULE:FREQ=WEEKLY;COUNT=3",
          "EXDATE:20260323T090000Z",
          "ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:test@example.com",
          "X-MOZ-GENERATION:11",
          "SUMMARY:Master",
          "END:VEVENT",
          "BEGIN:VEVENT",
          "UID:uid",
          "RECURRENCE-ID:20260309T090000Z",
          "DTSTART:20260309T110000Z",
          "DTEND:20260309T120000Z",
          "SUMMARY:Existing override",
          "END:VEVENT",
          "END:VCALENDAR",
        ].join("\r\n"),
      }]));

      const result = await rsvpCalDAVEvent(
        mockCredentials,
        "uid",
        new Date("2026-03-16T09:00:00.000Z"),
        "tentative",
        "test@example.com",
      );

      expect(result.success).toBe(true);
      const data = updateCalendarObjectMock.mock.calls[0]?.[0]?.calendarObject?.data;
      if (typeof data !== "string") {
        throw new TypeError("Expected updated CalDAV payload");
      }
      expect(data.match(/BEGIN:VEVENT/g)).toHaveLength(3);
      expect(data).toContain("X-APPLE-CALENDAR-COLOR:#fedcba");
      expect(data).toContain("X-MOZ-GENERATION:11");
      expect(data).toContain("SUMMARY:Existing override");
      expect(data).toContain("RECURRENCE-ID:20260316T090000Z");
      expect(data).toContain("PARTSTAT=TENTATIVE");
      const generatedOverride = data.split("BEGIN:VEVENT").find(
        (segment) => segment.includes("RECURRENCE-ID:20260316T090000Z"),
      );
      expect(generatedOverride).not.toContain("RRULE:");
      expect(generatedOverride).not.toContain("EXDATE:");
      expect(generatedOverride).toContain("DTSTART:20260316T090000Z");
      expect(generatedOverride).toContain("DTEND:20260316T100000Z");
    });
  });

  describe("getPendingCalDAVInvites", () => {
    it("returns pending invites", async () => {
      const invites = await getPendingCalDAVInvites(mockCredentials, "2026-01-01", "2026-01-02", "test@example.com");
      // The mock does not provide a parseable invite shape, so none are returned.
      expect(invites).toHaveLength(0);
    });
  });
});
