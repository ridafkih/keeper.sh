import type {
  EventMapping,
  MaterializedSyncableEvent,
  ObservedProviderWrite,
  PendingChanges,
  RemoteEvent,
  SyncRunDecision,
} from "@keeper.sh/calendar";
import type { DestinationReadContext, DestinationRunFinish } from "@keeper.sh/sync";
import type { Catalog, DestinationSyncInput, ShadowOptions } from "@keeper.sh/sync-shadow";

type DryRunWork<Result> = Generator<undefined, Result, undefined>;
type LogValue = string | number | boolean | readonly string[];
type LogFields = Readonly<Record<string, LogValue>>;

interface RunCapture {
  readonly runId: string;
  readonly jobId: string;
  readonly calendarId: string;
  readonly userId: string;
  readonly beganAt: Date;
  readonly releasedAt: Date;
  readonly skipReason: string | null;
  readonly context: DestinationReadContext | null;
  readonly decision: SyncRunDecision | null;
  readonly writes: readonly ObservedProviderWrite[];
  readonly recorded: readonly PendingChanges[];
  readonly finish: DestinationRunFinish | null;
}

type RowKind = "mapping" | "event" | "copy";
type RowKey = `${RowKind}:${string}`;
type SetAsideReason =
  | "duplicateIdentity"
  | "duplicateDeleteId"
  | "invalidTime"
  | "ambiguousCopy";
type RowFact =
  | "in_requested"
  | "in_source"
  | "in_aggregate"
  | "behind_aggregate"
  | "source_present"
  | "source_mapped"
  | "source_verified"
  | "withheld"
  | "source_beyond_window"
  | "source_hash_unknown"
  | "availability_folded"
  | "copy_covered"
  | "copy_present"
  | "copy_shared"
  | "uid_claimed"
  | "match_exact"
  | "match_legacy_uid"
  | "baseline_unknown";
type EventLeftOutBy =
  | "missing_uid"
  | "native_duplicate"
  | "native_duplicate_in_series"
  | "over_budget_series"
  | "sync_policy";
type DriftedField = "content" | "availability" | "time";

interface RowSeed {
  readonly key: RowKey;
  readonly mapping: EventMapping | null;
  readonly event: MaterializedSyncableEvent | null;
  readonly eventBeyondWindow: MaterializedSyncableEvent | null;
  readonly remote: RemoteEvent | null;
  readonly facts: ReadonlySet<RowFact>;
  readonly sourceBaseline: string | null;
  readonly sourceObserved: string | null;
  readonly copyExpected: string | null;
  readonly copyObserved: string | null;
  readonly drifted: readonly DriftedField[];
  readonly setAside: SetAsideReason | null;
  readonly leftOutBy: EventLeftOutBy | null;
}

interface MappedRun {
  readonly input: DestinationSyncInput;
  readonly options: Omit<ShadowOptions, "plan">;
  readonly rows: readonly RowSeed[];
  readonly foreignRemoteCount: number;
  readonly substitutions: readonly string[];
}

type MappingOutcome =
  | { readonly kind: "mapped"; readonly run: MappedRun }
  | { readonly kind: "unmappable"; readonly reason: string };

type KitRun =
  | { readonly kind: "planned"; readonly catalog: Extract<Catalog, { kind: "cataloged" }> }
  | { readonly kind: "refused"; readonly reason: string }
  | { readonly kind: "failed"; readonly errorName: string };

type RunStatus =
  | "compared"
  | "live_superseded"
  | "sources_changed"
  | "live_read_failed"
  | "live_skipped"
  | "kit_refused"
  | "kit_failed"
  | "skipped_size"
  | "dropped_queue_full"
  | "dropped_memory"
  | "dropped_stale"
  | "dropped_shutdown"
  | "expired"
  | "recorder_failed";

interface RunRecord {
  readonly parts: readonly LogFields[];
  readonly summary: LogFields;
}

interface Fingerprinter {
  readonly of: (domain: "uid" | "delete_id" | "content" | "id", value: string) => string;
}

interface PhaseTimings {
  readonly mapMs: number;
  readonly planMs: number;
  readonly longestSliceMs: number;
  readonly queuedMs: number;
}

export type {
  DriftedField,
  DryRunWork,
  EventLeftOutBy,
  Fingerprinter,
  KitRun,
  LogFields,
  LogValue,
  MappedRun,
  MappingOutcome,
  PhaseTimings,
  RowFact,
  RowKey,
  RowKind,
  RowSeed,
  RunCapture,
  RunRecord,
  RunStatus,
  SetAsideReason,
};
