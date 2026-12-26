import { describe, expect, it } from "vitest";
import type { DryRunWork, KitRun, MappedRun } from "../../../src/dry-run/contract";
import {
  completeRun,
  createDecision,
  createHarness,
  createReadContext,
  finishedWork,
} from "../support/runtime-harness";

const failWork = (): never => {
  throw new RangeError("private detail");
};

const attempt = (jobId: string) => ({ calendarId: "calendar-1", jobId, userId: "user-1" });

const runOnce = async (
  harness: ReturnType<typeof createHarness>,
  jobId: string,
): Promise<void> => {
  completeRun(harness.begin(jobId));
  harness.runtime.jobSettled(jobId);
  await harness.time.advance(5000);
};

describe("one compared run", () => {
  it("writes its parts and then exactly one summary", async () => {
    const harness = createHarness();
    await harness.start();
    await runOnce(harness, "job-1");

    expect(harness.lines.map((line) => line["operation.name"] ?? line["dry_run.status"])).toEqual([
      "sync-dry-run.state", "sync-dry-run.part", "compared",
    ]);
  });

  it("does no work while the job is settling", async () => {
    let mapped = 0;
    const harness = createHarness({
      engine: {
        mapRunCapture: () => {
          mapped += 1;
          return finishedWork({ kind: "unmappable" as const, reason: "unknown_provider" });
        },
      },
    });
    await harness.start();
    completeRun(harness.begin("job-1"));
    const linesBefore = harness.lines.length;
    harness.runtime.jobSettled("job-1");

    expect(mapped).toBe(0);
    expect(harness.lines).toHaveLength(linesBefore);
    await harness.time.advance(5000);
    expect(mapped).toBe(1);
    expect(harness.summaryOf("kit_refused")?.["dry_run.status_detail"]).toBe("unknown_provider");
  });

  it("replays the state as of the local read and passes the timings on", async () => {
    const localReadAt = new Date("2025-12-30T08:00:00.000Z");
    const asOfs: Date[] = [];
    const timings: unknown[] = [];
    const harness = createHarness({
      engine: {
        composeRunRecord: (request) => {
          asOfs.push(request.asOf);
          timings.push(request.timings);
          return finishedWork({ parts: [], summary: { "dry_run.status": "compared" } });
        },
        mapRunCapture: function* mapRunCapture(_capture, asOf) {
          asOfs.push(asOf);
          harness.time.burn(7);
          yield;
          return { kind: "mapped" as const, run: {} as MappedRun };
        },
        planMappedRun: function* planMappedRun() {
          harness.time.burn(12);
          yield;
          return { kind: "refused" as const, reason: "x" };
        },
      },
    });
    await harness.start();
    const capture = harness.begin("job-1");
    capture.read(createReadContext({ localReadAt }));
    capture.syncObserver.decided(createDecision());
    capture.released();
    harness.runtime.jobSettled("job-1");
    await harness.time.advance(5000);

    expect(asOfs).toEqual([localReadAt, localReadAt]);
    expect(timings).toEqual([{ mapMs: 7, planMs: 12, longestSliceMs: 12, queuedMs: 0 }]);
  });

  it("times the composing and reports the memory in use on the summary", async () => {
    const harness = createHarness({
      engine: {
        composeRunRecord: function* composeRunRecord() {
          harness.time.burn(30);
          yield;
          harness.time.burn(5);
          yield;
          return { parts: [], summary: { "dry_run.status": "compared" } };
        },
      },
    });
    harness.memory.residentBytes = 300 * 1024 * 1024;
    await harness.start();
    await runOnce(harness, "job-1");

    expect(harness.summaryOf("compared")).toMatchObject({
      "dry_run.compose_ms": 35,
      "dry_run.longest_slice_ms": 30,
      "dry_run.resident_mb": 300,
    });
  });

  it("replaces an unsettled capture when the same job begins again", async () => {
    const harness = createHarness();
    await harness.start();
    const first = harness.begin("job-1");
    const second = harness.begin("job-1");
    completeRun(first);
    completeRun(second);
    harness.runtime.jobSettled("job-1");
    harness.runtime.jobSettled("job-1");
    await harness.time.advance(5000);

    expect(harness.statuses()).toEqual(["compared"]);
    expect(harness.summaryOf("compared")?.["sync.run_id"]).toBe(second.runId);

    await harness.time.advance(15_000);
    expect(harness.statuses()).toEqual(["compared", "expired"]);
    expect(harness.summaryOf("expired")?.["sync.run_id"]).toBe(first.runId);
  });

  it("does not hold a processed capture", async () => {
    const harness = createHarness();
    await harness.start();
    const beginTracked = (): WeakRef<object> => {
      const decision = createDecision();
      const capture = harness.begin("job-1");
      capture.read(createReadContext());
      capture.syncObserver.decided(decision);
      capture.released();
      return new WeakRef(decision);
    };
    const tracked = beginTracked();
    harness.runtime.jobSettled("job-1");
    await harness.time.advance(5000);
    expect(harness.statuses()).toEqual(["compared"]);

    for (let round = 0; round < 20 && tracked.deref(); round += 1) {
      await new Promise((resolve) => {
        setTimeout(resolve, 5);
      });
      Bun.gc(true);
    }
    expect(tracked.deref()).toBeUndefined();
  });
});

describe("runs that cannot be compared", () => {
  it.each([
    ["live_skipped", "lock_not_acquired", (harness: ReturnType<typeof createHarness>) => {
      const capture = harness.begin("job-1");
      capture.skipped("lock_not_acquired");
      capture.released();
    }],
    ["live_read_failed", "TimeoutError", (harness: ReturnType<typeof createHarness>) => {
      const capture = harness.begin("job-1");
      capture.finished({ errorName: "TimeoutError", superseded: false, syncEvent: null });
      capture.released();
    }],
    ["live_read_failed", "RangeError", (harness: ReturnType<typeof createHarness>) => {
      const capture = harness.begin("job-1");
      capture.read(createReadContext());
      capture.finished({ errorName: "RangeError", superseded: false, syncEvent: null });
      capture.released();
    }],
    ["sources_changed", "", (harness: ReturnType<typeof createHarness>) => {
      const capture = harness.begin("job-1");
      capture.read(createReadContext({ sourceCalendarsChangedDuringRead: true }));
      capture.finished({ errorName: null, superseded: true, syncEvent: null });
      capture.released();
    }],
    ["live_superseded", "", (harness: ReturnType<typeof createHarness>) => {
      const capture = harness.begin("job-1");
      capture.read(createReadContext());
      capture.finished({ errorName: null, superseded: true, syncEvent: null });
      capture.released();
    }],
  ])("reports %s with detail '%s'", async (status, detail, live) => {
    const harness = createHarness();
    await harness.start();
    live(harness);
    harness.runtime.jobSettled("job-1");
    await harness.time.advance(5000);

    expect(harness.statuses()).toEqual([status]);
    expect(harness.summaryOf(status)?.["dry_run.status_detail"]).toBe(detail);
  });

  it("reports a broken mapper by class name only", async () => {
    const harness = createHarness({ engine: { mapRunCapture: failWork } });
    await harness.start();
    await runOnce(harness, "job-1");

    expect(harness.summaryOf("recorder_failed")?.["dry_run.status_detail"]).toBe("RangeError");
    expect(JSON.stringify(harness.lines)).not.toContain("private detail");
  });
});

describe("limits", () => {
  it("skips a run over the row limit", async () => {
    const harness = createHarness({ settings: { maxRows: 10 } });
    await harness.start();
    completeRun(harness.begin("job-1"), 11);
    harness.runtime.jobSettled("job-1");
    await harness.time.advance(1000);
    expect(harness.statuses()).toEqual(["skipped_size"]);
  });

  it("drops the newest run once four are waiting", async () => {
    const harness = createHarness();
    await harness.start();
    const jobIds = ["job-1", "job-2", "job-3", "job-4", "job-5"];
    for (const jobId of jobIds) {
      completeRun(harness.begin(jobId));
      harness.runtime.jobSettled(jobId);
    }
    await harness.time.advance(20_000);

    expect(harness.statuses().toSorted()).toEqual([
      "compared", "compared", "compared", "compared", "dropped_queue_full",
    ]);
    expect(harness.summaryOf("dropped_queue_full")?.["sync.run_id"]).toBe("run-5");
  });

  it("bounds the rows all captures hold, and frees them after each run", async () => {
    const harness = createHarness({ limits: { heldRows: 100 } });
    await harness.start();
    completeRun(harness.begin("job-1"), 60);
    completeRun(harness.begin("job-2"), 60);
    harness.runtime.jobSettled("job-1");
    harness.runtime.jobSettled("job-2");
    await harness.time.advance(5000);
    expect(harness.statuses().toSorted()).toEqual(["compared", "dropped_memory"]);
    expect(harness.summaryOf("dropped_memory")?.["dry_run.status_detail"]).toBe("held_rows");

    for (let run = 3; run < 9; run += 1) {
      completeRun(harness.begin(`job-${run}`), 100);
      harness.runtime.jobSettled(`job-${run}`);
      await harness.time.advance(5000);
    }
    expect(harness.statuses().filter((status) => status === "compared")).toHaveLength(7);
  });

  it("checks resident memory at release and again before the run", async () => {
    const harness = createHarness({ limits: { residentBytes: 100 } });
    await harness.start();
    harness.memory.residentBytes = 101;
    await runOnce(harness, "job-1");
    harness.memory.residentBytes = 0;
    completeRun(harness.begin("job-2"));
    harness.runtime.jobSettled("job-2");
    harness.memory.residentBytes = 101;
    await harness.time.advance(5000);
    harness.memory.residentBytes = 0;
    await runOnce(harness, "job-3");

    expect(harness.statuses()).toEqual(["dropped_memory", "dropped_memory", "compared"]);
    expect(harness.lines
      .filter((line) => line["dry_run.status"] === "dropped_memory")
      .map((line) => line["dry_run.status_detail"])).toEqual(["resident_memory", "resident_memory"]);
  });

  it("drops a run that waited over a minute", async () => {
    const harness = createHarness({ limits: { lineIntervalMs: 70_000 } });
    await harness.start();
    for (const jobId of ["job-1", "job-2"]) {
      completeRun(harness.begin(jobId));
      harness.runtime.jobSettled(jobId);
    }
    await harness.time.advance(200_000);
    expect(harness.statuses()).toEqual(["compared", "dropped_stale"]);
  });

  it("expires a capture that never settled, and ignores it afterwards", async () => {
    const harness = createHarness();
    await harness.start();
    const capture = harness.begin("job-1");
    await harness.time.advance(630_000);
    completeRun(capture);
    harness.runtime.jobSettled("job-1");
    await harness.time.advance(5000);
    expect(harness.statuses()).toEqual(["expired"]);
  });

  it("spaces lines and stays under the bytes allowed each minute", async () => {
    const text = "x".repeat(1000);
    const harness = createHarness({
      engine: {
        composeRunRecord: () => finishedWork({
          parts: Array.from({ length: 6 }, () => ({ "dry_run.rows": [text] })),
          summary: { "dry_run.status": "compared" },
        }),
      },
      limits: { loggedBytesPerMinute: 3200 },
    });
    await harness.start();
    completeRun(harness.begin("job-1"));
    harness.runtime.jobSettled("job-1");
    await harness.time.advance(200_000);

    const times = harness.lineTimes.slice(1);
    expect(times).toHaveLength(7);
    for (const [index, at] of times.entries()) {
      const linesInTheMinute = times.filter((other) => other > at - 60_000 && other <= at);
      expect(linesInTheMinute.length).toBeLessThanOrEqual(4);
      expect(at - (times[index - 1] ?? -1000)).toBeGreaterThanOrEqual(250);
    }
  });

  it("rests twenty times as long as it worked, and at least 50 ms", async () => {
    const resumedAt: number[] = [];
    const harness = createHarness({
      engine: {
        planMappedRun: function* planMappedRun(): DryRunWork<KitRun> {
          for (let step = 0; step < 4; step += 1) {
            resumedAt.push(harness.time.clock.elapsedMs());
            harness.time.burn(10);
            yield;
          }
          return { kind: "refused", reason: "x" };
        },
      },
    });
    await harness.start();
    await runOnce(harness, "job-1");
    const [first = 0, second = 0, third = 0] = resumedAt;
    expect(second - first).toBe(10);
    expect(third - second).toBe(10 + 20 * 20);
  });
});

describe("the breaker", () => {
  let harnessTime = createHarness().time;

  const sliceOf = (durations: number[]) => createHarness({
    engine: {
      mapRunCapture: function* mapRunCapture() {
        harnessTime.burn(durations.shift() ?? 0);
        yield;
        return { kind: "unmappable" as const, reason: "x" };
      },
    },
  });
  const runDurations = async (durations: number[]) => {
    const remaining = [...durations];
    const harness = sliceOf(remaining);
    harnessTime = harness.time;
    await harness.start();
    for (const [index] of durations.entries()) {
      const jobId = `job-${index}`;
      const capture = harness.runtime.begin(attempt(jobId));
      if (capture) {
        completeRun(capture);
        harness.runtime.jobSettled(jobId);
        await harness.time.advance(14_000);
      }
    }
    return harness;
  };

  it("trips on one slice of a second", async () => {
    const harness = await runDurations([1000]);
    expect(harness.states().at(-1)).toEqual(["tripped", "long_slice", 1]);
    expect(harness.statuses()).toEqual([]);
  });

  it("trips on the third slice over 250 ms", async () => {
    const twice = await runDurations([251, 251, 250]);
    expect(twice.states()).toHaveLength(1);
    const thrice = await runDurations([251, 251, 251]);
    expect(thrice.states().at(-1)?.slice(0, 2)).toEqual(["tripped", "repeated_long_slices"]);
  });

  it("trips on three failures in a row and stays off", async () => {
    const harness = createHarness({ engine: { planMappedRun: failWork } });
    await harness.start();
    for (const jobId of ["job-1", "job-2", "job-3"]) {
      await runOnce(harness, jobId);
    }
    expect(harness.states().at(-1)?.slice(0, 2)).toEqual(["tripped", "consecutive_failures"]);
    const readsWhenTripped = harness.redis.reads;
    await harness.time.advance(120_000);
    expect(harness.runtime.begin(attempt("job-4"))).toBeNull();
    expect(harness.redis.reads).toBeLessThanOrEqual(readsWhenTripped);
    expect(harness.time.pendingTimers()).toBe(0);
  });

  it("forgives failures that are not in a row", async () => {
    let calls = 0;
    const harness = createHarness({
      engine: {
        planMappedRun: () => {
          calls += 1;
          if (calls % 3 !== 0) {
            return failWork();
          }
          return finishedWork({ kind: "planned", catalog: {} } as unknown as KitRun);
        },
      },
    });
    await harness.start();
    for (let run = 0; run < 9; run += 1) {
      await runOnce(harness, `job-${run}`);
    }
    expect(harness.states()).toHaveLength(1);
  });

  it("survives a log writer that throws", async () => {
    const harness = createHarness();
    await harness.start();
    harness.lines.push = () => {
      throw new Error("pipe closed");
    };
    for (const jobId of ["job-1", "job-2", "job-3"]) {
      await runOnce(harness, jobId);
    }
    expect(harness.runtime.begin(attempt("job-4"))).toBeNull();
  });
});

describe("the off switch", () => {
  it("starts off until the first successful read", async () => {
    const harness = createHarness();
    const answer = Promise.withResolvers<string | null>();
    harness.redis.answer = () => answer.promise;
    await harness.start();
    expect(harness.runtime.begin(attempt("job-1"))).toBeNull();
    answer.resolve(null);
    await harness.time.advance(0);
    expect(harness.runtime.begin(attempt("job-1"))).not.toBeNull();
  });

  it.each([
    ["the key", "switched_off", () => Promise.resolve("")],
    ["an error", "switch_unreadable", () => Promise.reject(new Error("redis down"))],
    ["a read that never answers", "switch_unreadable", () => Promise.withResolvers<string | null>().promise],
  ])("%s stops work, clears the queue, and can be undone", async (_name, reason, answer) => {
    const harness = createHarness({ limits: { lineIntervalMs: 9000 } });
    await harness.start();
    for (const jobId of ["job-1", "job-2", "job-3"]) {
      completeRun(harness.begin(jobId));
      harness.runtime.jobSettled(jobId);
    }
    const stillOpen = harness.begin("job-4");
    harness.redis.answer = answer;
    await harness.time.advance(25_000);

    expect(harness.states().at(-1)?.slice(0, 2)).toEqual(["off", reason]);
    expect(harness.states().at(-1)?.[2]).toBeGreaterThanOrEqual(3);
    const linesWhenOff = harness.lines.length;
    completeRun(stillOpen);
    harness.runtime.jobSettled("job-4");
    expect(harness.runtime.begin(attempt("job-5"))).toBeNull();
    await harness.time.advance(60_000);
    expect(harness.lines).toHaveLength(linesWhenOff);

    harness.redis.answer = () => Promise.resolve(null);
    await harness.time.advance(30_000);
    await runOnce(harness, "job-6");
    await harness.time.advance(20_000);
    expect(harness.statuses().at(-1)).toBe("compared");
  });

  it("reports an engine that cannot load and never begins", async () => {
    const harness = createHarness({ loadEngine: () => Promise.reject(new Error("missing chunk")) });
    await harness.start();
    expect(harness.states()).toEqual([["tripped", "engine_unavailable", 0]]);
    expect(harness.redis.reads).toBe(0);
    expect(harness.runtime.begin(attempt("job-1"))).toBeNull();
  });
});

describe("shutdown", () => {
  it("reports what it dropped at once and leaves nothing running", async () => {
    const harness = createHarness();
    await harness.start();
    for (const jobId of ["job-1", "job-2"]) {
      completeRun(harness.begin(jobId));
      harness.runtime.jobSettled(jobId);
    }
    harness.runtime.close();
    expect(harness.statuses()).toEqual(["dropped_shutdown", "dropped_shutdown"]);
    expect(harness.states().at(-1)).toEqual(["off", "shutdown", 2]);

    const linesAtClose = harness.lines.length;
    harness.runtime.close();
    await harness.time.advance(60_000);
    expect(harness.lines).toHaveLength(linesAtClose);
    expect(harness.runtime.begin(attempt("job-3"))).toBeNull();
    expect(harness.time.pendingTimers()).toBe(0);
  });

  it("reports the run it was comparing when it closed", async () => {
    const harness = createHarness({
      engine: {
        planMappedRun: function* planMappedRun(): DryRunWork<KitRun> {
          for (;;) {
            harness.time.burn(1);
            yield;
          }
        },
      },
    });
    await harness.start();
    const comparing = harness.begin("job-1");
    completeRun(comparing);
    harness.runtime.jobSettled("job-1");
    await harness.time.advance(2000);
    harness.runtime.close();

    expect(harness.statuses()).toEqual(["dropped_shutdown"]);
    expect(harness.summaryOf("dropped_shutdown")?.["sync.run_id"]).toBe(comparing.runId);
    expect(harness.states().at(-1)).toEqual(["off", "shutdown", 1]);
    await harness.time.advance(60_000);
    expect(harness.time.pendingTimers()).toBe(0);
  });

  it("stays closed when it closes before the switch was read", async () => {
    const harness = createHarness();
    const started = harness.runtime.start(harness.redis);
    harness.runtime.close();
    await harness.time.advance(0);
    await started;
    expect(harness.redis.reads).toBe(0);
    expect(harness.runtime.begin(attempt("job-1"))).toBeNull();
  });
});
