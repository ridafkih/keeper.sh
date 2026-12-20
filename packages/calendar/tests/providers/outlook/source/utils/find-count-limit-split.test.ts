import { afterEach, describe, expect, it } from "vitest";
import { EventsFetchError, fetchCalendarEvents } from "../../../../../src/providers/outlook/source/utils/fetch-events";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

const findCountLimitResponse = (): Response =>
  Response.json(
    { error: { code: "ErrorExceededFindCountLimit", message: "Too many items" } },
    { status: 500 },
  );

interface GraphRange {
  end: string;
  start: string;
}

interface RoutedFetch {
  ranges: GraphRange[];
  urls: string[];
}

const resolveInputUrl = (input: Request | URL | string): string => {
  if (input instanceof URL) {
    return input.toString();
  }
  if (typeof input === "string") {
    return input;
  }
  return input.url;
};

const routeFetch = (respond: (url: URL) => Response): RoutedFetch => {
  const routed: RoutedFetch = { ranges: [], urls: [] };
  const routedFetch = (input: Request | URL | string): Promise<Response> => {
    const url = new URL(resolveInputUrl(input));
    routed.urls.push(url.toString());
    const start = url.searchParams.get("startDateTime");
    const end = url.searchParams.get("endDateTime");
    if (start && end) {
      routed.ranges.push({ end, start });
    }
    return Promise.resolve(respond(url));
  };
  routedFetch.preconnect = originalFetch.preconnect;
  globalThis.fetch = routedFetch;
  return routed;
};

const rangeDeltaLink = (start: string, end: string): string =>
  `https://graph.microsoft.com/delta?$deltatoken=${start}_${end}`;

const respondWithRangeEvents = (
  url: URL,
  eventsFor: (start: string, end: string) => Record<string, unknown>[],
): Response => {
  const start = url.searchParams.get("startDateTime") ?? "";
  const end = url.searchParams.get("endDateTime") ?? "";
  return Response.json({
    "@odata.deltaLink": rangeDeltaLink(start, end),
    value: eventsFor(start, end),
  });
};

describe("fetchCalendarEvents find count limit", () => {
  it("splits a refused window into halves and dedupes events spanning the boundary", async () => {
    const timeMin = new Date("2026-01-01T00:00:00.000Z");
    const timeMax = new Date("2026-01-05T00:00:00.000Z");
    const midpoint = "2026-01-03T00:00:00.000Z";

    const routed = routeFetch((url) => {
      if (url.searchParams.get("startDateTime") === timeMin.toISOString()
        && url.searchParams.get("endDateTime") === timeMax.toISOString()) {
        return findCountLimitResponse();
      }
      return respondWithRangeEvents(url, (start) => [
        { iCalUId: "spanning-uid", id: "spanning", type: "singleInstance" },
        { iCalUId: `${start}-uid`, id: start, type: "singleInstance" },
      ]);
    });

    const result = await fetchCalendarEvents({
      accessToken: "token",
      calendarId: "calendar-id",
      timeMax,
      timeMin,
    });

    expect(routed.ranges).toEqual([
      { end: timeMax.toISOString(), start: timeMin.toISOString() },
      { end: midpoint, start: timeMin.toISOString() },
      { end: timeMax.toISOString(), start: midpoint },
    ]);
    expect(result.events.map((event) => event.id).toSorted()).toEqual(
      [timeMin.toISOString(), midpoint, "spanning"].toSorted(),
    );
    expect(result.nextDeltaLink).toBe(JSON.stringify([
      rangeDeltaLink(timeMin.toISOString(), midpoint),
      rangeDeltaLink(midpoint, timeMax.toISOString()),
    ]));
  });

  it("keeps splitting a half that is still refused and covers the window without gaps", async () => {
    const timeMin = new Date("2026-01-01T00:00:00.000Z");
    const timeMax = new Date("2026-01-09T00:00:00.000Z");
    const refusedSpanMs = 2 * 24 * 60 * 60 * 1000;

    const routed = routeFetch((url) => {
      const start = new Date(url.searchParams.get("startDateTime") ?? "").getTime();
      const end = new Date(url.searchParams.get("endDateTime") ?? "").getTime();
      if (start < new Date("2026-01-05T00:00:00.000Z").getTime() && end - start > refusedSpanMs) {
        return findCountLimitResponse();
      }
      return respondWithRangeEvents(url, (rangeStart) => [
        { iCalUId: `${rangeStart}-uid`, id: rangeStart, type: "singleInstance" },
      ]);
    });

    const result = await fetchCalendarEvents({
      accessToken: "token",
      calendarId: "calendar-id",
      timeMax,
      timeMin,
    });

    const successfulRanges = routed.ranges.slice(-3);
    expect(successfulRanges).toEqual([
      { end: "2026-01-03T00:00:00.000Z", start: "2026-01-01T00:00:00.000Z" },
      { end: "2026-01-05T00:00:00.000Z", start: "2026-01-03T00:00:00.000Z" },
      { end: "2026-01-09T00:00:00.000Z", start: "2026-01-05T00:00:00.000Z" },
    ]);
    expect(result.events).toHaveLength(3);
    expect(JSON.parse(result.nextDeltaLink ?? "")).toHaveLength(3);
  });

  it("rethrows the limit error once a range is too small to split", async () => {
    routeFetch(() => findCountLimitResponse());

    const failure = fetchCalendarEvents({
      accessToken: "token",
      calendarId: "calendar-id",
      timeMax: new Date("2026-01-02T12:00:00.000Z"),
      timeMin: new Date("2026-01-01T00:00:00.000Z"),
    });

    await expect(failure).rejects.toBeInstanceOf(EventsFetchError);
    await expect(failure).rejects.toMatchObject({
      apiError: { code: "ErrorExceededFindCountLimit" },
    });
  });

  it("follows every range delta link and prefers the live copy of an event that moved", async () => {
    const earlierLink = "https://graph.microsoft.com/delta?$deltatoken=earlier";
    const laterLink = "https://graph.microsoft.com/delta?$deltatoken=later";

    const routed = routeFetch((url) => {
      if (url.toString() === earlierLink) {
        return Response.json({
          "@odata.deltaLink": `${earlierLink}-next`,
          value: [
            { iCalUId: "moved-uid", id: "moved", lastModifiedDateTime: "2026-03-02T00:00:00.000Z", type: "singleInstance" },
          ],
        });
      }
      return Response.json({
        "@odata.deltaLink": `${laterLink}-next`,
        value: [
          { "@removed": { reason: "changed" }, id: "moved", type: "singleInstance" },
          { iCalUId: "other-uid", id: "other", type: "singleInstance" },
        ],
      });
    });

    const result = await fetchCalendarEvents({
      accessToken: "token",
      calendarId: "calendar-id",
      deltaLink: JSON.stringify([earlierLink, laterLink]),
    });

    expect(routed.urls).toEqual([earlierLink, laterLink]);
    expect(result.isDeltaSync).toBe(true);
    expect(result.events.map((event) => event.id).toSorted()).toEqual(["moved", "other"]);
    expect(result.cancelledEventIds).toEqual([]);
    expect(result.nextDeltaLink).toBe(JSON.stringify([`${earlierLink}-next`, `${laterLink}-next`]));
  });

  it("asks for a full sync when a delta link is refused by the limit", async () => {
    routeFetch(() => findCountLimitResponse());

    const result = await fetchCalendarEvents({
      accessToken: "token",
      calendarId: "calendar-id",
      deltaLink: "https://graph.microsoft.com/delta?$deltatoken=current",
    });

    expect(result).toEqual({ events: [], fullSyncRequired: true });
  });
});
