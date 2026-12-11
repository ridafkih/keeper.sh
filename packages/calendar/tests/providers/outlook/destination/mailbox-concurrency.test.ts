import { afterEach, describe, expect, it, vi } from "vitest";
import type { MaterializedSyncableEvent } from "../../../../src/core/types";
import type { RedisLeaseClient } from "../../../../src/core/utils/leased-semaphore";
import {
  createOutlookAccountSemaphore,
  createOutlookRequestLimiter,
} from "../../../../src/core/utils/redis-rate-limiter";
import type { RedisRateLimiter } from "../../../../src/core/utils/redis-rate-limiter";
import { createOutlookSyncProvider } from "../../../../src/providers/outlook/destination/provider";
import type { GraphSubRequest } from "./graph-batch-fixtures";

const MAILBOX_CONCURRENCY = 3;

const createLeaseStore = (): RedisLeaseClient => {
  const keys = new Map<string, string>();
  return {
    del: (...names: string[]) => {
      let removed = 0;
      for (const name of names) {
        if (keys.delete(name)) {
          removed += 1;
        }
      }
      return Promise.resolve(removed);
    },
    set: (name: string, value: string) => {
      if (keys.has(name)) {
        return Promise.resolve(null);
      }
      keys.set(name, value);
      return Promise.resolve("OK");
    },
  };
};

const createMailboxLimiter = (accountId: string): RedisRateLimiter => createOutlookRequestLimiter(
  createOutlookAccountSemaphore(createLeaseStore(), accountId),
  accountId,
);

const createEvent = (index: number): MaterializedSyncableEvent => ({
  calendarId: "source-calendar-id",
  calendarName: "Source",
  calendarUrl: null,
  endTime: new Date("2027-07-17T19:00:00.000Z"),
  id: `event-state-id-${index}`,
  sourceEventUid: `source-event-uid-${index}`,
  startTime: new Date("2027-07-17T18:00:00.000Z"),
  summary: `Meeting ${index}`,
});

const replyWithCreations = (requests: GraphSubRequest[]): Response => Response.json({
  responses: requests.map((request) => ({
    body: { iCalUId: `uid-${request.id}`, id: `remote-${request.id}` },
    headers: {},
    id: request.id,
    status: 201,
  })),
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Outlook destination writes share the mailbox concurrency budget", () => {
  it("never runs more sub-requests at once than the mailbox has free permits", async () => {
    const accountId = "account-sharing-with-import";
    const limiter = createMailboxLimiter(accountId);
    const importPermit = await limiter.acquirePermit?.();
    const batchSizes: number[] = [];
    vi.stubGlobal("fetch", vi.fn((_input: string | URL | Request, init?: RequestInit) => {
      const { requests } = JSON.parse(String(init?.body)) as { requests: GraphSubRequest[] };
      batchSizes.push(requests.length);
      return Promise.resolve(replyWithCreations(requests));
    }));

    const provider = createOutlookSyncProvider({
      accessToken: "token",
      accessTokenExpiresAt: new Date(Date.now() + 3_600_000),
      calendarId: "calendar",
      externalCalendarId: "external-calendar",
      mailboxLimiter: limiter,
      refreshToken: "refresh",
      userId: "user",
    });
    const results = await provider.pushEvents(Array.from({ length: 7 }, (_entry, index) => createEvent(index)));
    await importPermit?.release();

    expect(results.every((result) => result.success)).toBe(true);
    expect(batchSizes).toEqual([2, 2, 2, 1]);
    expect(Math.max(...batchSizes) + 1).toBeLessThanOrEqual(MAILBOX_CONCURRENCY);
  });

  it("hands the whole budget back once a write finishes", async () => {
    const limiter = createMailboxLimiter("account-released");
    vi.stubGlobal("fetch", vi.fn((_input: string | URL | Request, init?: RequestInit) => {
      const { requests } = JSON.parse(String(init?.body)) as { requests: GraphSubRequest[] };
      return Promise.resolve(replyWithCreations(requests));
    }));
    const provider = createOutlookSyncProvider({
      accessToken: "token",
      accessTokenExpiresAt: new Date(Date.now() + 3_600_000),
      calendarId: "calendar",
      externalCalendarId: "external-calendar",
      mailboxLimiter: limiter,
      refreshToken: "refresh",
      userId: "user",
    });

    await provider.pushEvents([createEvent(0), createEvent(1)]);
    const permits = await Promise.all(
      Array.from({ length: MAILBOX_CONCURRENCY }, () => limiter.tryAcquirePermit?.()),
    );

    expect(permits.every(Boolean)).toBe(true);
    expect(await limiter.tryAcquirePermit?.()).toBeNull();
    await Promise.all(permits.map((permit) => permit?.release()));
  });
});
