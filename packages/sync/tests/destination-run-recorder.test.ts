import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EventMapping, MaterializedSyncableEvent, SyncRunObserver } from "@keeper.sh/calendar";
import type {
  DestinationReadContext,
  DestinationRunFinish,
  DestinationRunRecorder,
} from "../src/destination-run-recorder";

const DESTINATION_ID = "destination-1";
const SOURCE_ID = "source-1";
const OTHER_SOURCE_ID = "source-2";
const USER_ID = "user-1";
const NOW = new Date("2026-01-01T00:00:00.000Z");
const INGEST_RECORDED_AT = new Date("2025-12-31T18:00:00.000Z");

const SOURCE_EVENT: MaterializedSyncableEvent = {
  calendarId: SOURCE_ID,
  calendarName: "Source",
  calendarUrl: null,
  endTime: new Date("2026-01-20T10:00:00.000Z"),
  eventStateId: "state-1",
  id: "state-1",
  sourceEventUid: "uid-1",
  startTime: new Date("2026-01-20T09:00:00.000Z"),
  summary: "Review",
};

const journal: string[] = [];
const world = {
  destinationExists: true,
  isEligible: true,
  isLockFree: true,
  isProviderResolved: true,
  pushFails: false,
  sourcesByRead: [[SOURCE_ID]] as string[][],
};
let sourceReads = 0;

const note = <Value>(entry: string, value: Value): Value => {
  journal.push(entry);
  return value;
};

vi.mock("@keeper.sh/calendar", async (importOriginal) => {
  const original = await importOriginal<Record<string, unknown>>();
  return {
    ...original,
    createDatabaseFlush: () => () => note("flush", Promise.resolve()),
    createGoogleUserRateLimiter: () => null,
    getEffectiveSourcesForDestination: () => {
      const sources = world.sourcesByRead[Math.min(sourceReads, world.sourcesByRead.length - 1)] ?? [];
      sourceReads += 1;
      return Promise.resolve(sources.map((sourceCalendarId) => ({ sourceCalendarId, viaCalendarIds: [] })));
    },
    getEventMappingsForDestination: (): Promise<EventMapping[]> => Promise.resolve([]),
    getEventsForCalendarsWithDiagnostics: () => Promise.resolve({
      diagnostics: {
        candidateEventStateCount: 1,
        emptyTimeRangeCount: 0,
        excludedBySyncPolicyCount: 0,
        invertedTimeRangeCount: 0,
        materializedEventCount: 1,
        missingSourceEventUidCount: 0,
        outsideReconciliationWindowCount: 0,
        overBudgetSourceEventStateIds: [],
        overBudgetSourceEventUids: [],
        syncableEventCount: 1,
      },
      events: [SOURCE_EVENT],
    }),
    getNativeOccurrenceIndex: () => Promise.resolve(new Map()),
    filterNativeDuplicateOccurrences: (events: MaterializedSyncableEvent[]) =>
      ({ events, suppressedCount: 0 }),
    withSourceIngestLocks: (
      database: unknown,
      _ids: string[],
      run: (database: unknown) => Promise<unknown>,
    ) => run(database),
  };
});

vi.mock("../src/resolve-provider", () => ({
  resolveSyncProvider: () => {
    if (!world.isProviderResolved) {
      return Promise.resolve(null);
    }
    return Promise.resolve({
      deleteEvents: () => Promise.resolve([]),
      listRemoteEvents: () => note("remote read", Promise.resolve([])),
      pushEvents: (events: MaterializedSyncableEvent[]) => {
        journal.push("push");
        if (world.pushFails) {
          return Promise.reject(new TypeError("provider refused"));
        }
        return Promise.resolve(events.map((event) => ({
          deleteId: `delete-${event.id}`,
          remoteId: `remote-${event.id}`,
          success: true,
        })));
      },
    });
  },
}));

vi.mock("../src/sync-lock", () => ({
  createMappingMutationLockId: (userId: string) => `mapping:${userId}`,
  createSyncLock: () => ({
    acquire: () => {
      journal.push("lock");
      if (!world.isLockFree) {
        return Promise.resolve({ acquired: false });
      }
      return Promise.resolve({
        acquired: true,
        handle: {
          isCurrent: () => Promise.resolve(true),
          release: () => note("unlock", Promise.resolve()),
        },
      });
    },
  }),
}));

const { syncDestinationsForUser } = await import("../src/sync-user");

const COVERAGE = {
  ingestFutureRange: "2_years",
  ingestHistoricRange: "1_month",
  ingestWindowEnd: new Date("2027-06-01T00:00:00.000Z"),
  ingestWindowRecordedAt: INGEST_RECORDED_AT,
  ingestWindowStart: new Date("2025-11-01T00:00:00.000Z"),
};

const nextAttemptAt = (): Date | null => {
  if (world.isEligible) {
    return null;
  }
  return new Date(NOW.getTime() + 60_000);
};

const rowsFor = (columns: Record<string, unknown>): unknown[] => {
  if ("syncFutureRange" in columns) {
    return [{
      ...COVERAGE,
      accountId: "account-1",
      calendarId: DESTINATION_ID,
      failureCount: 0,
      nextAttemptAt: nextAttemptAt(),
      provider: "google",
      syncFutureRange: "12_months",
      syncHistoricRange: "1_month",
      userId: USER_ID,
    }];
  }
  if ("ingestWindowStart" in columns) {
    return [{ id: SOURCE_ID, ...COVERAGE }];
  }
  if (!world.destinationExists) {
    return [];
  }
  return [{ calendarId: DESTINATION_ID }];
};

const createDatabase = () => ({
  select: (columns: Record<string, unknown>) => {
    const chain = {
      from: () => chain,
      innerJoin: () => chain,
      where: () => {
        const rows = rowsFor(columns);
        return Object.assign(Promise.resolve(rows), { limit: () => Promise.resolve(rows) });
      },
    };
    return chain;
  },
  update: () => ({ set: () => ({ where: () => note("backoff write", Promise.resolve()) }) }),
});

const RECORDER_ENTRY = "recorder ";

const createJournalingRecorder = () => {
  const reads: DestinationReadContext[] = [];
  const finishes: DestinationRunFinish[] = [];
  const tell = (entry: string): void => {
    journal.push(`${RECORDER_ENTRY}${entry}`);
  };
  const recorder: DestinationRunRecorder = {
    begin: () => {
      tell("begin");
      return {
        runId: "run-1",
        syncObserver: {
          decided: () => tell("decided"),
          recorded: () => tell("recorded"),
          wrote: () => tell("wrote"),
        },
        skipped: (reason) => tell(`skipped ${reason}`),
        read: (context) => {
          reads.push(context);
          tell("read");
        },
        finished: (finish) => {
          finishes.push(finish);
          tell("finished");
        },
        released: () => tell("released"),
      };
    },
  };
  return { finishes, reads, recorder };
};

const runAttempt = async (destinationRunRecorder?: DestinationRunRecorder) => {
  journal.length = 0;
  sourceReads = 0;
  const callbacks = {
    onCalendarComplete: vi.fn(() => note("complete", null)),
    onCalendarError: vi.fn(() => note("error", null)),
    onCalendarSkipped: vi.fn(() => note("skipped", null)),
    onProgress: vi.fn(),
    onSyncEvent: vi.fn(),
  };
  const result = await syncDestinationsForUser(USER_ID, {
    database: createDatabase() as never,
    destinationCalendarId: DESTINATION_ID,
    destinationRunRecorder,
    oauthConfig: {} as never,
    plan: "pro" as never,
    recordFirstSyncs: () => Promise.resolve([]),
    redis: {} as never,
  }, callbacks);
  return {
    callbacks: Object.values(callbacks).map((callback) => callback.mock.calls),
    liveJournal: journal.filter((entry) => !entry.startsWith(RECORDER_ENTRY)),
    result,
  };
};

const withoutDurations = (value: unknown): unknown =>
  JSON.parse(JSON.stringify(value, (key, field: unknown) => {
    if (key.endsWith("duration_ms") || key === "durationMs") {
      return null;
    }
    return field;
  }));

const recorderEntries = (): string[] =>
  journal
    .filter((entry) => entry.startsWith(RECORDER_ENTRY))
    .map((entry) => entry.slice(RECORDER_ENTRY.length));

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  Object.assign(world, {
    destinationExists: true,
    isEligible: true,
    isLockFree: true,
    isProviderResolved: true,
    pushFails: false,
    sourcesByRead: [[SOURCE_ID]],
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("what a destination run tells its recorder", () => {
  it("begins before the lock and is released only after the lock is", async () => {
    const { finishes, recorder } = createJournalingRecorder();
    const { result } = await runAttempt(recorder);

    expect(result.added).toBe(1);
    expect(recorderEntries()).toEqual([
      "begin", "read", "decided", "wrote", "recorded", "finished", "released",
    ]);
    expect(journal.indexOf("recorder begin")).toBeLessThan(journal.indexOf("lock"));
    expect(journal.indexOf("recorder released")).toBeGreaterThan(journal.indexOf("unlock"));
    expect(finishes).toEqual([
      expect.objectContaining({ errorName: null, superseded: false }),
    ]);
    expect(finishes[0]?.syncEvent?.["calendar.id"]).toBe(DESTINATION_ID);
  });

  it("describes the read each plan was made from", async () => {
    const { reads, recorder } = createJournalingRecorder();
    await runAttempt(recorder);

    expect(reads).toHaveLength(1);
    const [read] = reads;
    expect(read?.destination).toEqual({
      accountId: "account-1",
      calendarId: DESTINATION_ID,
      provider: "google",
      userId: USER_ID,
    });
    expect(read?.sources).toEqual([
      { recordedAt: INGEST_RECORDED_AT, sourceCalendarId: SOURCE_ID, window: read?.authoritativeWindow },
    ]);
    expect(read?.authoritativeWindow).not.toBeNull();
    expect(read?.authoritativeMappingIds).toBeNull();
    expect(read?.sourceCalendarsChangedDuringRead).toBe(false);
    expect(read?.localReadAt).toEqual(NOW);
  });

  it("lists a source without coverage as having no window", async () => {
    world.sourcesByRead = [[SOURCE_ID, OTHER_SOURCE_ID]];
    const { reads, recorder } = createJournalingRecorder();
    await runAttempt(recorder);

    expect(reads[0]?.sources[1]).toEqual({
      recordedAt: null,
      sourceCalendarId: OTHER_SOURCE_ID,
      window: null,
    });
  });

  it("says when the sources changed under the read and no plan was made", async () => {
    world.sourcesByRead = [[SOURCE_ID], [SOURCE_ID], [OTHER_SOURCE_ID]];
    const { finishes, reads, recorder } = createJournalingRecorder();
    await runAttempt(recorder);

    expect(reads[0]?.sourceCalendarsChangedDuringRead).toBe(true);
    expect(finishes[0]?.superseded).toBe(true);
    expect(recorderEntries()).toEqual(["begin", "read", "finished", "released"]);
  });

  it("names the error class of a run that threw and still releases", async () => {
    world.pushFails = true;
    const { finishes, recorder } = createJournalingRecorder();
    await runAttempt(recorder);

    expect(finishes.at(-1)?.errorName).toBe("TypeError");
    expect(JSON.stringify(finishes)).not.toContain("NonError");
    expect(recorderEntries().at(-1)).toBe("released");
  });

  it.each([
    ["destination_not_pushable", { destinationExists: false }],
    ["lock_not_acquired", { isLockFree: false }],
    ["destination_ineligible", { isEligible: false }],
    ["provider_unresolved", { isProviderResolved: false }],
  ])("reports the skip %s and then releases", async (reason, change) => {
    Object.assign(world, change);
    const { recorder } = createJournalingRecorder();
    await runAttempt(recorder);

    expect(recorderEntries()).toEqual(["begin", `skipped ${reason}`, "released"]);
  });
});

const refuse = (): never => {
  throw new Error("recorder failed");
};

describe("a recorder can never change the live run", () => {
  const quietObserver: SyncRunObserver = {
    decided: () => null,
    recorded: () => null,
    wrote: () => null,
  };
  const quietCapture = {
    finished: () => null,
    read: () => null,
    released: () => null,
    runId: "run-1",
    skipped: () => null,
    syncObserver: quietObserver,
  };
  const recorders: Record<string, DestinationRunRecorder> = {
    begin: { begin: refuse },
    nothing: { begin: () => null },
    ...Object.fromEntries(
      ["skipped", "read", "finished", "released"].map((method) => [
        method,
        { begin: () => ({ ...quietCapture, [method]: refuse }) },
      ]),
    ),
    ...Object.fromEntries(
      ["decided", "wrote", "recorded"].map((method) => [
        method,
        {
          begin: () => ({
            ...quietCapture,
            syncObserver: { ...quietObserver, [method]: refuse },
          }),
        },
      ]),
    ),
  };
  const worlds: Record<string, Partial<typeof world>> = {
    "a normal run": {},
    "a refused write": { pushFails: true },
    "a skipped run": { isLockFree: false },
    "an unresolved provider": { isProviderResolved: false },
    "changed sources": { sourcesByRead: [[SOURCE_ID], [SOURCE_ID], [OTHER_SOURCE_ID]] },
  };
  const cases = Object.keys(worlds).flatMap((situation) =>
    Object.keys(recorders).map((site) => [site, situation] as const));

  it.each(cases)("throwing in %s changes nothing about %s", async (site, situation) => {
    Object.assign(world, worlds[situation]);
    const alone = await runAttempt();
    const watched = await runAttempt(recorders[site]);

    expect(watched.liveJournal).toEqual(alone.liveJournal);
    expect(withoutDurations(watched.result)).toEqual(withoutDurations(alone.result));
    expect(withoutDurations(watched.callbacks)).toEqual(withoutDurations(alone.callbacks));
  });
});
