import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  EventMapping,
  MaterializedSyncableEvent,
  PendingChanges,
  RemoteEvent,
} from "@keeper.sh/calendar";
import { createEditableEventContentHash, createSyncEventContentHash } from "@keeper.sh/calendar";
import type { createDryRun, DryRunHandle } from "../../../src/dry-run";
import { stableId } from "../support/destination-world";

type LoggedLine = Record<string, unknown>;

interface Faults {
  readonly deleteRejects?: boolean;
  readonly flushRejects?: boolean;
  readonly lockIsTaken?: boolean;
  readonly pushRefuses?: boolean;
  readonly pushRejects?: boolean;
  readonly sourcesChange?: boolean;
  readonly updateRefuses?: boolean;
}

interface Destination {
  readonly copies: Map<string, RemoteEvent>;
  readonly events: MaterializedSyncableEvent[];
  readonly faults: Faults;
  readonly journal: unknown[][];
  readonly mappings: Map<string, EventMapping>;
  readonly targeted: boolean;
  readonly userId: string;
  sourceReads: number;
}

interface Situation {
  readonly faults?: Faults;
  readonly targeted?: boolean;
}

const CANARY = "canary-51c9";
const NOW = new Date("2026-06-15T12:00:00.000Z");
const HOUR_MS = 3_600_000;
const DESTINATION_ID = stableId("destination calendar");
const SOURCE_ID = stableId("source calendar");
const OTHER_SOURCE_ID = stableId("other source calendar");
const ACCOUNT_ID = stableId("account");
const ENABLED = {
  ENCRYPTION_KEY: "0".repeat(64),
  SYNC_DRY_RUN_ENABLED: "true",
  SYNC_DRY_RUN_SAMPLE_RATE: "1",
};
const COVERAGE = {
  ingestFutureRange: "2_years",
  ingestHistoricRange: "1_month",
  ingestWindowEnd: new Date("2028-06-01T00:00:00.000Z"),
  ingestWindowRecordedAt: new Date("2026-06-15T06:00:00.000Z"),
  ingestWindowStart: new Date("2026-05-01T00:00:00.000Z"),
};

const files = vi.hoisted(() => ({ log: "" }));
const running = {
  destination: null as Destination | null,
  dryRun: null as DryRunHandle | null,
};

const destinationNow = (): Destination => {
  if (!running.destination) {
    throw new Error("no destination is set up");
  }
  return running.destination;
};

const note = (...entry: unknown[]): void => {
  destinationNow().journal.push(structuredClone(entry));
};

const copyStateOf = (event: MaterializedSyncableEvent) => ({
  editableAvailability: "busy" as const,
  editableContentHash: createEditableEventContentHash(event),
  endTime: event.endTime,
  startTime: event.startTime,
});

const eventNamed = (
  name: string,
  day: number,
  changes: Partial<MaterializedSyncableEvent> = {},
): MaterializedSyncableEvent => {
  const startTime = new Date(Date.UTC(2026, 6, day, 9));
  return {
    calendarId: SOURCE_ID,
    calendarName: `${CANARY} source`,
    calendarUrl: null,
    description: `${CANARY} description`,
    endTime: new Date(startTime.getTime() + HOUR_MS),
    eventStateId: stableId(`state ${name}`),
    id: stableId(`event ${name}`),
    location: `${CANARY} location`,
    sourceEventUid: `${CANARY}-${name}@source.example`,
    startTime,
    summary: `${CANARY} ${name}`,
    ...changes,
  };
};

const createDestination = (
  { faults = {}, targeted = false }: Situation,
  userId: string,
): Destination => {
  const copies = new Map<string, RemoteEvent>();
  const mappings = new Map<string, EventMapping>();
  const hold = (name: string, event: MaterializedSyncableEvent, isListed = true): void => {
    const deleteId = `${CANARY}-delete-${name}`;
    const uid = `${CANARY}-${name}@keeper.sh`;
    if (isListed) {
      copies.set(deleteId, {
        ...copyStateOf(event),
        deleteId,
        isKeeperEvent: true,
        supportedAvailabilities: ["busy", "free"],
        uid,
      });
    }
    const id = stableId(`mapping ${name}`);
    mappings.set(id, {
      calendarId: DESTINATION_ID,
      deleteIdentifier: deleteId,
      destinationEventUid: uid,
      endTime: event.endTime,
      eventStateId: event.eventStateId ?? null,
      id,
      remoteAvailability: "busy",
      remoteContentHash: createEditableEventContentHash(event),
      remoteEndTime: event.endTime,
      remoteStartTime: event.startTime,
      sourceCalendarId: event.calendarId,
      startTime: event.startTime,
      syncEventHash: createSyncEventContentHash(event),
      syncEventId: event.id,
    });
  };
  hold("steady", eventNamed("steady", 1));
  hold("edited", eventNamed("edited", 2));
  hold("removed", eventNamed("removed", 3));
  hold("lost", eventNamed("lost", 4), false);
  return {
    copies,
    events: [
      eventNamed("steady", 1),
      eventNamed("edited", 2, { summary: `${CANARY} edited again` }),
      eventNamed("lost", 4),
      eventNamed("new", 5),
    ],
    faults,
    journal: [],
    mappings,
    sourceReads: 0,
    targeted,
    userId,
  };
};

const refusal = {
  error: `${CANARY} refused by the provider`,
  errorType: "forbidden",
  statusCode: 403,
  success: false,
};

const rejection = (): Promise<never> =>
  Promise.reject(new TypeError(`${CANARY} connection lost`));

const createProvider = () => ({
  deleteEvents: (deleteIds: string[]) => {
    note("delete", deleteIds);
    const { copies, faults } = destinationNow();
    if (faults.deleteRejects) {
      return rejection();
    }
    return Promise.resolve(deleteIds.map((deleteId) => {
      copies.delete(deleteId);
      return { success: true };
    }));
  },
  ...(destinationNow().targeted && {
    getRemoteEventsByIds: (deleteIds: string[]) => {
      note("look up", deleteIds);
      return Promise.resolve(deleteIds.flatMap((id) => destinationNow().copies.get(id) ?? []));
    },
  }),
  listRemoteEvents: () => {
    note("list");
    return Promise.resolve([...destinationNow().copies.values()]);
  },
  pushEvents: (events: MaterializedSyncableEvent[]) => {
    note("push", events);
    const { faults } = destinationNow();
    if (faults.pushRejects) {
      return rejection();
    }
    return Promise.resolve(events.map((event) => {
      if (faults.pushRefuses) {
        return refusal;
      }
      return {
        deleteId: `${CANARY}-pushed-${event.id}`,
        remoteId: `${CANARY}-remote-${event.id}`,
        success: true,
      };
    }));
  },
  updateEvents: (updates: { deleteId: string; event: MaterializedSyncableEvent }[]) => {
    note("update", updates);
    const { copies, faults } = destinationNow();
    return Promise.resolve(updates.map(({ deleteId }) => {
      const copy = copies.get(deleteId);
      if (faults.updateRefuses || !copy) {
        return { ...refusal, statusCode: 404 };
      }
      return { deleteId, remoteId: copy.uid, success: true };
    }));
  },
});

const readMappedSources = (): string[] => {
  const destination = destinationNow();
  destination.sourceReads += 1;
  if (destination.faults.sourcesChange && destination.sourceReads > 2) {
    return [OTHER_SOURCE_ID];
  }
  return [SOURCE_ID];
};

const rowsFor = (columns: Record<string, unknown> = {}): unknown[] => {
  if ("syncFutureRange" in columns) {
    return [{
      ...COVERAGE,
      accountId: ACCOUNT_ID,
      calendarId: DESTINATION_ID,
      failureCount: 0,
      ingestWindowRecordedAt: null,
      nextAttemptAt: null,
      provider: "google",
      syncFutureRange: "12_months",
      syncHistoricRange: "1_month",
      userId: destinationNow().userId,
    }];
  }
  if ("ingestWindowStart" in columns) {
    return [{ id: SOURCE_ID, ...COVERAGE }];
  }
  if (Object.keys(columns).join(",") === "calendarId") {
    return [{ calendarId: DESTINATION_ID }];
  }
  return [];
};

const chainOf = (rows: unknown[]) => {
  const chain: Record<string, unknown> = {};
  for (const step of ["from", "innerJoin", "leftJoin", "limit", "orderBy", "where"]) {
    chain[step] = () => Object.assign(Promise.resolve(rows), chain);
  }
  return chain;
};

vi.mock("../../../src/env", () => ({ default: { ENCRYPTION_KEY: "0".repeat(64) } }));

vi.mock("../../../src/context", () => ({
  database: {
    execute: () => Promise.resolve([]),
    insert: () => ({
      values: (values: unknown) => {
        note("database insert", values);
        const returned = Object.assign(Promise.resolve([]), { returning: () => Promise.resolve([]) });
        return {
          onConflictDoNothing: () => returned,
          onConflictDoUpdate: () => returned,
        };
      },
    }),
    select: (columns?: Record<string, unknown>) => chainOf(rowsFor(columns)),
    update: () => ({
      set: (values: unknown) => ({
        where: () => {
          note("database update", values);
          return Object.assign(Promise.resolve([]), { returning: () => Promise.resolve([]) });
        },
      }),
    }),
  },
  refreshLockRedis: {
    eval: () => Promise.resolve(1),
    expire: () => Promise.resolve(1),
    get: () => Promise.resolve(null),
    incr: () => Promise.resolve(1),
  },
  refreshLockStore: {},
}));

vi.mock("../../../src/utils/logging", async () => {
  const { withLoggedText } = await import("@keeper.sh/otelemetry/tracing");
  const { widelog, widelogger } = await import("widelogger");
  files.log = join(mkdtempSync(join(tmpdir(), "keeper-beside-")), "wide.log");
  const { context, destroy } = widelogger({
    defaultEventName: "wide_event",
    service: "keeper-worker",
    transport: { options: { destination: files.log }, target: "pino/file" },
  });
  return { context, destroy, widelog: withLoggedText(widelog) };
});

vi.mock("../../../src/dry-run", async (importOriginal) => {
  const original = await importOriginal<{ createDryRun: typeof createDryRun }>();
  return {
    ...original,
    dryRun: { begin: (attempt: never) => running.dryRun?.begin(attempt) ?? null },
  };
});

vi.mock("@keeper.sh/broadcast", () => ({
  createBroadcastService: () => ({
    emit: (userId: string, eventName: string) => note("broadcast", userId, eventName),
  }),
}));

vi.mock("@keeper.sh/calendar", async (importOriginal) => {
  const original = await importOriginal<Record<string, unknown>>();
  return {
    ...original,
    createDatabaseFlush: () => (changes: PendingChanges) => {
      note("flush", changes);
      if (destinationNow().faults.flushRejects) {
        return rejection();
      }
      return Promise.resolve();
    },
    createGoogleUserRateLimiter: () => null,
    getEffectiveSourcesForDestination: () =>
      Promise.resolve(readMappedSources().map((sourceCalendarId) => ({
        sourceCalendarId,
        viaCalendarIds: [],
      }))),
    getEventMappingsForDestination: () => Promise.resolve([...destinationNow().mappings.values()]),
    getEventsForCalendarsWithDiagnostics: () => Promise.resolve({
      diagnostics: {
        candidateEventStateCount: destinationNow().events.length,
        emptyTimeRangeCount: 0,
        excludedBySyncPolicyCount: 0,
        invertedTimeRangeCount: 0,
        materializedEventCount: destinationNow().events.length,
        missingSourceEventUidCount: 0,
        outsideReconciliationWindowCount: 0,
        overBudgetSourceEventStateIds: [],
        overBudgetSourceEventUids: [],
        syncableEventCount: destinationNow().events.length,
      },
      events: [...destinationNow().events],
    }),
    withSourceIngestLocks: (
      database: unknown,
      _ids: string[],
      run: (database: unknown) => Promise<unknown>,
    ) => run(database),
  };
});

vi.mock("../../../../../packages/sync/src/resolve-provider", () => ({
  resolveSyncProvider: () => Promise.resolve(createProvider()),
}));

vi.mock("../../../../../packages/sync/src/sync-lock", () => ({
  createMappingMutationLockId: (userId: string) => `mapping:${userId}`,
  createSyncLock: () => ({
    acquire: () => {
      note("lock");
      if (destinationNow().faults.lockIsTaken) {
        return Promise.resolve({ acquired: false });
      }
      return Promise.resolve({
        acquired: true,
        handle: {
          isCurrent: () => Promise.resolve(true),
          release: () => {
            note("unlock");
            return Promise.resolve();
          },
        },
      });
    },
  }),
  SyncLockRenewalError: class SyncLockRenewalError extends Error {},
}));

const { context, widelog } = await import("../../../src/utils/logging");
const { processJob } = await import("../../../src/processor");
const { createDryRun: createConfiguredDryRun } = await import("../../../src/dry-run");

const flatten = (value: Record<string, unknown>, prefix = ""): LoggedLine =>
  Object.fromEntries(Object.entries(value).flatMap(([key, field]) => {
    if (typeof field === "object" && field !== null && !Array.isArray(field)) {
      return Object.entries(flatten(field as Record<string, unknown>, `${prefix}${key}.`));
    }
    return [[`${prefix}${key}`, field] as const];
  }));

const readLines = (): LoggedLine[] => {
  if (!existsSync(files.log)) {
    return [];
  }
  return readFileSync(files.log, "utf8")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => flatten(JSON.parse(line) as Record<string, unknown>));
};

const operationsNamed = (lines: readonly LoggedLine[], name: string): LoggedLine[] =>
  lines.filter((line) => line["operation.name"] === name);

const pause = (delayMs: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, delayMs);
  });

const linesUpTo = async (linesBefore: number, operationName: string): Promise<LoggedLine[]> => {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    const lines = readLines().slice(linesBefore);
    const end = lines.findIndex((line) => line["operation.name"] === operationName);
    if (end !== -1) {
      return lines.slice(0, end + 1);
    }
    await pause(20);
  }
  throw new Error(`no ${operationName} line was logged`);
};

const END_OF_RUN = "end-of-run";

const markEndOfRun = (): void => {
  context(() => {
    widelog.set("operation.name", END_OF_RUN);
    widelog.flush();
  });
};

let jobs = 0;

const runJob = async (situation: Situation, environment: Record<string, string>) => {
  const linesBefore = readLines().length;
  jobs += 1;
  const jobId = `job-${jobs}`;
  const userId = stableId(`user of ${jobId}`);
  running.destination = createDestination(situation, userId);
  running.dryRun = createConfiguredDryRun(environment);
  await running.dryRun.start({ get: () => Promise.resolve(null) });
  const progress: unknown[] = [];
  const settled = await Promise.allSettled([
    (processJob as unknown as (job: unknown) => Promise<unknown>)({
      data: { calendarId: DESTINATION_ID, correlationId: "correlation-1", plan: "pro", userId },
      id: jobId,
      name: "push-sync",
      processedOn: NOW.getTime(),
      timestamp: NOW.getTime(),
      updateProgress: (update: unknown) => {
        progress.push(structuredClone(update));
      },
    }),
  ]);
  const journalWhenJobEnded = structuredClone(destinationNow().journal);
  running.dryRun.jobSettled(jobId);
  if (Object.keys(environment).length > 0) {
    await linesUpTo(linesBefore, "sync-dry-run.summary");
  }
  const journalAfterDryRun = structuredClone(destinationNow().journal);
  running.dryRun.close();
  markEndOfRun();
  const linesAndMarker = await linesUpTo(linesBefore, END_OF_RUN);
  const lines = linesAndMarker.slice(0, -1);
  return { jobId, journalAfterDryRun, journalWhenJobEnded, lines, progress, settled, userId };
};

const VOLATILE_FIELD = /(?:^|[._])ms$|_ms_|^(?:time|instance_id|job\.id|sync\.run_id)$/;

const OBSERVER_FRAME = /\n +at \w+ \(\S+\/sync-engine\/run-observer\.ts:\d+:\d+\)/g;

const withoutObserverFrame = (value: unknown): unknown => {
  if (typeof value !== "string") {
    return value;
  }
  return value.replaceAll(OBSERVER_FRAME, "");
};

const steadyFieldsOf = (line: LoggedLine): LoggedLine =>
  Object.fromEntries(Object.entries(line)
    .filter(([name]) => !VOLATILE_FIELD.test(name))
    .map(([name, value]) => [name, withoutObserverFrame(value)]));

const forAnyUser = (value: unknown, userId: string): unknown =>
  JSON.parse(JSON.stringify(value).replaceAll(userId, "user"));

const liveLinesOf = (lines: readonly LoggedLine[]): LoggedLine[] =>
  lines.filter((line) => !String(line["operation.name"]).startsWith("sync-dry-run"));

const sampledLiveLineOf = (lines: readonly LoggedLine[]): LoggedLine => {
  const sampled = liveLinesOf(lines).filter((candidate) => "sync.run_id" in candidate);
  const line = sampled.at(0);
  if (!line || sampled.length > 1) {
    throw new Error("exactly one live line must carry the run id");
  }
  return line;
};

const situations: Record<string, Situation> = {
  "a delete the provider rejects": { faults: { deleteRejects: true } },
  "a flush that fails": { faults: { flushRejects: true } },
  "a lock that is taken": { faults: { lockIsTaken: true } },
  "a push the provider refuses": { faults: { pushRefuses: true } },
  "a push the provider rejects": { faults: { pushRejects: true } },
  "a run with every kind of change": {},
  "a targeted read": { targeted: true },
  "an update the provider refuses": { faults: { updateRefuses: true } },
  "sources that change during the read": { faults: { sourcesChange: true } },
};

beforeAll(() => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
});

beforeEach(() => {
  running.destination = null;
  running.dryRun = null;
});

afterAll(() => {
  vi.useRealTimers();
  rmSync(join(files.log, ".."), { force: true, recursive: true });
});

describe("a push job with the dry run on and off", () => {
  it.each(Object.entries(situations))("does and logs the same live work for %s", async (_name, situation) => {
    const off = await runJob(situation, {});
    const on = await runJob(situation, ENABLED);

    expect(forAnyUser(on.journalWhenJobEnded, on.userId))
      .toEqual(forAnyUser(off.journalWhenJobEnded, off.userId));
    expect(on.journalWhenJobEnded.map(([kind]) => kind)).toContain("lock");
    expect(on.journalAfterDryRun).toEqual(on.journalWhenJobEnded);
    expect(on.settled).toEqual(off.settled);
    expect(on.progress).toEqual(off.progress);
    expect(forAnyUser(liveLinesOf(on.lines).map((line) => steadyFieldsOf(line)), on.userId))
      .toEqual(forAnyUser(liveLinesOf(off.lines).map((line) => steadyFieldsOf(line)), off.userId));
    expect(off.lines).toEqual(liveLinesOf(off.lines));
    expect(off.lines.filter((line) => "sync.run_id" in line)).toEqual([]);
  }, 30_000);
});

describe("the logs of both engines for one run", () => {
  it("join on the run id and agree on what live did", async () => {
    const { jobId, lines } = await runJob({}, ENABLED);
    const live = sampledLiveLineOf(lines);
    const parts = operationsNamed(lines, "sync-dry-run.part");
    const summaries = operationsNamed(lines, "sync-dry-run.summary");
    const [summary] = summaries;

    expect(summaries).toHaveLength(1);
    expect(live["sync.run_id"]).toMatch(/^[0-9a-f-]{36}$/);
    expect([...parts, ...summaries].map((line) => line["sync.run_id"]))
      .toEqual(Array.from({ length: parts.length + 1 }, () => live["sync.run_id"]));
    expect(parts).toHaveLength(Number(summary?.["dry_run.parts_total"]));
    expect(summary).toMatchObject({
      "calendar.id": live["calendar.id"],
      "dry_run.complete": true,
      "dry_run.kit_plan_unaccounted": 0,
      "dry_run.live_plan_unaccounted": 0,
      "dry_run.live_reason_mismatch": 0,
      "dry_run.status": "compared",
      "dry_run.sum_ok": true,
      "job.id": jobId,
      "provider.name": live["provider.name"],
      "user.id": live["user.id"],
    });
    const countsOfLive = {
      "dry_run.counts.local_events": live["local_events.count"],
      "dry_run.counts.mappings": live["existing_mappings.count"],
      "dry_run.counts.remote_events": live["remote_events.count"],
      "dry_run.live.added": live["events.added"],
      "dry_run.live.outcome": live.outcome,
      "dry_run.live.removed": live["events.removed"],
    };
    expect(Object.values(countsOfLive).filter((value) => (value ?? null) === null)).toEqual([]);
    expect(summary).toMatchObject(countsOfLive);
  }, 30_000);

  it("shows both plans row by row and none of the calendar's text", async () => {
    const { lines } = await runJob({}, ENABLED);
    const rows = operationsNamed(lines, "sync-dry-run.part")
      .flatMap((part) => part["dry_run.rows"] as string[])
      .map((row) => JSON.parse(row) as Record<string, unknown>);
    const planned = Object.fromEntries(rows.map((row) => [row.ev, [row.lp, row.kp, row.x]]));

    expect(planned).toEqual({
      [stableId("event edited")]: ["write", "update", "same"],
      [stableId("event lost")]: ["write", "recreate", "same"],
      [stableId("event new")]: ["create", "create", "same"],
      [stableId("event removed")]: ["delete", "delete", "same"],
      [stableId("event steady")]: ["none", "none", "same"],
    });
    const dryRunLines = lines.filter((line) => String(line["operation.name"]).startsWith("sync-dry-run"));
    expect(JSON.stringify(dryRunLines)).not.toContain(CANARY);
  }, 30_000);

  it.each([
    ["a lock that is taken", "live_skipped", "lock_not_acquired"],
    ["sources that change during the read", "sources_changed", null],
  ])("still accounts for %s", async (name, status, detail) => {
    const { lines } = await runJob(situations[name] ?? {}, ENABLED);
    const live = sampledLiveLineOf(lines);
    const [summary] = operationsNamed(lines, "sync-dry-run.summary");

    expect(summary?.["dry_run.status"]).toBe(status);
    expect(summary?.["dry_run.status_detail"] ?? null).toBe(detail);
    expect(summary?.["sync.run_id"]).toBe(live["sync.run_id"]);
  }, 30_000);
});
