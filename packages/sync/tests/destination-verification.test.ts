import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const syncCalendarMock = vi.fn();
const listRemoteEventsMock = vi.fn(() => Promise.resolve([]));
const resolveSyncProviderMock = vi.fn();
const handleIsCurrentMock = vi.fn(() => Promise.resolve(true));
const acquireMock = vi.fn();
const getEventMappingsMock = vi.fn(() => Promise.resolve<unknown[]>([]));

vi.mock("@keeper.sh/calendar", async (importOriginal) => {
  const original = await importOriginal<Record<string, unknown>>();
  return {
    ...original,
    createDatabaseFlush: () => () => Promise.resolve(),
    createGoogleUserRateLimiter: () => null,
    getEventMappingsForDestination: () => getEventMappingsMock(),
    getEventsForCalendarsWithDiagnostics: () => Promise.resolve({
      diagnostics: {
        candidateEventStateCount: 0,
        excludedBySyncPolicyCount: 0,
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

vi.mock("../src/resolve-provider", () => ({
  resolveSyncProvider: (options: unknown) => resolveSyncProviderMock(options),
}));

vi.mock("../src/sync-lock", () => ({
  createMappingMutationLockId: (userId: string) => `mapping:${userId}`,
  createSyncLock: () => ({
    acquire: (calendarId: string, signal: unknown, lockId: string) =>
      acquireMock(calendarId, signal, lockId),
  }),
}));

const { syncDestinationsForUser } = await import("../src/sync-user");
const { fingerprintDestinationState } = await import("../src/destination-verification");

const USER_ID = "user-1";
const CALENDAR_ID = "destination-1";

const attemptRow = {
  accountId: "account-1",
  calendarId: CALENDAR_ID,
  failureCount: 0,
  nextAttemptAt: null,
  provider: "google",
  syncFutureRange: "12_months",
  syncHistoricRange: "1_month",
  userId: USER_ID,
};

const database = {
  select: () => ({
    from: () => ({
      innerJoin: () => ({
        where: () => ({ limit: () => Promise.resolve([attemptRow]) }),
      }),
      where: () => Promise.resolve([{ calendarId: CALENDAR_ID }]),
    }),
  }),
  update: () => ({ set: () => ({ where: () => Promise.resolve() }) }),
};

const createMemoryStore = () => {
  const entries = new Map<string, string>();
  return {
    entries,
    read: (calendarId: string) => Promise.resolve(entries.get(calendarId) ?? null),
    write: (calendarId: string, fingerprint: string) => {
      entries.set(calendarId, fingerprint);
      return Promise.resolve();
    },
  };
};

const config = (destinationVerification?: ReturnType<typeof createMemoryStore>) => ({
  destinationCalendarId: CALENDAR_ID,
  database: database as never,
  redis: {} as never,
  oauthConfig: {} as never,
  recordFirstSyncs: () => Promise.resolve([]),
  plan: "pro" as never,
  destinationVerification,
});

const completeWithOutcome = (outcome: string) => {
  syncCalendarMock.mockImplementation(async (options: {
    isCurrent: () => Promise<boolean>;
    onSyncEvent: (event: Record<string, unknown>) => void;
  }) => {
    await options.isCurrent();
    options.onSyncEvent({ outcome });
    return ({
      added: 0,
      addFailed: 0,
      conflictsResolved: 0,
      errors: [],
      removed: 0,
      removeFailed: 0,
      throttled: 0,
      writeAccessDenied: false,
    });
  });
};

const mapping = (id: string) => ({
  calendarId: CALENDAR_ID,
  deleteIdentifier: `delete-${id}`,
  destinationEventUid: `uid-${id}`,
  endTime: new Date("2026-03-09T01:00:00.000Z"),
  eventStateId: `state-${id}`,
  id,
  sourceCalendarId: "source-1",
  startTime: new Date("2026-03-09T00:00:00.000Z"),
  syncEventHash: "hash",
  syncEventId: `state-${id}`,
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-03-08T00:30:00.000Z"));
  getEventMappingsMock.mockImplementation(() => Promise.resolve([mapping("a"), mapping("b")]));
  acquireMock.mockImplementation(() => Promise.resolve({
    acquired: true,
    handle: { isCurrent: handleIsCurrentMock, release: () => Promise.resolve() },
  }));
  resolveSyncProviderMock.mockImplementation(() => Promise.resolve({
    listRemoteEvents: listRemoteEventsMock,
  }));
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("a destination verified in sync is not re-read while its local state holds", () => {
  it("skips the remote read once a reconcile found the unchanged state in sync", async () => {
    const store = createMemoryStore();
    completeWithOutcome("in-sync");
    const onCalendarSkipped = vi.fn();

    await syncDestinationsForUser(USER_ID, config(store), { onCalendarSkipped });
    await syncDestinationsForUser(USER_ID, config(store), { onCalendarSkipped });

    expect(listRemoteEventsMock).toHaveBeenCalledTimes(1);
    expect(syncCalendarMock).toHaveBeenCalledTimes(1);
    expect(onCalendarSkipped).toHaveBeenCalledWith(expect.objectContaining({
      calendarId: CALENDAR_ID,
      reason: "destination_verified_unchanged",
    }));
  });

  it("reads the remote again when the local mappings changed", async () => {
    const store = createMemoryStore();
    completeWithOutcome("in-sync");

    await syncDestinationsForUser(USER_ID, config(store));
    getEventMappingsMock.mockImplementation(() => Promise.resolve([mapping("a")]));
    await syncDestinationsForUser(USER_ID, config(store));

    expect(listRemoteEventsMock).toHaveBeenCalledTimes(2);
    expect(syncCalendarMock).toHaveBeenCalledTimes(2);
  });

  it("does not trust a run that had to change the destination", async () => {
    const store = createMemoryStore();
    completeWithOutcome("success");

    await syncDestinationsForUser(USER_ID, config(store));
    await syncDestinationsForUser(USER_ID, config(store));

    expect(store.entries.size).toBe(0);
    expect(listRemoteEventsMock).toHaveBeenCalledTimes(2);
  });

  it("does not trust a superseded run", async () => {
    const store = createMemoryStore();
    completeWithOutcome("in-sync");

    await syncDestinationsForUser(USER_ID, { ...config(store), deadlineMs: 1 });

    expect(store.entries.size).toBe(0);
  });

  it("always reads the remote without a verification store", async () => {
    completeWithOutcome("in-sync");

    await syncDestinationsForUser(USER_ID, config());
    await syncDestinationsForUser(USER_ID, config());

    expect(listRemoteEventsMock).toHaveBeenCalledTimes(2);
  });
});

describe("fingerprintDestinationState", () => {
  const window = {
    timeMax: new Date("2027-03-08T00:00:00.000Z"),
    timeMin: new Date("2026-02-08T00:00:00.000Z"),
  };

  it("ignores the order rows were read in", () => {
    const first = fingerprintDestinationState({
      authoritativeWindow: window,
      existingMappings: [mapping("a"), mapping("b")] as never,
      localEvents: [],
      requestedWindow: window,
      sourceCalendarIds: ["source-1", "source-2"],
    });
    const second = fingerprintDestinationState({
      authoritativeWindow: window,
      existingMappings: [mapping("b"), mapping("a")] as never,
      localEvents: [],
      requestedWindow: window,
      sourceCalendarIds: ["source-2", "source-1"],
    });

    expect(first).toBe(second);
  });

  it("changes when the requested window moves", () => {
    const base = {
      authoritativeWindow: window,
      existingMappings: [],
      localEvents: [],
      sourceCalendarIds: [],
    };
    const moved = { ...window, timeMax: new Date("2027-03-09T00:00:00.000Z") };

    expect(fingerprintDestinationState({ ...base, requestedWindow: window }))
      .not.toBe(fingerprintDestinationState({ ...base, requestedWindow: moved }));
  });
});
