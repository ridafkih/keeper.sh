import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { captureSpans } from "@keeper.sh/otelemetry/testing";
import type { ReadableSpan } from "@keeper.sh/otelemetry/testing";

const syncCalendarMock = vi.fn();

vi.mock("@keeper.sh/calendar", async (importOriginal) => {
  const original = await importOriginal<Record<string, unknown>>();
  return {
    ...original,
    createDatabaseFlush: () => () => Promise.resolve(),
    createGoogleUserRateLimiter: () => null,
    getEventMappingsForDestination: () => Promise.resolve([]),
    getEventsForCalendarsWithDiagnostics: () => Promise.resolve({
      diagnostics: {
        candidateEventStateCount: 0,
        excludedBySyncPolicyCount: 0,
        excludedBySyncPolicyCountBySource: {},
        materializedEventCount: 0,
        missingSourceEventUidCount: 0,
        outsideReconciliationWindowCount: 0,
        overBudgetSourceEventStateIds: [],
        overBudgetSourceEventUids: [],
        syncableEventCount: 0,
      },
      events: [],
    }),
    getEffectiveSourcesForDestination: () => Promise.resolve([]),
    syncCalendar: (options: unknown) => syncCalendarMock(options),
    withSourceIngestLocks: (
      database: unknown,
      _ids: string[],
      run: (database: unknown) => Promise<unknown>,
    ) => run(database),
  };
});

vi.mock("../../src/resolve-provider", () => ({
  resolveSyncProvider: () => Promise.resolve({
    listRemoteEvents: () => Promise.resolve([{
      deleteId: "provider-delete-id",
      endTime: new Date("2027-03-15T10:00:00Z"),
      isKeeperEvent: false,
      startTime: new Date("2027-03-15T09:00:00Z"),
      uid: "native-invite-uid@example.com",
    }]),
  }),
}));

vi.mock("../../src/sync-lock", () => ({
  createMappingMutationLockId: (userId: string) => `mapping:${userId}`,
  createSyncLock: () => ({
    acquire: () => Promise.resolve({
      acquired: true,
      handle: { isCurrent: () => Promise.resolve(true), release: () => Promise.resolve() },
    }),
  }),
}));

vi.mock("../../src/telemetry/mapping-context", () => ({
  readMappedSources: () => Promise.resolve([{
    accountId: "account-work",
    calendarId: "source-work",
    directionPair: false,
    kind: "writable",
    mappingId: "mapping-work",
    provider: "outlook",
  }]),
}));

const { syncDestinationsForUser } = await import("../../src/sync-user");

const nextAttemptAt = new Date(Date.now() + 60 * 60 * 1000);

const createDatabase = (row: { failureCount: number; nextAttemptAt: Date | null }) => ({
  select: () => ({
    from: () => ({
      innerJoin: () => ({
        where: () => ({
          limit: () => Promise.resolve([{
            accountId: "account-personal",
            calendarId: "destination-personal",
            failureCount: row.failureCount,
            nextAttemptAt: row.nextAttemptAt,
            provider: "google",
            syncFutureRange: "12_months",
            syncHistoricRange: "1_month",
            userId: "user-1",
          }]),
        }),
      }),
      where: () => Promise.resolve([{ calendarId: "destination-personal" }]),
    }),
  }),
  update: () => ({ set: () => ({ where: () => Promise.resolve() }) }),
});

const runSync = (row: { failureCount: number; nextAttemptAt: Date | null }): Promise<ReadableSpan[]> =>
  captureSpans(() => syncDestinationsForUser("user-1", {
    database: createDatabase(row) as never,
    destinationCalendarId: "destination-personal",
    oauthConfig: {} as never,
    plan: "pro" as never,
    recordFirstSyncs: () => Promise.resolve([]),
    redis: {} as never,
    telemetryIdentifiers: { forUser: () => (identifier: string) => `hashed:${identifier.length}` },
  }));

beforeEach(() => {
  syncCalendarMock.mockImplementation(() => Promise.resolve({
    added: 1,
    addFailed: 0,
    conflictsResolved: 0,
    errors: [],
    removed: 0,
    removeFailed: 0,
    run: {
      staleReasonsBySource: new Map(),
      touchedMappingIds: new Set(),
      writes: [{
        destinationUid: "mirror-uid",
        echoDiffFields: [],
        mirrorOf: "event-state-1",
        operation: "create",
        sourceCalendarId: "source-work",
      }],
    },
    throttled: 0,
    writeAccessDenied: false,
  }));
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("destination sync spans", () => {
  it("wraps each destination attempt in a span with one child span per mapping", async () => {
    const spans = await runSync({ failureCount: 0, nextAttemptAt: null });
    const destination = spans.find((span) => span.name === "destination sync");
    const mapping = spans.find((span) => span.name === "mapping sync");

    expect(destination?.attributes).toMatchObject({
      "keeper.dest.calendar.id": "destination-personal",
      "keeper.read.events": 1,
      "keeper.read.scope": "window",
      "keeper.run.created": 1,
      "keeper.run.outcome": "ok",
      "keeper.user.id": "user-1",
    });
    expect(mapping?.parentSpanContext?.spanId).toBe(destination?.spanContext().spanId);
    expect(mapping?.attributes).toMatchObject({
      "keeper.calendar.failure_count": 0,
      "keeper.mapping.id": "mapping-work",
      "keeper.run.created": 1,
      "keeper.run.outcome": "ok",
    });
    expect(mapping?.events[0]?.attributes?.["keeper.write.uid_hash"]).toBe("hashed:10");
  });

  it("says when a destination was skipped because it is backing off", async () => {
    const spans = await runSync({ failureCount: 4, nextAttemptAt });
    const destination = spans.find((span) => span.name === "destination sync");

    expect(destination?.attributes).toMatchObject({
      "keeper.calendar.backoff_until": nextAttemptAt.toISOString(),
      "keeper.calendar.failure_count": 4,
      "keeper.run.outcome": "backed_off",
    });
    expect(spans.filter((span) => span.name === "mapping sync")).toEqual([]);
  });
});
