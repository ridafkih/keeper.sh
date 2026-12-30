import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DestinationRunCapture, DestinationRunRecorder } from "@keeper.sh/sync";

const live = {
  capture: null as DestinationRunCapture | null,
  config: null as { destinationRunRecorder?: DestinationRunRecorder } | null,
};
const attempts: unknown[] = [];
const sticky: Record<string, unknown> = {};
let offered: DestinationRunCapture | null = null;

vi.mock("../../../src/utils/logging", () => ({
  context: (run: () => unknown) => run(),
  destroy: () => null,
  widelog: {
    append: () => null,
    error: () => null,
    errorFields: () => null,
    errors: () => null,
    flush: () => null,
    set: (key: string, value: unknown) => ({
      sticky: () => {
        sticky[key] = value;
      },
    }),
  },
}));
vi.mock("../../../src/env", () => ({ default: {} }));
vi.mock("../../../src/context", () => ({
  database: {},
  refreshLockRedis: {},
  refreshLockStore: {},
}));
vi.mock("../../../src/dry-run", () => ({
  dryRun: {
    begin: (attempt: unknown) => {
      attempts.push(attempt);
      return offered;
    },
  },
}));
vi.mock("@keeper.sh/broadcast", () => ({
  createBroadcastService: () => ({ emit: () => null }),
}));
vi.mock("@keeper.sh/sync", () => ({
  recordFirstSyncedMappings: () => Promise.resolve([]),
  SyncLockRenewalError: class SyncLockRenewalError extends Error {},
  syncDestinationsForUser: (userId: string, config: typeof live.config) => {
    live.config = config;
    live.capture = config?.destinationRunRecorder?.begin({ calendarId: "calendar-1", userId }) ?? null;
    return Promise.resolve({
      addFailed: 0, added: 0, errors: [], removeFailed: 0, removed: 0, syncEvents: [],
    });
  },
}));

const { processJob } = await import("../../../src/processor");

const runJob = (id?: string): Promise<unknown> =>
  (processJob as unknown as (job: unknown) => Promise<unknown>)({
    data: { calendarId: "calendar-1", correlationId: "correlation-1", plan: "pro", userId: "user-1" },
    id,
    name: "push-sync",
    timestamp: 0,
    updateProgress: () => null,
  });

beforeEach(() => {
  attempts.length = 0;
  delete sticky["sync.run_id"];
  offered = null;
});

describe("the push job and the dry run", () => {
  it("adds only the run id to the live event of a sampled run", async () => {
    await runJob("job-1");
    const unsampled = { ...sticky };
    offered = { runId: "run-1" } as DestinationRunCapture;
    await runJob("job-1");

    expect(live.capture).toBe(offered);
    expect(attempts.at(-1)).toEqual({ calendarId: "calendar-1", jobId: "job-1", userId: "user-1" });
    expect({ ...sticky, "push_sync.queue_wait_ms": 0 }).toEqual({
      ...unsampled,
      "push_sync.queue_wait_ms": 0,
      "sync.run_id": "run-1",
    });
  });

  it("adds no run id when the dry run declines", async () => {
    await runJob("job-1");
    expect(attempts).toHaveLength(1);
    expect(sticky).not.toHaveProperty("sync.run_id");
  });

  it("offers no recorder to a job without an id", async () => {
    await runJob();
    expect(live.config).not.toHaveProperty("destinationRunRecorder");
    expect(attempts).toEqual([]);
  });
});
