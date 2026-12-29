import { afterEach, describe, expect, it, vi } from "vitest";
import { createKeeperMcpToolset } from "../src/toolset";
import { testFeedbackOptions } from "./helpers/feedback-options";
import type { KeeperToolContext } from "../src/toolset";

const context: KeeperToolContext = {
  apiBaseUrl: "https://api.test",
  bearerToken: "token-123",
};

interface CapturedRequest {
  url: string;
  method: string | null;
  body: string | null;
}

const readBody = (body: RequestInit["body"]): string | null => {
  if (typeof body === "string") {
    return body;
  }
  return null;
};

const stubFetch = (payload: unknown): CapturedRequest[] => {
  const requests: CapturedRequest[] = [];

  vi.stubGlobal("fetch", (url: string, options?: RequestInit) => {
    requests.push({
      body: readBody(options?.body),
      method: options?.method ?? null,
      url,
    });
    return Promise.resolve(Response.json(payload));
  });

  return requests;
};

const freeTimePayload = {
  durationMinutes: 30,
  from: "2026-03-02T00:00:00.000Z",
  slots: [
    {
      durationMinutes: 60,
      end: "2026-03-02T15:00:00.000Z",
      start: "2026-03-02T14:00:00.000Z",
    },
  ],
  timezone: "America/New_York",
  to: "2026-03-03T00:00:00.000Z",
};

describe("createKeeperMcpToolset", () => {
  it("exposes the full tool surface", () => {
    const toolset = createKeeperMcpToolset({ feedback: testFeedbackOptions });

    expect(Object.keys(toolset).toSorted()).toEqual([
      "add_calendar_link",
      "create_event",
      "create_ical_feed",
      "delete_event",
      "delete_ical_feed",
      "find_free_time",
      "get_calendar_settings",
      "get_event",
      "get_event_count",
      "get_events",
      "get_pending_invites",
      "list_accounts",
      "list_calendars",
      "list_ical_feeds",
      "list_syncs",
      "pause_sync",
      "refresh_calendars",
      "remove_calendar_link",
      "rename_calendar",
      "rsvp_event",
      "send_feedback",
      "set_ical_feed_calendars",
      "set_sync_destinations",
      "trigger_sync",
      "update_calendar_settings",
      "update_event",
      "update_ical_feed",
    ]);
  });

  it("names the product Keeper.sh in every description", () => {
    const toolset = createKeeperMcpToolset({ feedback: testFeedbackOptions });

    for (const [name, tool] of Object.entries(toolset)) {
      expect(tool.description, name).not.toMatch(/Keeper(?!\.sh)/);
    }
  });

  it("each tool has a title and description", () => {
    const toolset = createKeeperMcpToolset({ feedback: testFeedbackOptions });

    for (const [, tool] of Object.entries(toolset)) {
      expect(tool.title).toBeTruthy();
      expect(tool.description).toBeTruthy();
    }
  });

  it("annotates every tool with hints clients can gate confirmation on", () => {
    const toolset = createKeeperMcpToolset({ feedback: testFeedbackOptions });

    for (const [name, tool] of Object.entries(toolset)) {
      expect(tool.annotations.openWorldHint, name).toBe(name === "send_feedback");
      expect(typeof tool.annotations.destructiveHint).toBe("boolean");
    }
  });

  it("marks the tools that change existing calendar state as destructive", () => {
    const toolset = createKeeperMcpToolset({ feedback: testFeedbackOptions });

    const destructive = Object.entries(toolset)
      .filter(([, tool]) => tool.annotations.destructiveHint === true)
      .map(([name]) => name)
      .toSorted();

    expect(destructive).toEqual([
      "delete_event",
      "delete_ical_feed",
      "pause_sync",
      "remove_calendar_link",
      "rename_calendar",
      "rsvp_event",
      "set_ical_feed_calendars",
      "set_sync_destinations",
      "update_calendar_settings",
      "update_event",
      "update_ical_feed",
    ]);
    expect(toolset.create_event.annotations.destructiveHint).toBe(false);
    expect(toolset.get_events.annotations.readOnlyHint).toBe(true);
  });

  it("marks only the tools that change nothing as read-only", () => {
    const toolset = createKeeperMcpToolset({ feedback: testFeedbackOptions });

    const readOnly = Object.entries(toolset)
      .filter(([, tool]) => tool.annotations.readOnlyHint)
      .map(([name]) => name)
      .toSorted();

    expect(readOnly).toEqual([
      "find_free_time",
      "get_calendar_settings",
      "get_event",
      "get_event_count",
      "get_events",
      "get_pending_invites",
      "list_accounts",
      "list_calendars",
      "list_ical_feeds",
      "list_syncs",
    ]);
  });

  it("accepts the opaque occurrence IDs returned by event reads", () => {
    const toolset = createKeeperMcpToolset({ feedback: testFeedbackOptions });
    const occurrenceId = "occurrence:019c0000-0000-7000-8000-000000000001:1772445600000";
    const eventIdSchemas = [
      toolset.get_event.inputSchema?.eventId,
      toolset.update_event.inputSchema?.eventId,
      toolset.delete_event.inputSchema?.eventId,
      toolset.rsvp_event.inputSchema?.eventId,
    ];

    for (const schema of eventIdSchemas) {
      if (!schema) {
        throw new Error("Expected every event tool to expose an eventId schema");
      }
      expect(schema.safeParse(occurrenceId).success).toBe(true);
    }
  });
});

describe("find_free_time", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("forwards the scope of a repeating event", async () => {
    const requests = stubFetch({ error: "stop here" });
    const toolset = createKeeperMcpToolset({ feedback: testFeedbackOptions });
    const eventId = "occurrence:00000000-0000-4000-8000-000000000001:1803078000000";

    await toolset.update_event.execute(context, {
      eventId,
      scope: "this_and_following",
      startTime: "2027-02-16T23:00:00Z",
    }).catch(() => null);
    await toolset.delete_event.execute(context, { eventId, scope: "this" });
    await toolset.delete_event.execute(context, { eventId });

    expect(JSON.parse(requests[0]?.body ?? "")).toEqual({
      scope: "this_and_following",
      startTime: "2027-02-16T23:00:00Z",
    });
    expect(requests.slice(1).map(({ url }) => url)).toEqual([
      `https://api.test/api/v1/events/${eventId}?scope=this`,
      `https://api.test/api/v1/events/${eventId}`,
    ]);
  });

  it("forwards the range, timezone and duration to the free-time route", async () => {
    const requests = stubFetch(freeTimePayload);

    await createKeeperMcpToolset({ feedback: testFeedbackOptions }).find_free_time.execute(context, {
      durationMinutes: 30,
      from: "2026-03-02T00:00:00Z",
      timezone: "America/New_York",
      to: "2026-03-03T00:00:00Z",
    });

    const url = new URL(requests[0]?.url ?? "");
    expect(url.pathname).toBe("/api/v1/events/free-time");
    expect(url.searchParams.get("from")).toBe("2026-03-02T00:00:00Z");
    expect(url.searchParams.get("to")).toBe("2026-03-03T00:00:00Z");
    expect(url.searchParams.get("timezone")).toBe("America/New_York");
    expect(url.searchParams.get("durationMinutes")).toBe("30");
  });

  it("forwards optional working-hour and filter parameters", async () => {
    const requests = stubFetch(freeTimePayload);

    await createKeeperMcpToolset({ feedback: testFeedbackOptions }).find_free_time.execute(context, {
      calendarId: "calendar-1,calendar-2",
      durationMinutes: 45,
      from: "2026-03-02T00:00:00Z",
      ignoreAllDayEvents: true,
      limit: 5,
      timezone: "America/New_York",
      to: "2026-03-03T00:00:00Z",
      workingDays: "1,2,3,4,5",
      workingHoursEnd: "17:00",
      workingHoursStart: "09:00",
    });

    const url = new URL(requests[0]?.url ?? "");
    expect(url.searchParams.get("workingHoursStart")).toBe("09:00");
    expect(url.searchParams.get("workingHoursEnd")).toBe("17:00");
    expect(url.searchParams.get("workingDays")).toBe("1,2,3,4,5");
    expect(url.searchParams.get("calendarId")).toBe("calendar-1,calendar-2");
    expect(url.searchParams.get("ignoreAllDayEvents")).toBe("true");
    expect(url.searchParams.get("limit")).toBe("5");
  });

  it("omits optional parameters that were not supplied", async () => {
    const requests = stubFetch(freeTimePayload);

    await createKeeperMcpToolset({ feedback: testFeedbackOptions }).find_free_time.execute(context, {
      durationMinutes: 30,
      from: "2026-03-02T00:00:00Z",
      timezone: "America/New_York",
      to: "2026-03-03T00:00:00Z",
    });

    const url = new URL(requests[0]?.url ?? "");
    expect(url.searchParams.has("workingHoursStart")).toBe(false);
    expect(url.searchParams.has("limit")).toBe(false);
  });

  it("localizes returned slots to the requested timezone", async () => {
    stubFetch(freeTimePayload);

    const result = await createKeeperMcpToolset({ feedback: testFeedbackOptions }).find_free_time.execute(context, {
      durationMinutes: 30,
      from: "2026-03-02T00:00:00Z",
      timezone: "America/New_York",
      to: "2026-03-03T00:00:00Z",
    });

    expect(result.slots).toEqual([
      {
        durationMinutes: 60,
        end: "2026-03-02T10:00:00-05:00",
        start: "2026-03-02T09:00:00-05:00",
      },
    ]);
  });

  it("requires a duration", async () => {
    stubFetch(freeTimePayload);

    await expect(createKeeperMcpToolset({ feedback: testFeedbackOptions }).find_free_time.execute(context, {
      from: "2026-03-02T00:00:00Z",
      timezone: "America/New_York",
      to: "2026-03-03T00:00:00Z",
    })).rejects.toThrow("'durationMinutes' is required");
  });

  it("requires the full range", async () => {
    stubFetch(freeTimePayload);

    await expect(createKeeperMcpToolset({ feedback: testFeedbackOptions }).find_free_time.execute(context, {
      durationMinutes: 30,
      from: "2026-03-02T00:00:00Z",
    })).rejects.toThrow("'from', 'to', and 'timezone' are required");
  });
});

describe("trigger_sync", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("posts to the sync route", async () => {
    const requests = stubFetch({ sourcesRefreshed: 3, triggered: true });

    const result = await createKeeperMcpToolset({ feedback: testFeedbackOptions }).trigger_sync.execute(context);

    expect(requests[0]?.url).toBe("https://api.test/api/v1/sync");
    expect(requests[0]?.method).toBe("POST");
    expect(result).toEqual({ sourcesRefreshed: 3, triggered: true });
  });

  it("surfaces the throttling error from the API", async () => {
    vi.stubGlobal("fetch", () =>
      Promise.resolve(Response.json(
        { error: "A sync was already requested recently. Try again in 42 seconds." },
        { status: 429 },
      )));

    await expect(createKeeperMcpToolset({ feedback: testFeedbackOptions }).trigger_sync.execute(context)).rejects.toThrow(
      "Try again in 42 seconds",
    );
  });
});

describe("pause_sync", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("patches the calendar with the paused flag", async () => {
    const calendarId = "019c0000-0000-7000-8000-000000000001";
    const requests = stubFetch({ calendarId, paused: true });

    const result = await createKeeperMcpToolset({ feedback: testFeedbackOptions }).pause_sync.execute(context, {
      calendarId,
      paused: true,
    });

    expect(requests[0]?.url).toBe(`https://api.test/api/v1/calendars/${calendarId}`);
    expect(requests[0]?.method).toBe("PATCH");
    expect(requests[0]?.body).toBe(JSON.stringify({ paused: true }));
    expect(result).toEqual({ calendarId, paused: true });
  });

  it("resumes a calendar", async () => {
    const calendarId = "019c0000-0000-7000-8000-000000000001";
    const requests = stubFetch({ calendarId, paused: false });

    await createKeeperMcpToolset({ feedback: testFeedbackOptions }).pause_sync.execute(context, { calendarId, paused: false });

    expect(requests[0]?.body).toBe(JSON.stringify({ paused: false }));
  });

  it("requires a calendar ID", () => {
    stubFetch({});

    expect(
      () => createKeeperMcpToolset({ feedback: testFeedbackOptions }).pause_sync.execute(context, { paused: true }),
    ).toThrow("'calendarId' is required");
  });

  it("requires the paused flag", () => {
    stubFetch({});

    expect(
      () => createKeeperMcpToolset({ feedback: testFeedbackOptions }).pause_sync.execute(context, { calendarId: "calendar-1" }),
    ).toThrow("'paused' is required");
  });
});

const eventPayload = (overrides: Record<string, unknown>): Record<string, unknown> => ({
  calendarId: "019c0000-0000-7000-8000-000000000010",
  calendarName: "Personal",
  calendarProvider: "google",
  calendarUrl: null,
  description: null,
  eventStateId: "019c0000-0000-7000-8000-000000000020",
  id: "019c0000-0000-7000-8000-000000000020",
  location: null,
  title: "Holiday",
  ...overrides,
});

const allDayNovemberFifth = eventPayload({
  endTime: "2026-11-06T00:00:00.000Z",
  isAllDay: true,
  startTime: "2026-11-05T00:00:00.000Z",
});

const allDayNovemberFifthToEighth = eventPayload({
  endTime: "2026-11-08T00:00:00.000Z",
  isAllDay: true,
  startTime: "2026-11-05T00:00:00.000Z",
});

const timedJulyFirst = eventPayload({
  endTime: "2026-07-01T16:00:00.000Z",
  isAllDay: false,
  startTime: "2026-07-01T15:00:00.000Z",
  title: "Standup",
});

const requestEvents = (timezone: string) =>
  createKeeperMcpToolset({ feedback: testFeedbackOptions }).get_events.execute(context, {
    from: "2026-11-01T00:00:00.000Z",
    timezone,
    to: "2026-11-10T00:00:00.000Z",
  });

describe("get_events localization", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each(["America/Edmonton", "Pacific/Auckland", "UTC"])(
    "returns an all-day event as its calendar dates in %s",
    async (timezone) => {
      stubFetch([allDayNovemberFifth]);

      const [event] = await requestEvents(timezone);

      expect(event).toMatchObject({
        endTime: "2026-11-06",
        isAllDay: true,
        startTime: "2026-11-05",
      });
    },
  );

  it("never moves an all-day event to the previous evening west of UTC", async () => {
    stubFetch([allDayNovemberFifth]);

    const [event] = await requestEvents("America/Edmonton");

    expect(JSON.stringify(event)).not.toContain("2026-11-04");
  });

  it.each(["America/Edmonton", "Pacific/Auckland", "UTC"])(
    "keeps a multi-day all-day span intact in %s",
    async (timezone) => {
      stubFetch([allDayNovemberFifthToEighth]);

      const [event] = await requestEvents(timezone);

      expect(event).toMatchObject({
        endTime: "2026-11-08",
        isAllDay: true,
        startTime: "2026-11-05",
      });
    },
  );

  it.each([
    ["America/Edmonton", "2026-07-01T09:00:00-06:00", "2026-07-01T10:00:00-06:00"],
    ["Pacific/Auckland", "2026-07-02T03:00:00+12:00", "2026-07-02T04:00:00+12:00"],
    ["UTC", "2026-07-01T15:00:00+00:00", "2026-07-01T16:00:00+00:00"],
  ])("localizes a timed event to %s", async (timezone, startTime, endTime) => {
    stubFetch([timedJulyFirst]);

    const [event] = await requestEvents(timezone);

    expect(event).toMatchObject({ endTime, startTime });
  });

  it("tells clients a timed event is not all-day", async () => {
    stubFetch([timedJulyFirst]);

    const [event] = await requestEvents("America/Edmonton");

    expect(event).toMatchObject({ isAllDay: false });
  });

  it("rejects an event payload that does not say whether it is all-day", async () => {
    const { isAllDay: _omitted, ...withoutAllDayFlag } = allDayNovemberFifth;
    stubFetch([withoutAllDayFlag]);

    await expect(requestEvents("America/Edmonton")).rejects.toThrow();
  });
});

describe("get_event", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("passes the all-day flag through with the stored UTC instants", async () => {
    stubFetch(allDayNovemberFifth);

    const event = await createKeeperMcpToolset({ feedback: testFeedbackOptions }).get_event.execute(context, {
      eventId: "019c0000-0000-7000-8000-000000000020",
    });

    expect(event).toMatchObject({
      endTime: "2026-11-06T00:00:00.000Z",
      isAllDay: true,
      startTime: "2026-11-05T00:00:00.000Z",
    });
  });
});

describe("get_events", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("forwards the viewer timezone to the events route", async () => {
    const requests = stubFetch([]);

    await createKeeperMcpToolset({ feedback: testFeedbackOptions }).get_events.execute(context, {
      from: "2026-11-12T06:00:00Z",
      timezone: "America/Chicago",
      to: "2026-11-13T06:00:00Z",
    });

    const url = new URL(requests[0]?.url ?? "");
    expect(url.pathname).toBe("/api/v1/events");
    expect(url.searchParams.get("timezone")).toBe("America/Chicago");
  });
});
