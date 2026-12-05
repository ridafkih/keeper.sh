import { DrizzleQueryError } from "drizzle-orm/errors";
import { beforeEach, describe, expect, it, vi } from "vitest";

interface WideEvent {
  fields: Record<string, unknown>;
  values: Record<string, unknown>;
}

interface IngestionCounts {
  eventsAdded: number;
  eventsRemoved: number;
}

interface BackoffRow {
  failureCount: number;
  nextAttemptAt: Date | null;
}

const emitted: WideEvent[] = [];
const updates: Record<string, unknown>[] = [];
let current: WideEvent = { fields: {}, values: {} };
let backoffRow: BackoffRow = { failureCount: 0, nextAttemptAt: null };

const SUCCESSFUL_INGEST = (): IngestionCounts => ({ eventsAdded: 1, eventsRemoved: 0 });
let ingestOutcome: () => IngestionCounts = SUCCESSFUL_INGEST;

vi.mock("@/utils/logging", () => ({
  context: (run: () => Promise<unknown>) => run(),
  widelog: {
    count: () => null,
    max: () => null,
    min: () => null,
    append: () => null,
    error: () => null,
    errorFields: (_error: unknown, fields: Record<string, unknown>) => {
      current.fields = { ...current.fields, ...fields };
    },
    flush: () => {
      emitted.push(current);
      current = { fields: {}, values: {} };
    },
    set: (key: string, value: unknown) => {
      current.values[key] = value;
    },
    time: {
      measure: <TResult>(_key: string, run: () => Promise<TResult>) => run(),
    },
  },
}));

vi.mock("@/env", () => ({
  default: {
    BLOCK_PRIVATE_RESOLUTION: false,
    ENCRYPTION_KEY: "0".repeat(64),
    WORKER_JOB_QUEUE_ENABLED: false,
  },
}));

vi.mock("@/utils/enqueue-destination-syncs", () => ({
  enqueueDestinationSyncsForUsers: () => Promise.resolve(null),
}));

const CALDAV_SOURCE = {
  accountId: "account-1",
  calendarId: "calendar-1",
  calendarUrl: "https://dav.example.com/cal/",
  encryptedPassword: "cipher",
  ingestFutureRange: "P90D",
  ingestHistoricRange: "P30D",
  ingestWindowRecordedAt: null,
  provider: "caldav",
  serverUrl: "https://dav.example.com/",
  userId: "user-1",
  username: "dav-user",
};

const resolveSourceRows = (projection: Record<string, unknown>): unknown[] => {
  const keys = new Set(Object.keys(projection));
  if (keys.has("oauthCredentialId")) {
    return [];
  }
  if (keys.has("encryptedPassword")) {
    return [CALDAV_SOURCE];
  }
  if (keys.has("syncFutureRange") && keys.has("syncHistoricRange")) {
    return [];
  }
  if (keys.has("treatFullDayTimedEventsAsAllDay")) {
    return [];
  }
  throw new Error(`unexpected select projection: ${[...keys].join(",")}`);
};

const resolveSelect = (projection: Record<string, unknown>): unknown[] => {
  const rows = resolveSourceRows(projection);
  if (!("failureCount" in projection)) {
    return rows;
  }
  return rows.map((row) => ({ ...(row as Record<string, unknown>), ...backoffRow }));
};

const createQuery = (resolve: () => unknown): unknown => {
  const chain: Record<string, unknown> = {};
  return new Proxy(chain, {
    get(_target, property) {
      if (property === "then") {
        return (onFulfilled: (value: unknown) => unknown, onRejected: (reason: unknown) => unknown) =>
          Promise.resolve().then(resolve).then(onFulfilled).catch(onRejected);
      }
      return () => createQuery(resolve);
    },
  });
};

const applyBackoffWrite = (values: Record<string, unknown>): void => {
  if (!("ingestFailureCount" in values)) {
    return;
  }
  backoffRow = {
    failureCount: Number(values.ingestFailureCount),
    nextAttemptAt: (values.ingestNextAttemptAt as Date | null) ?? null,
  };
};

const createUpdateQuery = (): unknown => {
  const chain: Record<string, unknown> = {};
  return new Proxy(chain, {
    get(_target, property) {
      if (property === "then") {
        return (onFulfilled: (value: unknown) => unknown) =>
          Promise.resolve().then(() => []).then(onFulfilled);
      }
      if (property === "set") {
        return (values: Record<string, unknown>) => {
          updates.push(values);
          applyBackoffWrite(values);
          return createUpdateQuery();
        };
      }
      return () => createUpdateQuery();
    },
  });
};

vi.mock("@/context", () => ({
  telemetryIdentifiers: { forUser: () => (identifier: string) => identifier },
  flushDrainRegistry: { register: (): null => null },
  database: {
    select: (projection: Record<string, unknown>) =>
      createQuery(() => resolveSelect(projection)),
    transaction: (work: (transaction: unknown) => Promise<unknown>) => work({}),
    update: () => createUpdateQuery(),
  },
  refreshLockRedis: {},
  refreshLockStore: {},
}));

vi.mock("@keeper.sh/sync", async (importOriginal) => ({
  ...await importOriginal<Record<string, unknown>>(),
  createSyncLock: () => ({
    acquire: () => Promise.resolve({
      acquired: true,
      handle: {
        isCurrent: () => Promise.resolve(true),
        release: () => Promise.resolve(null),
      },
    }),
  }),
}));

vi.mock("@keeper.sh/database", async (importOriginal) => ({
  ...await importOriginal<Record<string, unknown>>(),
  createDatabase: () => Promise.resolve({}),
  decryptPassword: () => "plaintext",
}));

vi.mock("@keeper.sh/calendar", async (importOriginal) => ({
  ...await importOriginal<Record<string, unknown>>(),
  ingestSource: () => Promise.resolve().then(ingestOutcome),
}));

const ingestSourcesModule = await import("../../src/ingest/ingest-sources");
const { resolveIngestScheduleDecision } = await import("@keeper.sh/calendar");
const runIngestPass = async () => {
  const { result } = await ingestSourcesModule.ingestSourceCalendars(["calendar-under-test"]);
  return result;
};

const postgresError = (
  message: string,
  fields: Record<string, unknown>,
): Error & Record<string, unknown> =>
  Object.assign(new Error(message), { name: "PostgresError" }, fields);

const wrapQuery = (cause: Error): DrizzleQueryError =>
  new DrizzleQueryError(
    "insert into \"event_states\" (\"id\") values ($1) on conflict do nothing",
    ["event-1"],
    cause,
  );

const closedPool = (): IngestionCounts => {
  throw wrapQuery(postgresError("Connection closed", {
    code: "ERR_POSTGRES_CONNECTION_CLOSED",
  }));
};

let scheduledFailureCount = 0;

const runTick = async (outcome: () => IngestionCounts): Promise<void> => {
  ingestOutcome = outcome;
  emitted.length = 0;
  updates.length = 0;
  const result = await Promise.resolve(runIngestPass()).catch(() => null);
  const [reported] = result?.outcomes ?? [];
  if (!reported) {
    throw new Error("the pass reported no outcome for the calendar");
  }
  scheduledFailureCount = resolveIngestScheduleDecision(reported.outcome, {
    failureCount: scheduledFailureCount,
    intervalMs: 60_000,
    jitterMs: 0,
  }).failureCount;
};

describe("caldav ingest backoff across a pool outage and its recovery", () => {
  beforeEach(() => {
    emitted.length = 0;
    updates.length = 0;
    current = { fields: {}, values: {} };
    backoffRow = { failureCount: 0, nextAttemptAt: null };
    scheduledFailureCount = 0;
  });

  it("raises the ingest failure count monotonically over a sustained outage", async () => {
    const counts: number[] = [];
    for (let tick = 0; tick < 4; tick += 1) {
      await runTick(closedPool);
      counts.push(scheduledFailureCount);
    }

    expect(counts).toEqual(counts.toSorted((left, right) => left - right));
    expect(new Set(counts).size).toBe(counts.length);
  });

  it("clears the backoff once the pool recovers instead of leaving the source parked", async () => {
    await runTick(closedPool);
    expect(scheduledFailureCount).toBeGreaterThan(0);

    await runTick(SUCCESSFUL_INGEST);

    expect(scheduledFailureCount).toBe(0);
  });

  it("does not re-arm the backoff on a second healthy tick", async () => {
    await runTick(closedPool);
    await runTick(SUCCESSFUL_INGEST);
    await runTick(SUCCESSFUL_INGEST);

    expect(updates.some((values) => "ingestFailureCount" in values)).toBe(false);
    expect(scheduledFailureCount).toBe(0);
  });

  it("never writes a re-authentication demand while only the pool is failing", async () => {
    for (let tick = 0; tick < 3; tick += 1) {
      await runTick(closedPool);
      expect(updates.some((values) => values.needsReauthentication === true)).toBe(false);
    }
  });

  it("labels every tick of the outage with the same database slug", async () => {
    const slugs: unknown[] = [];
    for (let tick = 0; tick < 3; tick += 1) {
      await runTick(closedPool);
      const event = emitted.find(({ values }) => values["operation.name"] === "ingest-source");
      slugs.push(event?.fields.slug);
    }

    expect(new Set(slugs)).toEqual(new Set(["db-connection-unavailable"]));
  });
});
