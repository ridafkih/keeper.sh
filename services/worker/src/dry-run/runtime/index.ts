import type { DestinationRunCapture } from "@keeper.sh/sync";
import type { Fingerprinter, LogFields, RunRecord } from "../contract";
import type { DryRunSettings } from "../settings";
import { isCalendarSampled } from "../settings";
import { createBreaker } from "./breaker";
import { NOTHING_HELD, createCaptureStore } from "./captures";
import type {
  CaptureAttempt,
  DropReason,
  HeldEvidence,
  RunIdentity,
  SettledCapture,
} from "./captures";
import type { DryRunClock } from "./clock";
import { compareRun } from "./compare-run";
import type { RunComparison } from "./compare-run";
import type { DryRunEngine } from "./engine-contract";
import type { DryRunLimits } from "./limits";
import { createLineWriter } from "./line-writer";
import { readSwitch } from "./off-switch";
import type { SwitchReading, SwitchStore } from "./off-switch";
import { detachCapture } from "./detached-capture";
import { DryRunStoppedError, runInSlices, startSliceMeter } from "./slices";
import { describeState } from "./state-line";
import type { StateLine } from "./state-line";

type ReadyCapture = Extract<SettledCapture, { kind: "ready" }>;
type DroppedRun = Extract<SettledCapture, { kind: "dropped" }>;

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
  settled: ReadyCapture;
}

interface Replay {
  readonly engine: DryRunEngine;
  readonly fingerprinter: Fingerprinter;
}

interface RunningRun {
  readonly identity: RunIdentity;
  readonly held: HeldEvidence;
}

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
  let unreportedTotal = 0;
  let lastReported: StateLine | null = null;
  let waitingRuns: WaitingRun[] = [];
  let droppedRuns: DroppedRun[] = [];
  let running: RunningRun | null = null;
  let pumpedSession: number | null = null;
  let detaching: Promise<void> = Promise.resolve();

  const writeQuietly = (fields: LogFields): boolean => {
    try {
      options.write(fields);
      return true;
    } catch {
      return false;
    }
  };

  const reportState = (line: StateLine): void => {
    if (lastReported?.state === line.state && lastReported.reason === line.reason) {
      return;
    }
    lastReported = line;
    writeQuietly({
      ...describeState(line),
      "dry_run.sample_rate": settings.sampleRate,
      "dry_run.dropped_total": droppedTotal,
      "dry_run.unreported_total": unreportedTotal,
    });
  };

  const finishRunning = (): void => {
    captures.releaseEvidence(running?.held ?? NOTHING_HELD);
    running = null;
  };

  const clearWork = (): void => {
    const cleared = captures.abandonAll() + waitingRuns.length + Number(running !== null);
    droppedTotal += cleared;
    unreportedTotal += cleared + droppedRuns.length;
    finishRunning();
    for (const { settled } of waitingRuns) {
      captures.releaseEvidence(settled.held);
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

  const breaker = createBreaker(limits, clock, (reason) => {
    if (phase === "on") {
      stop("tripped", { state: "tripped", reason });
    }
  });

  const noteDropped = (identity: RunIdentity, reason: DropReason): void => {
    droppedTotal += 1;
    if (droppedRuns.length >= limits.queuedStatuses) {
      unreportedTotal += 1;
      return;
    }
    droppedRuns.push({ kind: "dropped", identity, detail: reason.detail, status: reason.status });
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

  const shedWaitingRuns = (): void => {
    if (waitingRuns.length === 0) {
      return;
    }
    const now = clock.elapsedMs();
    const isShortOfMemory = residentBytes() > limits.residentBytes;
    const reasonToSkip = (queuedMs: number): DropReason | null => {
      if (queuedMs > limits.queueWaitMs) {
        return { detail: null, status: "dropped_stale" };
      }
      if (isShortOfMemory) {
        return { detail: "resident_memory", status: "dropped_memory" };
      }
      return null;
    };
    waitingRuns = waitingRuns.filter(({ queuedAtMs, settled }) => {
      const reason = reasonToSkip(now - queuedAtMs);
      if (!reason) {
        return true;
      }
      captures.releaseEvidence(settled.held);
      noteDropped(identityOfReady(settled), reason);
      return false;
    });
  };

  const noteSlice = (sliceMs: number): void => {
    breaker.noteSlice(sliceMs);
    shedWaitingRuns();
  };

  const compareWaitingRun = async (
    comparing: Replay,
    isStopped: () => boolean,
  ): Promise<RunComparison | null> => {
    const waiting = waitingRuns.shift();
    if (!waiting) {
      return null;
    }
    const { queuedAtMs, settled } = waiting;
    const identity = identityOfReady(settled);
    running = { identity, held: settled.held };
    const comparison = await compareRun(settled.capture, {
      ...comparing,
      queuedMs: clock.elapsedMs() - queuedAtMs,
      slices: { clock, isStopped, limits, onSlice: noteSlice },
    });
    if (isStopped()) {
      throw new DryRunStoppedError();
    }
    captures.releaseEvidence(settled.held);
    running = { identity, held: NOTHING_HELD };
    return comparison;
  };

  const writeRecord = async (
    { parts, summary }: RunRecord,
    isStopped: () => boolean,
  ): Promise<void> => {
    for (const part of parts) {
      shedWaitingRuns();
      await lines.writePaced(part, isStopped);
    }
    shedWaitingRuns();
    await lines.writePaced({
      ...summary,
      "dry_run.dropped_total": droppedTotal,
      "dry_run.unreported_total": unreportedTotal,
      "dry_run.resident_mb": Math.round(residentBytes() / BYTES_PER_MEGABYTE),
    }, isStopped);
  };

  const processWaitingRun = async (comparing: Replay, isStopped: () => boolean): Promise<void> => {
    shedWaitingRuns();
    const comparison = await compareWaitingRun(comparing, isStopped);
    if (!comparison) {
      return;
    }
    await writeRecord(comparison.record, isStopped);
    finishRunning();
    noteResult(comparison.result);
  };

  const forgetDroppedRun = (dropped: DroppedRun): void => {
    droppedRuns = droppedRuns.filter((noted) => noted !== dropped);
  };

  const reportDroppedRun = async (comparing: Replay, isStopped: () => boolean): Promise<void> => {
    const [dropped] = droppedRuns;
    if (!dropped) {
      return;
    }
    try {
      await writeRecord(comparing.engine.composeStatusRecord({
        capture: dropped.identity,
        status: dropped.status,
        detail: dropped.detail,
      }), isStopped);
      forgetDroppedRun(dropped);
    } catch (error) {
      if (error instanceof DryRunStoppedError) {
        throw error;
      }
      forgetDroppedRun(dropped);
      unreportedTotal += 1;
      if (dropped.status !== "recorder_failed") {
        breaker.noteFailure();
      }
    }
  };

  const noteInterruptedRun = (): void => {
    const interrupted = running?.identity;
    finishRunning();
    if (interrupted) {
      noteDropped(interrupted, { detail: "not_written", status: "recorder_failed" });
    }
  };

  const hasWork = (): boolean => droppedRuns.length > 0 || waitingRuns.length > 0;

  const pump = async (comparing: Replay, startedSession: number): Promise<void> => {
    const isStopped = hasEnded(startedSession);
    while (!isStopped() && hasWork()) {
      try {
        await processWaitingRun(comparing, isStopped);
        await reportDroppedRun(comparing, isStopped);
      } catch (error) {
        if (error instanceof DryRunStoppedError || isStopped()) {
          return;
        }
        noteInterruptedRun();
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

  const detachWaitingRun = async (waiting: WaitingRun): Promise<void> => {
    try {
      const capture = await runInSlices(
        detachCapture(waiting.settled.capture),
        startSliceMeter(),
        {
          clock,
          isStopped: () => !waitingRuns.includes(waiting),
          limits,
          onSlice: breaker.noteSlice,
        },
      );
      waiting.settled = { ...waiting.settled, capture };
    } catch (error) {
      if (!(error instanceof DryRunStoppedError)) {
        breaker.noteFailure();
      }
    }
  };

  const queueRun = (settled: ReadyCapture): void => {
    const waiting: WaitingRun = { queuedAtMs: clock.elapsedMs(), settled };
    waitingRuns.push(waiting);
    wakePump();
    clock.after(0, () => {
      detaching = detaching.then(() => detachWaitingRun(waiting));
    });
  };

  const enqueue = (settled: SettledCapture): void => {
    if (settled.kind === "ready" && waitingRuns.length < limits.queuedRuns) {
      queueRun(settled);
      return;
    }
    if (settled.kind === "dropped") {
      noteDropped(settled.identity, settled);
    } else {
      captures.releaseEvidence(settled.held);
      noteDropped(identityOfReady(settled), { detail: null, status: "dropped_queue_full" });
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
      shedWaitingRuns();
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
    try {
      applyReading(reading);
    } catch {
      breaker.noteFailure();
    }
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
    const interrupted = waitingRuns.map(({ settled }) => identityOfReady(settled));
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
        if (writeQuietly(summary)) {
          unreportedTotal -= 1;
        }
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
