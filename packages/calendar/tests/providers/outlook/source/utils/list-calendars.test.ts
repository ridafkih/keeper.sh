import { afterEach, describe, expect, it, vi } from "vitest";
import { isOwnedCalendar, listUserCalendars } from "../../../../../src/providers/outlook/source/utils/list-calendars";

const originalFetch = globalThis.fetch;

const calendarListBody = {
  value: [{ canEdit: true, id: "calendar-1", name: "Calendar" }],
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
});

const mockCalendarListResponse = (
  calendars: { id: string; name: string; owner?: { name?: string; address?: string } }[],
): void => {
  const mockFetch = (): Promise<Response> => Promise.resolve(Response.json({ value: calendars }));
  mockFetch.preconnect = originalFetch.preconnect;
  globalThis.fetch = mockFetch;
};

describe("listUserCalendars", () => {
  it("returns all calendars when no owner email is given", async () => {
    mockCalendarListResponse([
      { id: "cal-own", name: "Own calendar", owner: { address: "me@example.com" } },
      { id: "cal-shared", name: "Colleague calendar", owner: { address: "colleague@example.com" } },
    ]);

    const calendars = await listUserCalendars("test-token");

    expect(calendars.map((entry) => entry.id)).toEqual(["cal-own", "cal-shared"]);
  });

  it("excludes calendars owned by a different mailbox when an owner email is given", async () => {
    mockCalendarListResponse([
      { id: "cal-own", name: "Own calendar", owner: { address: "me@example.com" } },
      { id: "cal-shared", name: "Colleague calendar", owner: { address: "colleague@example.com" } },
    ]);

    const calendars = await listUserCalendars("test-token", { ownerEmail: "me@example.com" });

    expect(calendars.map((entry) => entry.id)).toEqual(["cal-own"]);
  });

  it("compares owner emails case-insensitively", async () => {
    mockCalendarListResponse([
      { id: "cal-own", name: "Own calendar", owner: { address: "Me@Example.com" } },
    ]);

    const calendars = await listUserCalendars("test-token", { ownerEmail: "me@example.com" });

    expect(calendars.map((entry) => entry.id)).toEqual(["cal-own"]);
  });

  it("keeps calendars with no owner info at all when filtering by owner email", async () => {
    mockCalendarListResponse([
      { id: "cal-no-owner", name: "Default calendar" },
    ]);

    const calendars = await listUserCalendars("test-token", { ownerEmail: "me@example.com" });

    expect(calendars.map((entry) => entry.id)).toEqual(["cal-no-owner"]);
  });

  it("keeps a personal account's own calendars reported under its synthetic outlook.com owner", async () => {
    mockCalendarListResponse([
      { id: "cal-default", name: "Calendar", owner: { address: "outlook_00037FFE12345678@outlook.com" } },
      { id: "cal-birthdays", name: "Birthdays", owner: { address: "outlook_00037FFE12345678@outlook.com" } },
      { id: "cal-family", name: "Your Family", owner: { address: "YourFamily_1234@groups.outlook.com" } },
      { id: "cal-shared", name: "Friend calendar", owner: { address: "friend@example.com" } },
      { id: "cal-other-msa", name: "Other account", owner: { address: "outlook_00037FFE87654321@outlook.com" } },
    ]);

    const calendars = await listUserCalendars("test-token", {
      ownerEmail: "me@example.com",
      providerAccountId: "00037FFE12345678",
    });

    expect(calendars.map((entry) => entry.id)).toEqual(["cal-default", "cal-birthdays"]);
  });

  it("matches the synthetic owner address whatever the case of the provider account id", async () => {
    mockCalendarListResponse([
      { id: "cal-default", name: "Calendar", owner: { address: "outlook_00037FFE12345ABC@outlook.com" } },
    ]);

    const calendars = await listUserCalendars("test-token", {
      ownerEmail: "me@example.com",
      providerAccountId: "00037ffe12345abc",
    });

    expect(calendars.map((entry) => entry.id)).toEqual(["cal-default"]);
  });

  it("still keeps calendars owned by the stored email when a provider account id is given", async () => {
    mockCalendarListResponse([
      { id: "cal-own", name: "Own calendar", owner: { address: "me@example.com" } },
      { id: "cal-shared", name: "Colleague calendar", owner: { address: "colleague@example.com" } },
    ]);

    const calendars = await listUserCalendars("test-token", {
      ownerEmail: "me@example.com",
      providerAccountId: "2b1f6c0e-0000-4000-8000-000000000000",
    });

    expect(calendars.map((entry) => entry.id)).toEqual(["cal-own"]);
  });
});

const mockGraphResponse = (createResponse: () => Response): void => {
  const mockFetch = (): Promise<Response> => Promise.resolve(createResponse());
  mockFetch.preconnect = originalFetch.preconnect;
  globalThis.fetch = mockFetch;
};

const missingMailboxResponse = (): Response =>
  Response.json(
    {
      error: {
        code: "MailboxNotEnabledForRESTAPI",
        message: "The mailbox is either inactive, soft-deleted, or is hosted on-premise.",
      },
    },
    { status: 404 },
  );

const unavailableResponse = (): Response => new Response("upstream", { status: 503 });

describe("listUserCalendars on a Graph error", () => {
  it("keeps Graph's error code so a missing mailbox can be told apart from other failures", async () => {
    mockGraphResponse(missingMailboxResponse);

    await expect(listUserCalendars("token")).rejects.toMatchObject({
      providerErrorCode: "MailboxNotEnabledForRESTAPI",
      status: 404,
    });
  });

  it("still fails with the status when Graph sends no error body", async () => {
    mockGraphResponse(unavailableResponse);

    await expect(listUserCalendars("token")).rejects.toMatchObject({
      providerErrorCode: null,
      status: 503,
    });
  });
});

describe("isOwnedCalendar", () => {
  const identity = { ownerEmail: "me@example.com", providerAccountId: "00037FFE12345678" };

  it("owns calendars under the stored email or the synthetic outlook.com address", () => {
    expect(isOwnedCalendar({ id: "a", name: "A", owner: { address: "ME@example.com" } }, identity)).toBe(true);
    expect(isOwnedCalendar({ id: "b", name: "B", owner: { address: "outlook_00037ffe12345678@outlook.com" } }, identity)).toBe(true);
    expect(isOwnedCalendar({ id: "c", name: "C" }, identity)).toBe(true);
  });

  it("does not own group or other people's calendars", () => {
    expect(isOwnedCalendar({ id: "a", name: "A", owner: { address: "YourFamily_1234@groups.outlook.com" } }, identity)).toBe(false);
    expect(isOwnedCalendar({ id: "b", name: "B", owner: { address: "colleague@example.com" } }, identity)).toBe(false);
  });
});
