import type { SyncRunDecision } from "@keeper.sh/calendar";
import type { DestinationReadContext, DestinationRunCapture } from "@keeper.sh/sync";
import type { DryRunWork, KitRun, LogFields, MappedRun } from "../../../src/dry-run/contract";
import { createDryRunRuntime } from "../../../src/dry-run/runtime";
import type { DryRunEngine } from "../../../src/dry-run/runtime/engine-contract";
import type { DryRunLimits } from "../../../src/dry-run/runtime/limits";
import { DRY_RUN_LIMITS } from "../../../src/dry-run/runtime/limits";
import { OFF_SWITCH_KEY } from "../../../src/dry-run/runtime/off-switch";
import type { DryRunSettings } from "../../../src/dry-run/settings";
import { createFakeClock } from "./fake-clock";

const USER_ID = "user-1";

const MAPPED = { rows: [] } as unknown as MappedRun;
const PLANNED = { kind: "planned", catalog: {} } as unknown as KitRun;

const finishedWork = function* finishedWork<Result>(result: Result): DryRunWork<Result> {
  yield;
  return result;
};

const statusOf = (line: LogFields): unknown => line["dry_run.status"];

const createHarness = (overrides: {
  readonly engine?: Partial<DryRunEngine>;
  readonly limits?: Partial<DryRunLimits>;
  readonly loadEngine?: () => Promise<DryRunEngine>;
  readonly settings?: Partial<DryRunSettings>;
} = {}) => {
  const time = createFakeClock();
  const lines: LogFields[] = [];
  const lineTimes: number[] = [];
  const memory = { isUnreadable: false, residentBytes: 0 };
  const redis = {
    reads: 0,
    answer: (): Promise<string | null> => Promise.resolve(null),
    get: (key: string): Promise<string | null> => {
      if (key !== OFF_SWITCH_KEY) {
        throw new Error(`unexpected key ${key}`);
      }
      redis.reads += 1;
      return redis.answer();
    },
  };
  let runs = 0;

  const engine: DryRunEngine = {
    composeLiveOnlyRecord: ({ capture, detail, status }) => finishedWork({
      parts: [{ "operation.name": "sync-dry-run.part", "sync.run_id": capture.runId }],
      summary: {
        "dry_run.status": status,
        "dry_run.status_detail": detail ?? "",
        "sync.run_id": capture.runId,
      },
    }),
    composeRunRecord: ({ capture }) => finishedWork({
      parts: [{ "operation.name": "sync-dry-run.part", "sync.run_id": capture.runId }],
      summary: { "dry_run.status": "compared", "sync.run_id": capture.runId },
    }),
    composeStatusRecord: ({ capture, detail, status }) => ({
      parts: [],
      summary: {
        "dry_run.status": status,
        "dry_run.status_detail": detail ?? "",
        "sync.run_id": capture.runId,
      },
    }),
    createFingerprinter: () => ({ of: (_domain, value) => value }),
    mapRunCapture: () => finishedWork({ kind: "mapped" as const, run: MAPPED }),
    planMappedRun: () => finishedWork(PLANNED),
    ...overrides.engine,
  };

  const runtime = createDryRunRuntime({
    clock: time.clock,
    createRunId: () => {
      runs += 1;
      return `run-${runs}`;
    },
    limits: { ...DRY_RUN_LIMITS, ...overrides.limits },
    loadEngine: overrides.loadEngine ?? (() => Promise.resolve(engine)),
    residentBytes: () => {
      if (memory.isUnreadable) {
        throw new Error("no memory reading");
      }
      return memory.residentBytes;
    },
    settings: {
      encryptionKey: "key",
      includedCalendarIds: new Set(),
      maxRows: 5000,
      sampleRate: 1,
      ...overrides.settings,
    },
    write: (fields) => {
      lines.push(fields);
      lineTimes.push(time.clock.elapsedMs());
    },
  });

  return {
    begin: (jobId: string): DestinationRunCapture => {
      const capture = runtime.begin({ calendarId: "calendar-1", jobId, userId: USER_ID });
      if (!capture) {
        throw new Error("the dry run did not begin");
      }
      return capture;
    },
    lines,
    lineTimes,
    memory,
    redis,
    runtime,
    start: async (): Promise<void> => {
      runtime.start(redis);
      await time.advance(0);
    },
    states: () =>
      lines
        .filter((line) => line["operation.name"] === "sync-dry-run.state")
        .map((line) => [line["dry_run.state"], line["dry_run.reason"], line["dry_run.dropped_total"]]),
    statuses: () => lines.map((line) => statusOf(line)).filter((status) => typeof status === "string"),
    summaryOf: (status: string) => lines.find((line) => statusOf(line) === status),
    time,
  };
};

const createReadContext = (
  overrides: Partial<DestinationReadContext> = {},
): DestinationReadContext => {
  const window = {
    timeMax: new Date("2027-01-01T00:00:00.000Z"),
    timeMin: new Date("2025-12-01T00:00:00.000Z"),
  };
  return {
    authoritativeMappingIds: null,
    authoritativeWindow: window,
    destination: {
      accountId: "account-1",
      calendarId: "calendar-1",
      provider: "google",
      userId: USER_ID,
    },
    eventReadDiagnostics: {
      candidateEventStateCount: 0,
      emptyTimeRangeCount: 0,
      excludedBySyncPolicyCount: 0,
      invertedTimeRangeCount: 0,
      materializedEventCount: 0,
      missingSourceEventUidCount: 0,
      outsideReconciliationWindowCount: 0,
      overBudgetSourceEventStateIds: [],
      overBudgetSourceEventUids: [],
      syncableEventCount: 0,
    },
    localReadAt: new Date("2026-01-01T00:00:00.000Z"),
    requestedWindow: window,
    sourceCalendarsChangedDuringRead: false,
    sources: [],
    suppressedNativeDuplicateCount: 0,
    ...overrides,
  };
};

const createDecision = (rows = 1): SyncRunDecision => ({
  existingMappings: [],
  localEvents: Array.from({ length: rows }, () => ({})),
  mappingUpdates: [],
  operations: [],
  remoteEvents: [],
  scope: {},
  staleMappingIds: [],
  staleReasonCounts: {},
}) as unknown as SyncRunDecision;

const completeRun = (capture: DestinationRunCapture, rows = 1): void => {
  capture.read(createReadContext());
  capture.syncObserver.decided(createDecision(rows));
  capture.finished({ errorName: null, superseded: false, syncEvent: null });
  capture.released();
};

export { completeRun, createDecision, createHarness, createReadContext, finishedWork };
