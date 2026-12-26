import type {
  MaterializedSyncableEvent,
  RemoteEvent,
  SyncRunDecision,
} from "@keeper.sh/calendar";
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

  it("falls back to the status alone when the live rows cannot be recorded either", async () => {
    const harness = createHarness({
      engine: { composeLiveOnlyRecord: failWork, mapRunCapture: failWork },
    });
    await harness.start();
    await runOnce(harness, "job-1");
    expect(harness.statuses()).toEqual(["recorder_failed"]);
    expect(harness.lines.filter((line) => line["operation.name"] === "sync-dry-run.part")).toEqual([]);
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

  it("does not read the text of a run it is about to skip for its rows", async () => {
    const harness = createHarness({ settings: { maxRows: 10 } });
    await harness.start();
    let textReads = 0;
    const event = {
      get description() {
        textReads += 1;
        return "text";
      },
    } as unknown as MaterializedSyncableEvent;
    const capture = harness.begin("job-1");
    capture.read(createReadContext());
    capture.syncObserver.decided({
      ...createDecision(0),
      localEvents: Array.from({ length: 11 }, () => event),
    });
    capture.released();

    expect(textReads).toBe(0);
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

  it("frees waiting runs while another run is still being compared", async () => {
    const work = { isDone: false };
    const harness = createHarness({
      engine: {
        planMappedRun: function* planMappedRun(): DryRunWork<KitRun> {
          while (!work.isDone) {
            harness.time.burn(1);
            yield;
          }
          return { kind: "refused", reason: "x" };
        },
      },
      limits: { heldRows: 100, residentBytes: 100 },
    });
    await harness.start();
    for (const [jobId, rows] of [["job-1", 40], ["job-2", 60]] as const) {
      completeRun(harness.begin(jobId), rows);
      harness.runtime.jobSettled(jobId);
    }
    await harness.time.advance(1000);
    harness.memory.residentBytes = 101;
    await harness.time.advance(1000);
    harness.memory.residentBytes = 0;
    completeRun(harness.begin("job-3"), 60);
    harness.runtime.jobSettled("job-3");
    work.isDone = true;
    await harness.time.advance(5000);

    expect(harness.summaryOf("dropped_memory")).toMatchObject({
      "dry_run.status_detail": "resident_memory",
      "sync.run_id": "run-2",
    });
    expect(harness.statuses().toSorted()).toEqual(["compared", "compared", "dropped_memory"]);
  });

  it("drops waiting runs that grew stale while a long record was being written", async () => {
    const harness = createHarness({
      engine: {
        composeRunRecord: () => finishedWork({
          parts: Array.from({ length: 10 }, () => ({ "operation.name": "sync-dry-run.part" })),
          summary: { "dry_run.status": "compared" },
        }),
      },
      limits: { heldRows: 100, lineIntervalMs: 10_000 },
    });
    await harness.start();
    completeRun(harness.begin("job-1"), 40);
    harness.runtime.jobSettled("job-1");
    completeRun(harness.begin("job-2"), 60);
    harness.runtime.jobSettled("job-2");
    await harness.time.advance(75_000);
    expect(harness.statuses()).toEqual([]);
    completeRun(harness.begin("job-3"), 60);
    harness.runtime.jobSettled("job-3");
    await harness.time.advance(400_000);
    expect(harness.statuses()).toEqual(["compared", "dropped_stale", "compared"]);
  });

  it("bounds the text one run may hold, counting the text of a series once", async () => {
    const harness = createHarness({ limits: { heldTextCharacters: 150, runTextCharacters: 100 } });
    await harness.start();
    const settle = (jobId: string, decision: Partial<SyncRunDecision>): void => {
      const capture = harness.begin(jobId);
      capture.read(createReadContext());
      capture.syncObserver.decided({ ...createDecision(0), ...decision });
      capture.released();
    };
    const occurrence = (eventStateId: string) =>
      ({ description: "x".repeat(60), eventStateId }) as unknown as MaterializedSyncableEvent;
    const listed = {
      editableContent: { description: "x".repeat(101), isAllDay: false, location: "", summary: "" },
    } as unknown as RemoteEvent;

    settle("job-1", { localEvents: [occurrence("one"), occurrence("one"), occurrence("one")] });
    settle("job-2", { localEvents: [occurrence("one"), occurrence("two")] });
    settle("job-3", { remoteEvents: [listed] });
    settle("job-4", { localEvents: [occurrence("one"), { ...occurrence("one"), summary: "y" }] });
    settle("job-5", { localEvents: [occurrence("three")] });
    for (const jobId of ["job-1", "job-2", "job-3", "job-4", "job-5"]) {
      harness.runtime.jobSettled(jobId);
    }
    await harness.time.advance(20_000);
    const outcomeOf = (runId: string): unknown[] => {
      const line = harness.lines.find((candidate) =>
        candidate["sync.run_id"] === runId && candidate["dry_run.status"]);
      return [line?.["dry_run.status"], line?.["dry_run.status_detail"] ?? ""];
    };
    expect(["run-1", "run-2", "run-3", "run-4", "run-5"].map((runId) => outcomeOf(runId))).toEqual([
      ["compared", ""],
      ["skipped_size", "text"],
      ["skipped_size", "text"],
      ["compared", ""],
      ["dropped_memory", "held_text"],
    ]);

    settle("job-6", { localEvents: [occurrence("four")] });
    harness.runtime.jobSettled("job-6");
    await harness.time.advance(5000);
    expect(outcomeOf("run-6")).toEqual(["compared", ""]);
  });

  it("keeps comparing while a backlog of dropped runs is reported", async () => {
    const harness = createHarness({ settings: { maxRows: 10 } });
    await harness.start();
    for (let run = 0; run < 200; run += 1) {
      completeRun(harness.begin(`large-${run}`), 11);
      harness.runtime.jobSettled(`large-${run}`);
    }
    await runOnce(harness, "job-1");
    expect(harness.statuses()).toContain("compared");
    expect(harness.statuses()).toContain("skipped_size");
  });

  it("counts on every summary the dropped runs that never got a line", async () => {
    const harness = createHarness({ limits: { queuedStatuses: 2 }, settings: { maxRows: 10 } });
    await harness.start();
    for (let run = 0; run < 5; run += 1) {
      completeRun(harness.begin(`large-${run}`), 11);
      harness.runtime.jobSettled(`large-${run}`);
    }
    await runOnce(harness, "job-1");
    expect(harness.statuses().filter((status) => status === "skipped_size")).toHaveLength(2);
    expect(harness.summaryOf("compared")).toMatchObject({
      "dry_run.dropped_total": 5,
      "dry_run.unreported_total": 3,
    });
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

describe("a memory reading that fails while the switch is polled", () => {
  it("escapes nowhere and leaves the off switch working", async () => {
    const escaped: unknown[] = [];
    const catchEscaped = (error: unknown): void => {
      escaped.push(error);
    };
    process.on("unhandledRejection", catchEscaped);
    const harness = createHarness({ limits: { lineIntervalMs: 9000 } });
    await harness.start();
    for (const jobId of ["job-1", "job-2", "job-3", "job-4"]) {
      completeRun(harness.begin(jobId));
      harness.runtime.jobSettled(jobId);
    }
    await harness.time.advance(14_999);
    harness.memory.isUnreadable = true;
    await harness.time.advance(1);
    harness.memory.isUnreadable = false;
    await new Promise((resolve) => {
      setTimeout(resolve, 5);
    });
    process.off("unhandledRejection", catchEscaped);
    harness.redis.answer = () => Promise.resolve("1");
    await harness.time.advance(16_000);

    expect(escaped).toEqual([]);
    expect(harness.states().at(-1)?.slice(0, 2)).toEqual(["off", "switched_off"]);
  });

  it("trips the breaker like any other failure", async () => {
    const harness = createHarness();
    await harness.start();
    for (const jobId of ["job-1", "job-2", "job-3"]) {
      completeRun(harness.begin(jobId));
      harness.runtime.jobSettled(jobId);
    }
    harness.memory.isUnreadable = true;
    await harness.time.advance(20_000);
    expect(harness.states().at(-1)?.slice(0, 2)).toEqual(["tripped", "consecutive_failures"]);
  });
});

const captureRemote = (): RemoteEvent => ({
  deleteId: "/calendars/one.ics",
  editableContent: { description: "", isAllDay: false, location: "", summary: "planning" },
  editableContentHash: "hash",
  endTime: new Date("2026-01-05T10:00:00.000Z"),
  isKeeperEvent: true,
  startTime: new Date("2026-01-05T09:00:00.000Z"),
  supportedAvailabilities: ["busy", "free"],
  uid: "one@keeper.sh",
});

describe("a run that waits", () => {
  it("is given copies of what the provider answered, without what it does not use", async () => {
    const replayed: SyncRunDecision[] = [];
    const harness = createHarness({
      engine: {
        composeRunRecord: ({ capture }) => {
          if (capture.decision) {
            replayed.push(capture.decision);
          }
          return finishedWork({ parts: [], summary: { "dry_run.status": "compared" } });
        },
      },
    });
    await harness.start();
    const remote = captureRemote();
    const listed = { ...remote, unusedCalendarObject: "x".repeat(1000) };
    for (const jobId of ["job-1", "job-2", "job-3"]) {
      const capture = harness.begin(jobId);
      capture.read(createReadContext());
      capture.syncObserver.decided({ ...createDecision(), remoteEvents: [listed] });
      capture.released();
      harness.runtime.jobSettled(jobId);
    }
    await harness.time.advance(20_000);

    expect(harness.statuses()).toEqual(["compared", "compared", "compared"]);
    expect(replayed.at(-1)?.remoteEvents).toEqual([remote]);
    expect(harness.states()).toHaveLength(1);
  });

  it("is not copied when nothing is ahead of it", async () => {
    const harness = createHarness();
    await harness.start();
    let copied = 0;
    const remote = captureRemote();
    const watched: RemoteEvent = {
      ...remote,
      get deleteId() {
        copied += 1;
        return remote.deleteId;
      },
    };
    const capture = harness.begin("job-1");
    capture.read(createReadContext());
    capture.syncObserver.decided({ ...createDecision(), remoteEvents: [watched] });
    capture.released();
    harness.runtime.jobSettled("job-1");
    await harness.time.advance(5000);

    expect(harness.statuses()).toEqual(["compared"]);
    expect(copied).toBe(0);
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

  it("forgets a long slice after an hour", async () => {
    const remaining = [251, 251, 251, 251];
    const harness = sliceOf(remaining);
    harnessTime = harness.time;
    await harness.start();
    for (let run = 0; run < 4; run += 1) {
      await runOnce(harness, `job-${run}`);
      await harness.time.advance(1_800_000);
    }
    expect(harness.states()).toHaveLength(1);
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

  it("names a run whose record could not be written", async () => {
    const harness = createHarness();
    await harness.start();
    const { push } = harness.lines;
    harness.lines.push = () => {
      harness.lines.push = push;
      throw new Error("pipe closed");
    };
    await runOnce(harness, "job-1");
    await runOnce(harness, "job-2");
    expect(harness.statuses()).toEqual(["recorder_failed", "compared"]);
    expect(harness.summaryOf("recorder_failed")).toMatchObject({
      "dry_run.status_detail": "not_written",
      "sync.run_id": "run-1",
    });
  });

  it("counts a run once when its drop notice cannot be written and trips the breaker", async () => {
    const harness = createHarness({ settings: { maxRows: 10 } });
    await harness.start();
    const { push } = harness.lines;
    harness.lines.push = (...lines) => {
      if (lines.some((line) => line["dry_run.status"])) {
        throw new Error("pipe closed");
      }
      return push.apply(harness.lines, lines);
    };
    for (let run = 0; run < 9; run += 1) {
      completeRun(harness.begin(`large-${run}`), 11);
      harness.runtime.jobSettled(`large-${run}`);
    }
    await harness.time.advance(20_000);

    expect(harness.lines.at(-1)).toMatchObject({
      "dry_run.dropped_total": 9,
      "dry_run.reason": "consecutive_failures",
      "dry_run.unreported_total": 9,
    });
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

  it("reports a new reason for being off", async () => {
    const harness = createHarness();
    await harness.start();
    harness.redis.answer = () => Promise.resolve("1");
    await harness.time.advance(30_000);
    harness.redis.answer = () => Promise.reject(new Error("redis down"));
    await harness.time.advance(60_000);
    expect(harness.states().map((state) => state.slice(0, 2))).toEqual([
      ["on", "started"],
      ["off", "switched_off"],
      ["off", "switch_unreadable"],
    ]);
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
