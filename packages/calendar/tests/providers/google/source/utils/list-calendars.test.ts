import { afterEach, describe, expect, it, vi } from "vitest";
import { listUserCalendars } from "../../../../../src/providers/google/source/utils/list-calendars";

const calendarEntry = (overrides: Record<string, unknown> = {}) => ({
  accessRole: "owner",
  id: "calendar-1@group.calendar.google.com",
  summary: "Work",
  ...overrides,
});

describe("listUserCalendars", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("returns no calendars when Google omits the empty items array", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(Response.json({
      kind: "calendar#calendarList",
    }))));

    await expect(listUserCalendars("access-token")).resolves.toEqual([]);
  });

  it("falls back to the calendar ID when an entry has no display name", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(Response.json({
      items: [{ accessRole: "owner", id: "unnamed@example.com" }],
      kind: "calendar#calendarList",
    }))));

    const [calendar] = await listUserCalendars("access-token");

    expect(calendar?.summary).toBe("unnamed@example.com");
  });

  it("keeps the readable calendars when one entry is unusable and reports the count", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(Response.json({
      items: [
        calendarEntry({ id: "good-1", summary: "Work" }),
        { accessRole: "owner", summary: "Missing an ID" },
        calendarEntry({ id: "good-2", summary: "Personal" }),
      ],
      kind: "calendar#calendarList",
    }))));
    const onInvalidEntries = vi.fn();

    const calendars = await listUserCalendars("access-token", { onInvalidEntries });

    expect(calendars.map((calendar) => calendar.id)).toEqual(["good-1", "good-2"]);
    expect(onInvalidEntries).toHaveBeenCalledWith(1);
  });

  it("pages through the calendar list", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({
        items: [calendarEntry({ id: "page-1" })],
        kind: "calendar#calendarList",
        nextPageToken: "token-2",
      }))
      .mockResolvedValueOnce(Response.json({
        items: [calendarEntry({ id: "page-2" })],
        kind: "calendar#calendarList",
      }));
    vi.stubGlobal("fetch", fetchMock);

    const calendars = await listUserCalendars("access-token");

    expect(calendars.map((calendar) => calendar.id)).toEqual(["page-1", "page-2"]);
    expect(new URL(String(fetchMock.mock.calls[1]?.[0])).searchParams.get("pageToken")).toBe("token-2");
  });

  it("throws an authentication-required error when Google rejects the token", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response(null, { status: 401 }))));

    await expect(listUserCalendars("access-token")).rejects.toMatchObject({
      authRequired: true,
      status: 401,
    });
  });

  it.each(["rateLimitExceeded", "userRateLimitExceeded"])(
    "does not require reauthentication when Google throttles with a 403 %s",
    async (reason) => {
      vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(Response.json({
        error: {
          code: 403,
          errors: [{ domain: "usageLimits", reason }],
          message: "Rate Limit Exceeded",
        },
      }, { status: 403 }))));

      await expect(listUserCalendars("access-token")).rejects.toMatchObject({
        authRequired: false,
        status: 403,
      });
    },
  );

  it("requires reauthentication when Google refuses the listing for insufficient permissions", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(Response.json({
      error: {
        code: 403,
        errors: [{ domain: "global", reason: "insufficientPermissions" }],
        message: "Insufficient Permission",
        status: "PERMISSION_DENIED",
      },
    }, { status: 403 }))));

    await expect(listUserCalendars("access-token")).rejects.toMatchObject({
      authRequired: true,
      status: 403,
    });
  });
});

const originalFetch = globalThis.fetch;

const calendarListBody = {
  items: [{ accessRole: "owner", id: "primary", summary: "Primary" }],
  kind: "calendar#calendarList",
};

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe("listUserCalendars abort support", () => {
  it("forwards the abort signal to every calendar list request", async () => {
    const controller = new AbortController();
    const seen: (AbortSignal | null)[] = [];

    globalThis.fetch = vi.fn((_url: unknown, init?: RequestInit) => {
      seen.push(init?.signal ?? null);
      return Promise.resolve(Response.json(calendarListBody));
    }) as unknown as typeof fetch;

    await listUserCalendars("token", { signal: controller.signal });

    expect(seen).toEqual([controller.signal]);
  });

  it("rejects when the caller aborts a request that never settles", async () => {
    const controller = new AbortController();

    globalThis.fetch = vi.fn((_url: unknown, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          "abort",
          () => reject(init.signal?.reason),
          { once: true },
        );
      })) as unknown as typeof fetch;

    const pending = listUserCalendars("token", { signal: controller.signal });
    const timeoutError = new Error("deadline exceeded");
    controller.abort(timeoutError);

    await expect(pending).rejects.toBe(timeoutError);
  });

  it("charges the rate limiter once for every page it requests", async () => {
    const pages = [
      { items: [calendarEntry({ id: "page-1" })], kind: "calendar#calendarList", nextPageToken: "next" },
      { items: [calendarEntry({ id: "page-2" })], kind: "calendar#calendarList" },
    ];
    const order: string[] = [];
    vi.stubGlobal("fetch", vi.fn(() => {
      order.push("fetch");
      return Promise.resolve(Response.json(pages.shift()));
    }));
    const rateLimiter = {
      acquire: vi.fn((_count: number) => {
        order.push("acquire");
        return Promise.resolve();
      }),
    };

    const calendars = await listUserCalendars("access-token", { rateLimiter });

    expect(calendars.map((calendar) => calendar.id)).toEqual(["page-1", "page-2"]);
    expect(order).toEqual(["acquire", "fetch", "acquire", "fetch"]);
    expect(rateLimiter.acquire.mock.calls.map(([count]) => count)).toEqual([1, 1]);
  });
});
