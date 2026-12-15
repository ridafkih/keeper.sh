import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FeedValidators } from "../../../src/ics/utils/pull-remote-calendar";

const { mockPullConditionally } = vi.hoisted(() => ({
  mockPullConditionally: vi.fn<(url: string, validators: FeedValidators | null) => Promise<unknown>>(),
}));

vi.mock("../../../src/ics/utils/pull-remote-calendar", () => ({
  pullRemoteCalendarConditionally: mockPullConditionally,
}));
vi.mock("../../../src/ics/utils/create-snapshot", () => ({
  prepareCalendarSnapshot: () => Promise.resolve({ changed: false }),
}));

const { createIcsSourceFetcher } = await import("../../../src/ics/utils/fetch-adapter");
const { createSourceIngestionPlan } = await import("../../../src/core/sync/sync-range");

const ICS = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "PRODID:-//test//test//EN",
  "BEGIN:VEVENT",
  "UID:event-1@test",
  "DTSTAMP:20260517T000000Z",
  "DTSTART:20260517T120000Z",
  "DTEND:20260517T130000Z",
  "SUMMARY:Test",
  "END:VEVENT",
  "END:VCALENDAR",
].join("\r\n");

const VALIDATORS = { etag: "\"v1\"", lastModified: null };
const NOW = new Date("2026-05-17T08:00:00.000Z");

const createFetcher = (previousVersion: string | null, now: Date = NOW) =>
  createIcsSourceFetcher({
    calendarId: "calendar-1",
    database: {} as never,
    plan: createSourceIngestionPlan("1_week", "2_years", now),
    previousVersion,
    url: "https://example.com/calendar.ics",
  });

beforeEach(() => {
  mockPullConditionally.mockReset();
});

describe("an ICS feed fetched with the validators of its last ingest", () => {
  it("reports a version carrying the feed's validators", async () => {
    mockPullConditionally.mockResolvedValueOnce({ ical: ICS, kind: "fetched", validators: VALIDATORS });

    const result = await createFetcher(null).fetchEvents();

    expect(result.events).toHaveLength(1);
    expect(mockPullConditionally.mock.calls[0]?.[1]).toBeNull();
    expect(result.sourceVersion).toEqual(expect.any(String));
  });

  it("reports unchanged when the feed answers not modified", async () => {
    mockPullConditionally.mockResolvedValueOnce({ ical: ICS, kind: "fetched", validators: VALIDATORS });
    const first = await createFetcher(null).fetchEvents();
    mockPullConditionally.mockResolvedValueOnce({ kind: "not-modified" });

    const second = await createFetcher(first.sourceVersion ?? null).fetchEvents();

    expect(mockPullConditionally.mock.calls[1]?.[1]).toEqual(VALIDATORS);
    expect(second).toEqual(expect.objectContaining({ events: [], unchanged: true }));
  });

  it("sends no validators once the window has moved to a new day", async () => {
    mockPullConditionally.mockResolvedValueOnce({ ical: ICS, kind: "fetched", validators: VALIDATORS });
    const first = await createFetcher(null).fetchEvents();
    mockPullConditionally.mockResolvedValueOnce({ ical: ICS, kind: "fetched", validators: VALIDATORS });

    await createFetcher(first.sourceVersion ?? null, new Date("2026-05-18T08:00:00.000Z")).fetchEvents();

    expect(mockPullConditionally.mock.calls[1]?.[1]).toBeNull();
  });

  it("reports no version for a feed without validators", async () => {
    mockPullConditionally.mockResolvedValueOnce({
      ical: ICS,
      kind: "fetched",
      validators: { etag: null, lastModified: null },
    });

    const result = await createFetcher(null).fetchEvents();

    expect(result.sourceVersion).toBeUndefined();
  });

  it("ignores a stored version it cannot read", async () => {
    mockPullConditionally.mockResolvedValueOnce({ ical: ICS, kind: "fetched", validators: VALIDATORS });

    await createFetcher("not json").fetchEvents();

    expect(mockPullConditionally.mock.calls[0]?.[1]).toBeNull();
  });
});
