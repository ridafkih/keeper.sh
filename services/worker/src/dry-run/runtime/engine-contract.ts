import type {
  DryRunWork,
  Fingerprinter,
  KitRun,
  MappedRun,
  MappingOutcome,
  PhaseTimings,
  RunCapture,
  RunRecord,
  RunStatus,
} from "../contract";

interface RunRecordRequest {
  readonly asOf: Date;
  readonly capture: RunCapture;
  readonly fingerprinter: Fingerprinter;
  readonly kit: KitRun;
  readonly mapped: MappedRun;
  readonly timings: PhaseTimings;
}

interface LiveOnlyRecordRequest {
  readonly asOf: Date;
  readonly capture: RunCapture;
  readonly detail: string | null;
  readonly fingerprinter: Fingerprinter;
  readonly status: Exclude<RunStatus, "compared">;
  readonly timings: PhaseTimings;
}

interface StatusRecordRequest {
  readonly capture: Pick<RunCapture, "runId" | "jobId" | "calendarId" | "userId" | "skipReason">;
  readonly detail: string | null;
  readonly status: Exclude<RunStatus, "compared">;
}

interface DryRunEngine {
  readonly composeLiveOnlyRecord: (request: LiveOnlyRecordRequest) => DryRunWork<RunRecord>;
  readonly composeRunRecord: (request: RunRecordRequest) => DryRunWork<RunRecord>;
  readonly composeStatusRecord: (request: StatusRecordRequest) => RunRecord;
  readonly createFingerprinter: (encryptionKey: string) => Fingerprinter;
  readonly mapRunCapture: (capture: RunCapture, asOf: Date) => DryRunWork<MappingOutcome>;
  readonly planMappedRun: (mapped: MappedRun) => DryRunWork<KitRun>;
}

export type { DryRunEngine };
