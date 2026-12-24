import { describe, expect, it } from "vitest";
import { toKeeperEvent } from "@/queries/event-read-model";
import { handleGetIcsSourcesRoute, handlePostIcsSourceRoute } from "@/routes/api/ics/source-routes";
import { handlePatchSourceRoute } from "@/routes/api/sources/[id]/source-item-routes";
import { redactSourceUrls, feedOrigin } from "@/utils/source-url";

const STORED_URL = "https://alice:s3cret@dav.example.com/team.ics?export";
const PUBLIC_URL = "https://dav.example.com";
const STORED_SOURCE = { calendarType: "ical", calendarUrl: null, id: "source-1", url: STORED_URL };
const PUBLIC_SOURCE = { ...STORED_SOURCE, url: PUBLIC_URL };

describe("feedOrigin", () => {
  it.each([
    [STORED_URL, PUBLIC_URL],
    ["https://alice@dav.example.com/team.ics", "https://dav.example.com"],
    ["https://:s3cret@dav.example.com/team.ics", "https://dav.example.com"],
    ["webcal://alice:s3cret@dav.example.com/team.ics", "webcal://dav.example.com"],
    ["https://dav.example.com", "https://dav.example.com"],
    ["https://calendar.example.com:8080/private-key/basic.ics?key=secret#token", "https://calendar.example.com:8080"],
    ["data:text/plain,secret", null],
    ["not a url", null],
    [null, null],
  ])("turns %s into %s", (stored, expected) => {
    expect(feedOrigin(stored)).toBe(expected);
  });
});

describe("source URLs in API responses", () => {
  it("removes credentials from both URL fields and leaves the rest alone", () => {
    expect(redactSourceUrls({ ...STORED_SOURCE, calendarUrl: STORED_URL }))
      .toEqual({ ...PUBLIC_SOURCE, calendarUrl: PUBLIC_URL });
    expect(redactSourceUrls({ id: "source-1" })).toEqual({ id: "source-1" });
  });

  it("keeps CalDAV collection paths while stripping user information", () => {
    const source = { calendarType: "caldav", calendarUrl: STORED_URL };
    expect(redactSourceUrls(source).calendarUrl).toBe("https://dav.example.com/team.ics?export");
  });

  it("removes credentials from events", () => {
    const event = toKeeperEvent(
      {
        calendarId: "calendar-1",
        description: null,
        endTime: new Date("2026-03-02T11:00:00.000Z"),
        eventStateId: null,
        id: "event-1",
        isAllDay: false,
        location: null,
        startTime: new Date("2026-03-02T10:00:00.000Z"),
        title: "Event",
      },
      { name: "Team", provider: "ics", url: STORED_URL, userId: "user-1" },
    );

    expect(event.calendarUrl).toBe(PUBLIC_URL);
  });

  it("removes credentials when listing calendar links", async () => {
    const response = await handleGetIcsSourcesRoute(
      { userId: "user-1" },
      { getUserSources: () => Promise.resolve([STORED_SOURCE]) },
    );

    expect(await response.json()).toEqual([PUBLIC_SOURCE]);
  });

  it("stores the submitted URL but removes credentials from the created link", async () => {
    const storedUrls: string[] = [];
    const response = await handlePostIcsSourceRoute(
      { body: {}, userId: "user-1" },
      {
        createSource: (_userId, _name, url) => {
          storedUrls.push(url);
          return Promise.resolve(STORED_SOURCE);
        },
        isInvalidSourceUrlError: (_error): _error is never => false,
        isSourceLimitError: () => false,
        parseCreateSourceBody: () => ({ url: STORED_URL }),
      },
    );

    expect(storedUrls).toEqual([STORED_URL]);
    expect(await response.json()).toEqual(PUBLIC_SOURCE);
  });

  it("omits the sync cursor and credentials when updating calendar settings", async () => {
    const response = await handlePatchSourceRoute(
      { body: { name: "Renamed" }, params: { id: "source-1" }, userId: "user-1" },
      {
        canUseEventFilters: () => Promise.resolve(true),
        getSourceExclusionState: () => Promise.resolve(null),
        updateSource: () => Promise.resolve({ ...STORED_SOURCE, syncToken: "internal-cursor" }),
      },
    );

    expect(await response.json()).toEqual(PUBLIC_SOURCE);
  });
});
