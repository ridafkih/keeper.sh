import { afterEach, describe, expect, it } from "vitest";
import { readProviderThrottle } from "../../../../../src/core/utils/provider-throttle";
import { fetchCalendarEvents } from "../../../../../src/providers/outlook/source/utils/fetch-events";
import { OutlookThrottledError } from "../../../../../src/providers/outlook/shared/throttle";

const originalFetch = globalThis.fetch;

const MAILBOX_CONCURRENCY_BODY = {
  error: {
    code: "ApplicationThrottled",
    message: "Application is over its MailboxConcurrency limit.",
  },
};

const throttledResponse = (retryAfter: string): Response =>
  Response.json(MAILBOX_CONCURRENCY_BODY, { headers: { "Retry-After": retryAfter }, status: 429 });

const emptyPage = (): Response => Response.json({
  "@odata.deltaLink": "https://graph.microsoft.com/v1.0/me/calendars/work/calendarView/delta?$deltatoken=next",
  value: [],
});

const queueResponses = (responses: Response[]): { requests: () => number } => {
  let requests = 0;
  globalThis.fetch = (() => {
    const response = responses[requests];
    requests += 1;
    if (!response) {
      throw new Error("Unexpected fetch invocation");
    }
    return Promise.resolve(response);
  }) as unknown as typeof fetch;
  return { requests: () => requests };
};

const readWorkCalendar = () => fetchCalendarEvents({
  accessToken: "token",
  calendarId: "work",
  timeMax: new Date("2027-01-01T00:00:00.000Z"),
  timeMin: new Date("2026-01-01T00:00:00.000Z"),
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("an Outlook read that Graph throttles", () => {
  it("waits out a short Retry-After and finishes the read", async () => {
    const queue = queueResponses([throttledResponse("0"), emptyPage()]);

    const result = await readWorkCalendar();

    expect(result.fullSyncRequired).toBe(false);
    expect(queue.requests()).toBe(2);
  });

  it("hands a long Retry-After to the scheduler instead of retrying early", async () => {
    const queue = queueResponses([throttledResponse("120")]);

    const rejection = await readWorkCalendar().catch((error: unknown) => error);

    expect(rejection).toBeInstanceOf(OutlookThrottledError);
    expect(readProviderThrottle(rejection)).toEqual({ retryAfterMs: 120_000 });
    expect(queue.requests()).toBe(1);
  });
});
