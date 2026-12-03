import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createGoogleSyncProvider } from "../../../../src/providers/google/destination/provider";
import { computeSyncOperations } from "../../../../src/core/sync/operations";
import { createSyncEventContentHash } from "../../../../src/core/events/content-hash";
import type { MaterializedSyncableEvent } from "../../../../src/core/types";
import type { RedisRateLimiter } from "../../../../src/core/utils/redis-rate-limiter";

const batchMocks = vi.hoisted(() => ({
  executeBatchChunked: vi.fn(),
}));

vi.mock("../../../../src/providers/google/shared/batch", () => ({
  executeBatchChunked: batchMocks.executeBatchChunked,
}));

const createProvider = (options: {
  rateLimiter?: RedisRateLimiter;
  signal?: AbortSignal;
} = {}) => createGoogleSyncProvider({
  accessToken: "test-token",
  refreshToken: "test-refresh",
  accessTokenExpiresAt: new Date(Date.now() + 3_600_000),
  externalCalendarId: "primary",
  calendarId: "cal-1",
  userId: "user-1",
  rateLimiter: options.rateLimiter,
  signal: options.signal,
});

const batchResponse = (statusCode: number, body: unknown) => ({
  body,
  headers: {},
  statusCode,
});

const WRITER_ACCESS_REFUSAL = {
  error: {
    code: 403,
    errors: [{
      domain: "calendar",
      message: "You need to have writer access to this calendar.",
      reason: "requiredAccessLevel",
    }],
    message: "You need to have writer access to this calendar.",
  },
};

const MEETING = {
  calendarId: "source-calendar",
  calendarName: "Source",
  calendarUrl: null,
  endTime: new Date("2026-03-15T10:00:00Z"),
  id: "event-state-id",
  sourceEventUid: "source-event-uid",
  startTime: new Date("2026-03-15T09:00:00Z"),
  summary: "Meeting",
};

describe("createGoogleSyncProvider", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("returns a provider with pushEvents, deleteEvents, and listRemoteEvents", () => {
    const provider = createProvider();

    expect(typeof provider.pushEvents).toBe("function");
    expect(typeof provider.deleteEvents).toBe("function");
    expect(typeof provider.listRemoteEvents).toBe("function");
  });

  it("checkpoints the iCalUID and Google event ID returned by import", async () => {
    batchMocks.executeBatchChunked.mockResolvedValueOnce([
      batchResponse(200, { id: "google-event-id" }),
    ]);

    const [result] = await createProvider().pushEvents([{
      calendarId: "source-calendar",
      calendarName: "Source",
      calendarUrl: null,
      endTime: new Date("2026-03-15T10:00:00Z"),
      id: "event-state-id",
      sourceEventUid: "source-event-uid",
      startTime: new Date("2026-03-15T09:00:00Z"),
      summary: "Meeting",
    }]);

    expect(result).toMatchObject({
      deleteId: "google-event-id",
      remoteId: expect.stringContaining("@keeper.sh"),
      success: true,
    });
  });

  it("reports a matching import echo as compared with no divergence", async () => {
    batchMocks.executeBatchChunked.mockResolvedValueOnce([
      batchResponse(200, {
        end: { dateTime: "2026-03-15T10:00:00Z" },
        id: "google-event-id",
        start: { dateTime: "2026-03-15T09:00:00Z" },
        summary: "Meeting",
      }),
    ]);

    const [result] = await createProvider().pushEvents([{
      calendarId: "source-calendar",
      calendarName: "Source",
      calendarUrl: null,
      endTime: new Date("2026-03-15T10:00:00Z"),
      id: "event-state-id",
      sourceEventUid: "source-event-uid",
      startTime: new Date("2026-03-15T09:00:00Z"),
      summary: "Meeting",
    }]);

    expect(result?.echo).toEqual({
      comparable: true,
      divergence: {
        allDay: false,
        description: false,
        end: false,
        lengths: {},
        location: false,
        start: false,
        summary: false,
      },
    });
  });

  it("names the fields the import echo rewrote", async () => {
    batchMocks.executeBatchChunked.mockResolvedValueOnce([
      batchResponse(200, {
        description: "sanitized description",
        end: { dateTime: "2026-03-15T10:00:00Z" },
        id: "google-event-id",
        start: { dateTime: "2026-03-15T09:30:00Z" },
        summary: "Meeting",
      }),
    ]);

    const [result] = await createProvider().pushEvents([{
      calendarId: "source-calendar",
      calendarName: "Source",
      calendarUrl: null,
      description: "original description",
      endTime: new Date("2026-03-15T10:00:00Z"),
      id: "event-state-id",
      sourceEventUid: "source-event-uid",
      startTime: new Date("2026-03-15T09:00:00Z"),
      summary: "Meeting",
    }]);

    expect(result?.echo).toEqual({
      comparable: true,
      divergence: {
        allDay: false,
        description: true,
        end: false,
        lengths: { description: { echo: 21, sent: 20 } },
        location: false,
        start: true,
        summary: false,
      },
    });
  });

  it("marks an echo without times as uncomparable instead of guessing", async () => {
    batchMocks.executeBatchChunked.mockResolvedValueOnce([
      batchResponse(200, { id: "google-event-id" }),
    ]);

    const [result] = await createProvider().pushEvents([{
      calendarId: "source-calendar",
      calendarName: "Source",
      calendarUrl: null,
      endTime: new Date("2026-03-15T10:00:00Z"),
      id: "event-state-id",
      sourceEventUid: "source-event-uid",
      startTime: new Date("2026-03-15T09:00:00Z"),
      summary: "Meeting",
    }]);

    expect(result?.success).toBe(true);
    expect(result?.echo).toEqual({ comparable: false, reason: "echo-times-missing" });
  });

  it("converges when import and listing use Google's two different identifiers", async () => {
    const event: MaterializedSyncableEvent = {
      calendarId: "source-calendar",
      calendarName: "Source",
      calendarUrl: null,
      endTime: new Date("2026-03-15T10:00:00Z"),
      id: "event-state-id",
      sourceEventUid: "source-event-uid",
      startTime: new Date("2026-03-15T09:00:00Z"),
      summary: "Meeting",
    };
    batchMocks.executeBatchChunked.mockResolvedValueOnce([
      batchResponse(200, { id: "google-event-id" }),
    ]);
    const provider = createProvider();
    const [pushResult] = await provider.pushEvents([event]);
    if (!pushResult?.success || !pushResult.remoteId || !pushResult.deleteId) {
      throw new Error("Expected a successful Google import");
    }
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(Response.json({
      items: [{
        end: { dateTime: event.endTime.toISOString() },
        iCalUID: pushResult.remoteId,
        id: pushResult.deleteId,
        start: { dateTime: event.startTime.toISOString() },
        summary: event.summary,
      }],
    }, { status: 200 }))));

    const remoteEvents = await provider.listRemoteEvents({
      timeMax: new Date("2099-01-01T00:00:00.000Z"),
      timeMin: new Date("2026-03-01T00:00:00.000Z"),
    });
    const mapping = {
      calendarId: "cal-1",
      deleteIdentifier: pushResult.deleteId,
      destinationEventUid: pushResult.remoteId,
      endTime: event.endTime,
      eventStateId: event.id,
      id: "mapping-id",
      sourceCalendarId: "source-cal-1",
      startTime: event.startTime,
      syncEventHash: createSyncEventContentHash(event),
      syncEventId: event.id,
    };

    const reconciliationScope = {
      authoritativeWindow: {
        timeMax: new Date("2100-01-01T00:00:00.000Z"),
        timeMin: new Date("2000-01-01T00:00:00.000Z"),
      },
      requestedWindow: {
        timeMax: new Date("2100-01-01T00:00:00.000Z"),
        timeMin: new Date("2000-01-01T00:00:00.000Z"),
      },
    };

    expect(computeSyncOperations([event], [mapping], remoteEvents, reconciliationScope)).toEqual({
      mappingUpdates: [],
      operations: [],
      staleReasonCounts: {
        localHashChanged: 0,
        occurrenceReassigned: 0,
        remoteAvailabilityChanged: 0,
        remoteContentChanged: 0,
        remoteContentAllDayChanged: 0,
        remoteContentDescriptionChanged: 0,
        remoteContentDescriptionLocalLengthTotal: 0,
        remoteContentDescriptionRemoteLengthTotal: 0,
        remoteContentLocationChanged: 0,
        remoteContentLocationLocalLengthTotal: 0,
        remoteContentLocationRemoteLengthTotal: 0,
        remoteContentSummaryChanged: 0,
        remoteContentSummaryLocalLengthTotal: 0,
        remoteContentSummaryRemoteLengthTotal: 0,
        remoteMissing: 0,
        remoteTimeChanged: 0,
      },
      staleMappingIds: [],
    });

    const legacyMapping = {
      ...mapping,
      deleteIdentifier: pushResult.remoteId,
      id: "legacy-mapping-id",
    };
    expect(computeSyncOperations(
      [event],
      [legacyMapping],
      remoteEvents,
      reconciliationScope,
    )).toEqual({
      mappingUpdates: [{
        deleteIdentifier: remoteEvents[0]?.deleteId,
        endTime: event.endTime,
        id: legacyMapping.id,
        startTime: event.startTime,
        syncEventHash: createSyncEventContentHash(event),
        syncEventId: event.id,
      }],
      operations: [],
      staleReasonCounts: {
        localHashChanged: 0,
        occurrenceReassigned: 0,
        remoteAvailabilityChanged: 0,
        remoteContentChanged: 0,
        remoteContentAllDayChanged: 0,
        remoteContentDescriptionChanged: 0,
        remoteContentDescriptionLocalLengthTotal: 0,
        remoteContentDescriptionRemoteLengthTotal: 0,
        remoteContentLocationChanged: 0,
        remoteContentLocationLocalLengthTotal: 0,
        remoteContentLocationRemoteLengthTotal: 0,
        remoteContentSummaryChanged: 0,
        remoteContentSummaryLocalLengthTotal: 0,
        remoteContentSummaryRemoteLengthTotal: 0,
        remoteMissing: 0,
        remoteTimeChanged: 0,
      },
      staleMappingIds: [],
    });
  });

  it("bounds every page by the horizon it was given", async () => {
    const timeMin = new Date("2026-07-10T00:00:00.000Z");
    const timeMax = new Date("2028-07-10T00:00:00.000Z");
    const farFutureStart = "2040-03-15T09:00:00.000Z";
    const farFutureEnd = "2040-03-15T10:00:00.000Z";
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({
        items: [{
          end: { dateTime: farFutureEnd },
          iCalUID: "canonical@keeper.sh",
          id: "canonical-id",
          start: { dateTime: farFutureStart },
        }, {
          end: { dateTime: farFutureEnd },
          iCalUID: "user-event@example.com",
          id: "user-event-id",
          start: { dateTime: farFutureStart },
        }],
        nextPageToken: "page-2",
      }))
      .mockResolvedValueOnce(Response.json({
        items: [{
          end: { dateTime: farFutureEnd },
          iCalUID: "duplicate@keeper.sh",
          id: "duplicate-id",
          start: { dateTime: farFutureStart },
        }],
      }));
    const acquire = vi.fn(() => Promise.resolve());
    vi.stubGlobal("fetch", fetchMock);

    const remoteEvents = await createProvider({ rateLimiter: { acquire } })
      .listRemoteEvents({ timeMax, timeMin });

    expect(remoteEvents.map((event) => event.deleteId)).toEqual([
      "canonical-id",
      "duplicate-id",
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const firstUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    const secondUrl = new URL(String(fetchMock.mock.calls[1]?.[0]));
    expect(firstUrl.searchParams.get("timeMin")).toBe(timeMin.toISOString());
    expect(secondUrl.searchParams.get("timeMin")).toBe(timeMin.toISOString());
    expect(firstUrl.searchParams.get("timeMax")).toBe(timeMax.toISOString());
    expect(secondUrl.searchParams.get("timeMax")).toBe(timeMax.toISOString());
    expect(secondUrl.searchParams.get("pageToken")).toBe("page-2");
    expect(acquire).toHaveBeenCalledTimes(2);
  });

  it("passes cancellation to the rate limiter before listing a page", async () => {
    const controller = new AbortController();
    const abortError = new Error("job deadline exceeded");
    const acquire = vi.fn((_count: number, signal?: AbortSignal) =>
      new Promise<void>((_resolve, reject) => {
        signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
      }));
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const pending = createProvider({
      rateLimiter: { acquire },
      signal: controller.signal,
    }).listRemoteEvents({ timeMax: new Date("2099-01-01T00:00:00.000Z"), timeMin: new Date("2026-07-10T00:00:00.000Z") });
    await vi.waitFor(() => {
      expect(acquire).toHaveBeenCalledWith(1, controller.signal);
    });
    controller.abort(abortError);

    await expect(pending).rejects.toBe(abortError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not checkpoint an import response without its Google event ID", async () => {
    batchMocks.executeBatchChunked.mockResolvedValueOnce([
      batchResponse(200, {}),
    ]);

    await expect(createProvider().pushEvents([{
      calendarId: "source-calendar",
      calendarName: "Source",
      calendarUrl: null,
      endTime: new Date("2026-03-15T10:00:00Z"),
      id: "event-state-id",
      sourceEventUid: "source-event-uid",
      startTime: new Date("2026-03-15T09:00:00Z"),
      summary: "Meeting",
    }])).resolves.toEqual([{
      error: "Google import response is missing the event ID",
      errorType: "GoogleBatchProtocolError",
      statusCode: 200,
      success: false,
    }]);
  });

  it("marks an import Google refused for missing writer access", async () => {
    batchMocks.executeBatchChunked.mockResolvedValueOnce([
      batchResponse(403, WRITER_ACCESS_REFUSAL),
    ]);

    const [result] = await createProvider().pushEvents([MEETING]);

    expect(result).toEqual({
      error: "You need to have writer access to this calendar.",
      errorType: "GoogleCalendarApiError",
      statusCode: 403,
      success: false,
      writeAccessDenied: true,
    });
  });

  it("does not mark an import rate limited with a 403 as missing writer access", async () => {
    batchMocks.executeBatchChunked.mockResolvedValueOnce([
      batchResponse(403, {
        error: { code: 403, errors: [{ reason: "rateLimitExceeded" }], message: "Rate Limit Exceeded" },
      }),
    ]);

    const [result] = await createProvider().pushEvents([MEETING]);

    expect(result).toEqual({
      error: "Rate Limit Exceeded",
      errorType: "GoogleCalendarApiError",
      statusCode: 403,
      success: false,
    });
  });

  it("marks a delete Google refused for missing writer access", async () => {
    batchMocks.executeBatchChunked
      .mockResolvedValueOnce([batchResponse(200, { items: [{ id: "google-event-id" }] })])
      .mockResolvedValueOnce([batchResponse(403, WRITER_ACCESS_REFUSAL)]);

    await expect(createProvider().deleteEvents(["keeper-event@keeper.sh"])).resolves.toEqual([{
      error: "You need to have writer access to this calendar.",
      errorType: "GoogleCalendarApiError",
      statusCode: 403,
      success: false,
      writeAccessDenied: true,
    }]);
  });

  it.each([{ items: [] }, {}])(
    "treats a valid empty lookup response as an already-absent event",
    async (body) => {
      batchMocks.executeBatchChunked.mockResolvedValueOnce([
        batchResponse(200, body),
      ]);

      await expect(createProvider().deleteEvents(["keeper-event@keeper.sh"])).resolves.toEqual([
        { success: true },
      ]);
      expect(batchMocks.executeBatchChunked).toHaveBeenCalledTimes(1);
    },
  );

  it("deletes the event ID returned by a valid lookup response", async () => {
    batchMocks.executeBatchChunked
      .mockResolvedValueOnce([batchResponse(200, { items: [{ id: "google-event-id" }] })])
      .mockResolvedValueOnce([batchResponse(204, null)]);

    await expect(createProvider().deleteEvents(["keeper-event@keeper.sh"])).resolves.toEqual([
      { success: true },
    ]);
    expect(batchMocks.executeBatchChunked).toHaveBeenCalledTimes(2);
    expect(batchMocks.executeBatchChunked.mock.calls[1]?.[0]).toEqual([
      {
        method: "DELETE",
        path: "/calendar/v3/calendars/primary/events/google-event-id",
      },
    ]);
  });

  it.each([401, 403, 404, 429, 503])(
    "retains the mapping when the lookup returns HTTP %i",
    async (statusCode) => {
      batchMocks.executeBatchChunked.mockResolvedValueOnce([
        batchResponse(statusCode, { error: { message: "lookup failed" } }),
      ]);

      await expect(createProvider().deleteEvents(["keeper-event@keeper.sh"])).resolves.toEqual([
        {
          error: "lookup failed",
          errorType: "GoogleCalendarApiError",
          statusCode,
          success: false,
        },
      ]);
      expect(batchMocks.executeBatchChunked).toHaveBeenCalledTimes(1);
    },
  );

  it("retains the mapping when a successful lookup has an invalid body", async () => {
    batchMocks.executeBatchChunked.mockResolvedValueOnce([
      batchResponse(200, { items: "not-an-array" }),
    ]);

    await expect(createProvider().deleteEvents(["keeper-event@keeper.sh"])).resolves.toEqual([
      {
        error: "Invalid Google event lookup response",
        errorType: "GoogleBatchProtocolError",
        statusCode: 200,
        success: false,
      },
    ]);
    expect(batchMocks.executeBatchChunked).toHaveBeenCalledTimes(1);
  });

  it("retains the mapping when the lookup batch response is missing", async () => {
    batchMocks.executeBatchChunked.mockResolvedValueOnce([]);

    await expect(createProvider().deleteEvents(["keeper-event@keeper.sh"])).resolves.toEqual([
      {
        error: "Missing batch response for Google event lookup",
        errorType: "GoogleBatchProtocolError",
        success: false,
      },
    ]);
    expect(batchMocks.executeBatchChunked).toHaveBeenCalledTimes(1);
  });

  it.each([404, 410])("treats HTTP %i from the actual delete as success", async (statusCode) => {
    batchMocks.executeBatchChunked
      .mockResolvedValueOnce([batchResponse(200, { items: [{ id: "google-event-id" }] })])
      .mockResolvedValueOnce([batchResponse(statusCode, { error: { message: "gone" } })]);

    await expect(createProvider().deleteEvents(["keeper-event@keeper.sh"])).resolves.toEqual([
      { success: true },
    ]);
    expect(batchMocks.executeBatchChunked).toHaveBeenCalledTimes(2);
  });

  it("retains the mapping when the lookup response is ambiguous", async () => {
    batchMocks.executeBatchChunked.mockResolvedValueOnce([
      batchResponse(200, { items: [{ id: "first" }, { id: "second" }] }),
    ]);

    await expect(createProvider().deleteEvents(["keeper-event@keeper.sh"])).resolves.toEqual([
      {
        error: "Google event lookup returned 2 matching events",
        errorType: "GoogleBatchProtocolError",
        statusCode: 200,
        success: false,
      },
    ]);
    expect(batchMocks.executeBatchChunked).toHaveBeenCalledTimes(1);
  });

  it("retains the mapping when the lookup match has no event ID", async () => {
    batchMocks.executeBatchChunked.mockResolvedValueOnce([
      batchResponse(200, { items: [{ summary: "No identifier" }] }),
    ]);

    await expect(createProvider().deleteEvents(["keeper-event@keeper.sh"])).resolves.toEqual([
      {
        error: "Google event lookup response is missing the event ID",
        errorType: "GoogleBatchProtocolError",
        statusCode: 200,
        success: false,
      },
    ]);
    expect(batchMocks.executeBatchChunked).toHaveBeenCalledTimes(1);
  });

  it("inserts out of office instead of importing it", async () => {
    batchMocks.executeBatchChunked.mockResolvedValueOnce([
      batchResponse(200, { id: "google-ooo-id" }),
    ]);

    const [result] = await createProvider().pushEvents([{
      ...MEETING,
      availability: "oof",
      summary: "Away",
    }]);

    expect(batchMocks.executeBatchChunked.mock.calls[0]?.[0]?.[0]).toMatchObject({
      method: "POST",
      path: "/calendar/v3/calendars/primary/events",
      body: expect.objectContaining({
        eventType: "outOfOffice",
        summary: "Away",
      }),
    });
    expect(batchMocks.executeBatchChunked.mock.calls[0]?.[0]?.[0]?.body?.iCalUID).toBeUndefined();
    expect(result).toMatchObject({ deleteId: "google-ooo-id", success: true });
  });

  it("updates an existing out-of-office event when insert conflicts", async () => {
    batchMocks.executeBatchChunked
      .mockResolvedValueOnce([batchResponse(409, { error: { message: "Conflict" } })])
      .mockResolvedValueOnce([batchResponse(200, { id: "google-ooo-id" })]);

    const [result] = await createProvider().pushEvents([{
      ...MEETING,
      availability: "oof",
      summary: "Private block",
    }]);

    expect(batchMocks.executeBatchChunked).toHaveBeenCalledTimes(2);
    expect(batchMocks.executeBatchChunked.mock.calls[1]?.[0]?.[0]).toMatchObject({
      method: "PUT",
      path: expect.stringMatching(/\/events\/[0-9a-f]{64}$/),
      body: expect.objectContaining({
        eventType: "outOfOffice",
        summary: "Private block",
      }),
    });
    expect(batchMocks.executeBatchChunked.mock.calls[1]?.[0]?.[0]?.body?.id).toBeUndefined();
    expect(result).toMatchObject({ deleteId: "google-ooo-id", success: true });
  });

  it("lists destination-local all-day out of office as exclusive UTC dates", async () => {
    const fetchMock = vi.fn((input: URL | Request | string) => {
      const href = String(input);
      if (href.includes("/events")) {
        return Promise.resolve(Response.json({
          items: [{
            end: { dateTime: "2026-08-31T23:59:59+02:00", timeZone: "Europe/Berlin" },
            eventType: "outOfOffice",
            extendedProperties: { private: { keeperEventUid: "ooo@keeper.sh" } },
            id: "google-ooo-id",
            start: { dateTime: "2026-08-22T00:00:00+02:00", timeZone: "Europe/Berlin" },
            summary: "Gamescom",
          }],
        }, { status: 200 }));
      }
      return Promise.resolve(Response.json({ timeZone: "Europe/Berlin" }, { status: 200 }));
    });
    vi.stubGlobal("fetch", fetchMock);

    const remoteEvents = await createProvider().listRemoteEvents({
      timeMax: new Date("2026-09-30T00:00:00.000Z"),
      timeMin: new Date("2026-08-01T00:00:00.000Z"),
    });

    expect(remoteEvents).toEqual([expect.objectContaining({
      editableAvailability: "oof",
      endTime: new Date("2026-09-01T00:00:00.000Z"),
      startTime: new Date("2026-08-22T00:00:00.000Z"),
      uid: "ooo@keeper.sh",
    })]);
  });
});
