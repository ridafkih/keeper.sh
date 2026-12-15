import { beforeEach, describe, expect, it, vi } from "vitest";
import { createCalDAVSourceFetcher } from "../../../../src/providers/caldav/source/fetch-adapter";
import { createSourceIngestionPlan } from "../../../../src/core/sync/sync-range";

const davMocks = vi.hoisted(() => ({
  calendarQuery: vi.fn(),
  collectionTag: vi.fn<() => unknown>(),
  fetchCalendarObjects: vi.fn(),
}));

vi.mock("tsdav", async () => {
  const { answerDiscoveryPropfind } = await import("../discovery-propfind");
  const discovery = answerDiscoveryPropfind(() => []);
  return {
    DAVNamespaceShort: { DAV: "d" },
    createDAVClient: () => Promise.resolve({
      calendarQuery: davMocks.calendarQuery,
      fetchCalendarObjects: davMocks.fetchCalendarObjects,
      propfind: (request: { depth: "0" | "1"; props?: Record<string, unknown>; url: string }) => {
        if (request.depth === "0" && request.props && "cs:getctag" in request.props) {
          return Promise.resolve(davMocks.collectionTag());
        }
        return discovery(request);
      },
    }),
  };
});

const SERVER_URL = "https://caldav.example.com";
const CALENDAR_URL = `${SERVER_URL}/cal/u/`;
const NOW = new Date("2026-06-15T00:00:00.000Z");

const ICS = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "PRODID:-//keeper.sh//test//EN",
  "BEGIN:VEVENT",
  "UID:native@example.com",
  "DTSTAMP:20260601T000000Z",
  "DTSTART:20260620T090000Z",
  "DTEND:20260620T100000Z",
  "SUMMARY:Test event",
  "END:VEVENT",
  "END:VCALENDAR",
].join("\r\n");

const answerTag = (ctag: string | undefined): void => {
  davMocks.collectionTag.mockReturnValue([{
    href: CALENDAR_URL,
    ok: true,
    props: { getctag: ctag },
    status: 207,
  }]);
};

const createFetcher = (previousVersion: string | null, now: Date = NOW) =>
  createCalDAVSourceFetcher({
    calendarUrl: CALENDAR_URL,
    password: "pass",
    plan: createSourceIngestionPlan("1_month", "2_years", now),
    previousVersion,
    serverUrl: SERVER_URL,
    username: "user",
  });

beforeEach(() => {
  vi.clearAllMocks();
  davMocks.calendarQuery.mockResolvedValue([{ href: "/cal/u/event.ics" }]);
  davMocks.fetchCalendarObjects.mockResolvedValue([
    { data: ICS, url: `${SERVER_URL}/cal/u/event.ics` },
  ]);
});

describe("a CalDAV source whose collection tag has not moved", () => {
  it("reads the calendar in full and reports a version the first time", async () => {
    answerTag("ctag-1");

    const result = await createFetcher(null).fetchEvents();

    expect(result.events).toHaveLength(1);
    expect(result.sourceVersion).toEqual(expect.any(String));
    expect(davMocks.calendarQuery).toHaveBeenCalledTimes(1);
  });

  it("skips the calendar query when the version matches the last ingest", async () => {
    answerTag("ctag-1");
    const first = await createFetcher(null).fetchEvents();
    vi.clearAllMocks();
    answerTag("ctag-1");

    const second = await createFetcher(first.sourceVersion ?? null).fetchEvents();

    expect(second.unchanged).toBe(true);
    expect(davMocks.calendarQuery).not.toHaveBeenCalled();
    expect(davMocks.fetchCalendarObjects).not.toHaveBeenCalled();
  });

  it("reads in full again once the tag moves", async () => {
    answerTag("ctag-1");
    const first = await createFetcher(null).fetchEvents();
    answerTag("ctag-2");

    const second = await createFetcher(first.sourceVersion ?? null).fetchEvents();

    expect(second.unchanged).toBeUndefined();
    expect(second.events).toHaveLength(1);
    expect(second.sourceVersion).not.toBe(first.sourceVersion);
  });

  it("reads in full again once the sync window moves to the next day", async () => {
    answerTag("ctag-1");
    const first = await createFetcher(null).fetchEvents();

    const second = await createFetcher(
      first.sourceVersion ?? null,
      new Date("2026-06-16T00:00:00.000Z"),
    ).fetchEvents();

    expect(second.unchanged).toBeUndefined();
    expect(davMocks.calendarQuery).toHaveBeenCalledTimes(2);
  });

  it("reads in full and reports no version when the server has no tag", async () => {
    answerTag(undefined);

    const result = await createFetcher(null).fetchEvents();

    expect(result.events).toHaveLength(1);
    expect(result.sourceVersion).toBeUndefined();
  });

  it("reads in full when the tag request fails", async () => {
    davMocks.collectionTag.mockImplementation(() => {
      throw new Error("PROPFIND not allowed");
    });

    const result = await createFetcher("anything").fetchEvents();

    expect(result.events).toHaveLength(1);
    expect(result.sourceVersion).toBeUndefined();
  });
});
