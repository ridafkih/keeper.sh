import type { DestinationRunCapture } from "@keeper.sh/sync";
import type { Fingerprinter, LogFields, RunRecord } from "../contract";
import type { DryRunSettings } from "../settings";
import { isCalendarSampled } from "../settings";
import { createBreaker } from "./breaker";
import type { TripReason } from "./breaker";
import { createCaptureStore } from "./captures";
import type { CaptureAttempt, DropReason, RunIdentity, SettledCapture } from "./captures";
import type { DryRunClock } from "./clock";
import { compareRun } from "./compare-run";
import type { RunComparison } from "./compare-run";
import type { DryRunEngine } from "./engine-contract";
import type { DryRunLimits } from "./limits";
import { createLineWriter } from "./line-writer";
import { readSwitch } from "./off-switch";
import type { SwitchReading, SwitchStore } from "./off-switch";
import { DryRunStoppedError } from "./slices";

type ReadyCapture = Extract<SettledCapture, { kind: "ready" }>;
type DroppedRun = Extract<SettledCapture, { kind: "dropped" }>;
type OffReason = "engine_unavailable" | "shutdown" | Exclude<SwitchReading, "on">;

interface DryRunRuntimeOptions {
  readonly clock: DryRunClock;
  readonly createRunId: () => string;
  readonly limits: DryRunLimits;
  readonly loadEngine: () => Promise<DryRunEngine>;
  readonly residentBytes: () => number;
  readonly settings: DryRunSettings;
  readonly write: (fields: LogFields) => void;
}

interface DryRunHandle {
  readonly begin: (attempt: CaptureAttempt) => DestinationRunCapture | null;
  readonly close: () => void;
  readonly jobSettled: (jobId: string) => void;
  readonly start: (redis: SwitchStore) => Promise<void>;
}

interface WaitingRun {
  readonly queuedAtMs: number;
  settled: ReadyCapture | null;
}

interface Replay {
  readonly engine: DryRunEngine;
  readonly fingerprinter: Fingerprinter;
}

interface RunningRun {
  readonly identity: RunIdentity;
  readonly rows: number;
}

interface StateLine {
  readonly reason: OffReason | TripReason | "started";
  readonly state: "off" | "on" | "tripped";
}

const LOG_SCHEMA = 1;
const BYTES_PER_MEGABYTE = 1024 * 1024;

const identityOfReady = ({ capture }: ReadyCapture): RunIdentity => ({
  calendarId: capture.calendarId,
  jobId: capture.jobId,
  runId: capture.runId,
  skipReason: capture.skipReason,
  userId: capture.userId,
});

const createDryRunRuntime = (options: DryRunRuntimeOptions): DryRunHandle => {
  const { clock, createRunId, limits, residentBytes, settings } = options;
  const captures = createCaptureStore({
    createRunId,
    limits,
    maxRows: settings.maxRows,
    now: clock.now,
    residentBytes,
  });
  let replay: Replay | null = null;
  let phase: "closed" | "off" | "on" | "tripped" = "off";
  let session = 0;
  let droppedTotal = 0;
  let lastReportedState: StateLine["state"] | null = null;
  let waitingRuns: WaitingRun[] = [];
  let droppedRuns: DroppedRun[] = [];
  let running: RunningRun | null = null;
  let pumpedSession: number | null = null;

  const writeQuietly = (fields: LogFields): boolean => {
    try {
      options.write(fields);
      return true;
    } catch {
      return false;
    }
  };

  const reportState = (line: StateLine): void => {
    if (lastReportedState === line.state) {
      return;
    }
    lastReportedState = line.state;
    writeQuietly({
      "operation.name": "sync-dry-run.state",
      "operation.type": "internal",
      "dry_run.schema": LOG_SCHEMA,
      "dry_run.state": line.state,
      "dry_run.reason": line.reason,
      "dry_run.sample_rate": settings.sampleRate,
      "dry_run.dropped_total": droppedTotal,
    });
  };

  const finishRunning = (): void => {
    captures.releaseRows(running?.rows ?? 0);
    running = null;
  };

  const clearWork = (): void => {
    droppedTotal += captures.abandonAll() + waitingRuns.length + Number(running !== null);
    finishRunning();
    for (const waiting of waitingRuns) {
      captures.releaseRows(waiting.settled?.rows ?? 0);
      waiting.settled = null;
    }
    waitingRuns = [];
    droppedRuns = [];
    session += 1;
  };

  const stop = (nextPhase: "closed" | "off" | "tripped", line: StateLine): void => {
    phase = nextPhase;
    clearWork();
    reportState(line);
  };

  const breaker = createBreaker(limits, (reason) => {
    if (phase === "on") {
      stop("tripped", { state: "tripped", reason });
    }
  });

  const noteDropped = (identity: RunIdentity, reason: DropReason): void => {
    droppedTotal += 1;
    if (droppedRuns.length < limits.queuedStatuses) {
      droppedRuns.push({ kind: "dropped", identity, detail: reason.detail, status: reason.status });
    }
  };

  const lines = createLineWriter({ clock, limits, write: options.write });

  const hasEnded = (startedSession: number) => (): boolean => session !== startedSession;

  const noteResult = (result: RunComparison["result"]): void => {
    if (result === "failed") {
      breaker.noteFailure();
    }
    if (result === "compared") {
      breaker.noteSuccess();
    }
  };

  const reasonToSkip = (queuedMs: number): DropReason | null => {
    if (queuedMs > limits.queueWaitMs) {
      return { detail: null, status: "dropped_stale" };
    }
    if (residentBytes() > limits.residentBytes) {
      return { detail: "resident_memory", status: "dropped_memory" };
    }
    return null;
  };

  const compareWaitingRun = async (
    waiting: WaitingRun,
    comparing: Replay,
    isStopped: () => boolean,
  ): Promise<RunComparison | null> => {
    const { settled } = waiting;
    if (!settled) {
      return null;
    }
    waiting.settled = null;
    running = { identity: identityOfReady(settled), rows: settled.rows };
    const queuedMs = clock.elapsedMs() - waiting.queuedAtMs;
    const skipped = reasonToSkip(queuedMs);
    if (skipped) {
      noteDropped(running.identity, skipped);
      finishRunning();
      return null;
    }
    const comparison = await compareRun(settled.capture, {
      ...comparing,
      queuedMs,
      slices: { clock, isStopped, limits, onSlice: breaker.noteSlice },
    });
    if (isStopped()) {
      throw new DryRunStoppedError();
    }
    captures.releaseRows(settled.rows);
    running = { identity: running.identity, rows: 0 };
    return comparison;
  };

  const writeRecord = async (
    { parts, summary }: RunRecord,
    isStopped: () => boolean,
  ): Promise<void> => {
    for (const part of parts) {
      await lines.writePaced(part, isStopped);
    }
    await lines.writePaced({
      ...summary,
      "dry_run.resident_mb": Math.round(residentBytes() / BYTES_PER_MEGABYTE),
    }, isStopped);
  };

  const processNext = async (comparing: Replay, isStopped: () => boolean): Promise<void> => {
    const dropped = droppedRuns.shift();
    if (dropped) {
      await writeRecord(comparing.engine.composeStatusRecord({
        capture: dropped.identity,
        status: dropped.status,
        detail: dropped.detail,
      }), isStopped);
      return;
    }
    const waiting = waitingRuns.shift();
    if (!waiting) {
      return;
    }
    const comparison = await compareWaitingRun(waiting, comparing, isStopped);
    if (comparison) {
      await writeRecord(comparison.record, isStopped);
      finishRunning();
      noteResult(comparison.result);
    }
  };

  const hasWork = (): boolean => droppedRuns.length > 0 || waitingRuns.length > 0;

  const pump = async (comparing: Replay, startedSession: number): Promise<void> => {
    const isStopped = hasEnded(startedSession);
    while (!isStopped() && hasWork()) {
      try {
        await processNext(comparing, isStopped);
      } catch (error) {
        if (error instanceof DryRunStoppedError || isStopped()) {
          return;
        }
        finishRunning();
        breaker.noteFailure();
      }
    }
    if (pumpedSession === startedSession) {
      pumpedSession = null;
    }
  };

  const wakePump = (): void => {
    const startedSession = session;
    const readyReplay = replay;
    if (!readyReplay || pumpedSession === startedSession) {
      return;
    }
    pumpedSession = startedSession;
    clock.after(0, () => {
      pump(readyReplay, startedSession);
    });
  };

  const enqueue = (settled: SettledCapture): void => {
    if (settled.kind === "dropped") {
      noteDropped(settled.identity, settled);
    } else if (waitingRuns.length >= limits.queuedRuns) {
      captures.releaseRows(settled.rows);
      noteDropped(identityOfReady(settled), { detail: null, status: "dropped_queue_full" });
    } else {
      waitingRuns.push({ queuedAtMs: clock.elapsedMs(), settled });
    }
    wakePump();
  };

  const reportExpired = (): void => {
    const expired = captures.takeExpired();
    for (const identity of expired) {
      noteDropped(identity, { detail: null, status: "expired" });
    }
    if (expired.length > 0) {
      wakePump();
    }
  };

  const applyReading = (reading: SwitchReading): void => {
    if (reading === "on") {
      phase = "on";
      reportState({ state: "on", reason: "started" });
      reportExpired();
      return;
    }
    stop("off", { state: "off", reason: reading });
  };

  const canPoll = (): boolean => phase === "off" || phase === "on";

  const poll = async (redis: SwitchStore): Promise<void> => {
    const reading = await readSwitch(redis, clock, limits);
    if (!canPoll()) {
      return;
    }
    applyReading(reading);
    clock.after(limits.switchPollMs, () => {
      if (canPoll()) {
        poll(redis);
      }
    });
  };

  const writeShutdownSummaries = (): void => {
    if (!replay) {
      return;
    }
    const interrupted = waitingRuns.flatMap(({ settled }) => {
      if (!settled) {
        return [];
      }
      return [identityOfReady(settled)];
    });
    if (running) {
      interrupted.unshift(running.identity);
    }
    for (const identity of interrupted) {
      try {
        const { summary } = replay.engine.composeStatusRecord({
          capture: identity,
          status: "dropped_shutdown",
          detail: null,
        });
        writeQuietly(summary);
      } catch {
        return;
      }
    }
  };

  return {
    begin: (attempt) => {
      if (phase !== "on" || !isCalendarSampled(settings, attempt.calendarId)) {
        return null;
      }
      return captures.begin(attempt);
    },
    close: () => {
      if (phase === "closed") {
        return;
      }
      writeShutdownSummaries();
      stop("closed", { state: "off", reason: "shutdown" });
    },
    jobSettled: (jobId) => {
      try {
        const settled = captures.takeSettled(jobId);
        if (settled) {
          enqueue(settled);
        }
      } catch {
        breaker.noteFailure();
      }
    },
    start: async (redis) => {
      try {
        const engine = await options.loadEngine();
        replay = { engine, fingerprinter: engine.createFingerprinter(settings.encryptionKey) };
      } catch {
        if (canPoll()) {
          stop("tripped", { state: "tripped", reason: "engine_unavailable" });
        }
        return;
      }
      if (canPoll()) {
        await poll(redis);
      }
    },
  };
};

export { createDryRunRuntime };
export type { DryRunHandle, DryRunRuntimeOptions };
