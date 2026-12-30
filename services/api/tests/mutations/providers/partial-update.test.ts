import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { updateCalDAVEvent } from "../../../src/mutations/providers/caldav";
import { updateGoogleEvent } from "../../../src/mutations/providers/google";
import { updateOutlookEvent } from "../../../src/mutations/providers/outlook";
import type { EventUpdateInput } from "../../../src/types";
import { createCalDAVTestServer } from "../../helpers/caldav-test-server";

vi.mock("@keeper.sh/database", () => ({
  decryptPassword: vi.fn(() => "app-specific-password"),
}));

vi.mock("@keeper.sh/calendar/safe-fetch", () => ({
  createSafeFetch: vi.fn(() => (input: string | Request | URL, init?: RequestInit) => fetch(input, init)),
}));

vi.mock("@/utils/safe-fetch-options", () => ({ safeFetchOptions: {} }));

const UID = "dentist@fastmail.example";
const TITLE_ONLY: EventUpdateInput = {
  availability: globalThis.undefined,
  description: globalThis.undefined,
  endTime: globalThis.undefined,
  isAllDay: globalThis.undefined,
  location: globalThis.undefined,
  startTime: globalThis.undefined,
  startTimeZone: globalThis.undefined,
  title: "Dentist (moved)",
};

const EVENT_LINES = [
  "DTSTART;TZID=America/Toronto:20270204T180000",
  "DTEND;TZID=Asia/Tokyo:20270205T090000",
  "DESCRIPTION:Bring the form",
  "LOCATION:Queen St",
  "TRANSP:TRANSPARENT",
  "CATEGORIES:Health",
  "ORGANIZER;CN=Clinic:mailto:clinic@example.com",
  "X-CUSTOM;X-PARAM=kept:value",
  "BEGIN:VALARM",
  "ACTION:DISPLAY",
  "DESCRIPTION:Reminder",
  "TRIGGER:-PT15M",
  "END:VALARM",
];

const EVENT_ICS = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "PRODID:-//Fastmail//EN",
  "X-WR-CALNAME:Personal",
  "BEGIN:VEVENT",
  `UID:${UID}`,
  "DTSTAMP:20260101T000000Z",
  "SUMMARY:Dentist",
  ...EVENT_LINES,
  "END:VEVENT",
  "END:VCALENDAR",
  "",
].join("\r\n");

const server = createCalDAVTestServer();
const objectPath = new URL("dentist.ics", server.collectionUrl).pathname;
const credentials = {
  authMethod: "basic",
  calendarUrl: server.collectionUrl,
  encryptedPassword: "encrypted",
  encryptionKey: "key",
  serverUrl: server.origin,
  username: "user@example.com",
};

const readLines = (): string[] => (server.objects.get(objectPath)?.data ?? "").split("\r\n");

beforeEach(() => {
  server.objects.set(objectPath, { data: EVENT_ICS, etag: '"etag-0"' });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

afterAll(async () => {
  await server.stop();
});

describe("a title-only update", () => {
  it("keeps every other property of a CalDAV event", async () => {
    const result = await updateCalDAVEvent(credentials, UID, TITLE_ONLY);

    expect(result).toEqual({ success: true });
    expect(readLines()).toEqual(expect.arrayContaining([
      ...EVENT_LINES,
      "SUMMARY:Dentist (moved)",
      "PRODID:-//Fastmail//EN",
      "X-WR-CALNAME:Personal",
    ]));
  });

  it("sends only the title to Outlook and Google", async () => {
    const providerFetch = vi.fn((_url: string | URL, _init?: RequestInit) => Promise.resolve(Response.json({
      id: "event",
      items: [{ id: "event" }],
    })));
    vi.stubGlobal("fetch", providerFetch);

    await updateOutlookEvent("token", { sourceEventId: "event", sourceEventUid: UID }, TITLE_ONLY);
    await updateGoogleEvent("token", "primary", { sourceEventId: null, sourceEventUid: UID }, TITLE_ONLY);

    const patches = providerFetch.mock.calls
      .filter(([, init]) => init?.method === "PATCH")
      .map(([, init]) => JSON.parse(String(init?.body)));
    expect(patches).toEqual([{ subject: TITLE_ONLY.title }, { summary: TITLE_ONLY.title }]);
  });
});

describe("moving a CalDAV event", () => {
  it("keeps the timezone of each end and everything else", async () => {
    await updateCalDAVEvent(credentials, UID, {
      endTime: "2027-02-06T00:00:00Z",
      startTime: "2027-02-05T23:00:00Z",
    });

    expect(readLines()).toEqual(expect.arrayContaining([
      ...EVENT_LINES.slice(2),
      "DTSTART;TZID=America/Toronto:20270205T180000",
      "DTEND;TZID=Asia/Tokyo:20270206T090000",
    ]));
  });

  it("turns it into an all-day event", async () => {
    await updateCalDAVEvent(credentials, UID, {
      endTime: "2027-02-06T00:00:00.000Z",
      isAllDay: true,
      startTime: "2027-02-05T00:00:00.000Z",
    });

    expect(readLines()).toEqual(expect.arrayContaining([
      "DTSTART;VALUE=DATE:20270205",
      "DTEND;VALUE=DATE:20270206",
    ]));
  });
});
