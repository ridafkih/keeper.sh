import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockSafeFetch } = vi.hoisted(() => ({
  mockSafeFetch: vi.fn<(url: string, init: { headers: Record<string, string> }) => Promise<Response>>(),
}));

vi.mock("../../../src/utils/safe-fetch", () => ({
  createSafeFetch: () => mockSafeFetch,
}));

const { pullRemoteCalendarConditionally } = await import("../../../src/ics/utils/pull-remote-calendar");

const ICS = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "PRODID:-//Test//Test//EN",
  "BEGIN:VEVENT",
  "UID:event-1@test",
  "DTSTAMP:20260517T000000Z",
  "DTSTART:20260517T120000Z",
  "DTEND:20260517T130000Z",
  "SUMMARY:Event",
  "END:VEVENT",
  "END:VCALENDAR",
].join("\r\n");

const URL = "https://example.com/calendar.ics";

beforeEach(() => {
  mockSafeFetch.mockReset();
});

describe("pullRemoteCalendarConditionally", () => {
  it("returns the body with the validators the feed sent", async () => {
    mockSafeFetch.mockResolvedValueOnce(new Response(ICS, {
      headers: { etag: "\"abc\"", "last-modified": "Mon, 14 Dec 2026 00:00:00 GMT" },
      status: 200,
    }));

    const result = await pullRemoteCalendarConditionally(URL, null);

    expect(result).toEqual({
      ical: ICS,
      kind: "fetched",
      validators: { etag: "\"abc\"", lastModified: "Mon, 14 Dec 2026 00:00:00 GMT" },
    });
    const headers = mockSafeFetch.mock.calls[0]?.[1].headers ?? {};
    expect(headers["If-None-Match"]).toBeUndefined();
    expect(headers["If-Modified-Since"]).toBeUndefined();
  });

  it("sends the stored validators and skips the body on 304", async () => {
    mockSafeFetch.mockResolvedValueOnce(new Response(null, { status: 304 }));

    const result = await pullRemoteCalendarConditionally(URL, {
      etag: "\"abc\"",
      lastModified: "Mon, 14 Dec 2026 00:00:00 GMT",
    });

    expect(result).toEqual({ kind: "not-modified" });
    const headers = mockSafeFetch.mock.calls[0]?.[1].headers ?? {};
    expect(headers["If-None-Match"]).toBe("\"abc\"");
    expect(headers["If-Modified-Since"]).toBe("Mon, 14 Dec 2026 00:00:00 GMT");
  });

  it("still validates a changed body", async () => {
    mockSafeFetch.mockResolvedValueOnce(new Response("not a calendar", { status: 200 }));

    await expect(pullRemoteCalendarConditionally(URL, { etag: "\"abc\"", lastModified: null }))
      .rejects.toThrow();
  });

  it("treats a 304 to an unconditional request as a failure", async () => {
    mockSafeFetch.mockResolvedValueOnce(new Response(null, { status: 304 }));

    await expect(pullRemoteCalendarConditionally(URL, null)).rejects.toThrow();
  });
});
