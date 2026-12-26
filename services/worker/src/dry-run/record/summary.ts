import type {
  DestinationReadContext,
  DestinationRunFinish,
  SourceAuthorityRecord,
} from "@keeper.sh/sync";
import type { SyncRunDecision } from "@keeper.sh/calendar";
import type {
  Fingerprinter,
  KitRun,
  LogFields,
  LogValue,
  PhaseTimings,
  RunCapture,
  RunStatus,
  SetAsideReason,
} from "../contract";
import type { PlanDigests } from "./digests";
import type { KitCatalog, KitPlan } from "./kit-plan";
import type { LivePlan } from "./live-plan";
import { RECORD_SCHEMA } from "./parts";
import type { RowSelection } from "./row-selection";
import type { RowVerdict } from "./row-verdict";
import {
  encodedBytes,
  epochSeconds,
  errorClassToken,
  isoInstant,
  joinKey,
  presentFields,
  reasonToken,
  recordId,
} from "./safe-values";
import { checkCodes, labels, setAsideCauses } from "./vocabulary";

const MAX_LOGGED_SOURCES = 100;
const MAX_SOURCE_BYTES = 6 * 1024;
const MAX_LOGGED_OVER_BUDGET_IDS = 50;
const MAX_LOGGED_TOKENS = 50;
const FOREIGN_REPORTING_PROVIDER = "outlook";
const SECONDS_PER_DAY = 86_400;
const OAUTH_STALE_SECONDS = 14 * SECONDS_PER_DAY;
const POLLED_STALE_SECONDS = 2 * SECONDS_PER_DAY;

type OptionalFields = Readonly<Record<string, LogValue | null>>;
type StatusCapture = Pick<
  RunCapture,
  "runId" | "jobId" | "calendarId" | "userId" | "skipReason"
>;

interface UncomparedOutcome {
  readonly detail: string | null;
  readonly status: Exclude<RunStatus, "compared">;
}

interface RowFactTotals {
  readonly coveredMappings: number;
  readonly setAside: readonly SetAsideReason[];
}

interface SummaryRequest {
  readonly rowFacts: RowFactTotals;
  readonly capture: RunCapture;
  readonly context: DestinationReadContext;
  readonly decision: SyncRunDecision;
  readonly foreignRemoteCount: number;
  readonly substitutions: readonly string[];
  readonly kit: KitRun | null;
  readonly uncompared: UncomparedOutcome | null;
  readonly kitPlan: KitPlan | null;
  readonly livePlan: LivePlan;
  readonly verdicts: readonly RowVerdict[];
  readonly selection: RowSelection;
  readonly digests: PlanDigests;
  readonly partCount: number;
  readonly fingerprinter: Fingerprinter;
  readonly timings: PhaseTimings;
  readonly asOf: Date;
}

const liveFieldBySyncEventKey = {
  "events.add_failed": "add_failed",
  "events.added": "added",
  "events.remove_failed": "remove_failed",
  "events.removed": "removed",
  "events.unrecorded_deleted": "undone",
  "events.update_fallbacks": "update_fallbacks",
  "events.updated": "updated",
  flushed: "flushed",
} as const;

const errorNamingStatuses: ReadonlySet<RunStatus> = new Set([
  "kit_failed",
  "live_read_failed",
  "recorder_failed",
]);

const detailToken = (status: RunStatus, detail: string): string => {
  if (errorNamingStatuses.has(status) && detail !== "not_written") {
    return errorClassToken(detail);
  }
  return reasonToken(detail);
};

const identityFields = (
  capture: StatusCapture,
  status: RunStatus,
  detail: string | null,
): OptionalFields => ({
  "calendar.id": joinKey(capture.calendarId),
  "dry_run.schema": RECORD_SCHEMA,
  "dry_run.status": status,
  "dry_run.status_detail": detail && detailToken(status, detail),
  "job.id": joinKey(capture.jobId),
  "operation.name": "sync-dry-run.summary",
  "operation.type": "internal",
  "sync.run_id": joinKey(capture.runId),
  "user.id": joinKey(capture.userId),
});

const contextFields = (
  { capture, context, decision, foreignRemoteCount, kit, asOf, rowFacts }: SummaryRequest,
): OptionalFields => {
  const coveredMappingCount = (): number | null => {
    if (!kit) {
      return null;
    }
    return rowFacts.coveredMappings;
  };
  const readMode = (): string => {
    if (decision.scope.authoritativeMappingIds) {
      return "targeted";
    }
    return "full";
  };
  return {
    "dry_run.aggregate_window.end": isoInstant(context.authoritativeWindow?.timeMax),
    "dry_run.aggregate_window.start": isoInstant(context.authoritativeWindow?.timeMin),
    "dry_run.as_of": isoInstant(asOf),
    "dry_run.began_at": isoInstant(capture.beganAt),
    "dry_run.counts.foreign_remote": foreignRemoteCount,
    "dry_run.foreign_remote_reported":
      foreignRemoteCount > 0
      || context.destination.provider === FOREIGN_REPORTING_PROVIDER
        && !decision.scope.authoritativeMappingIds,
    "dry_run.counts.local_events": decision.localEvents.length,
    "dry_run.counts.mappings": decision.existingMappings.length,
    "dry_run.counts.remote_events": decision.remoteEvents.length,
    "dry_run.covered_mapping_count": coveredMappingCount(),
    "dry_run.read_mode": readMode(),
    "dry_run.released_at": isoInstant(capture.releasedAt),
    "dry_run.requested_window.end": isoInstant(context.requestedWindow.timeMax),
    "dry_run.requested_window.start": isoInstant(context.requestedWindow.timeMin),
    "provider.account_id": joinKey(context.destination.accountId),
    "provider.name": reasonToken(context.destination.provider),
  };
};

const leftOutFields = (
  { eventReadDiagnostics: diagnostics, suppressedNativeDuplicateCount }: DestinationReadContext,
  fingerprinter: Fingerprinter,
): OptionalFields => ({
  "dry_run.left_out.empty_time_range": diagnostics.emptyTimeRangeCount,
  "dry_run.left_out.excluded_by_policy": diagnostics.excludedBySyncPolicyCount,
  "dry_run.left_out.inverted_time_range": diagnostics.invertedTimeRangeCount,
  "dry_run.left_out.missing_uid": diagnostics.missingSourceEventUidCount,
  "dry_run.left_out.native_duplicates": suppressedNativeDuplicateCount,
  "dry_run.left_out.outside_window": diagnostics.outsideReconciliationWindowCount,
  "dry_run.left_out.over_budget_series": diagnostics.overBudgetSourceEventStateIds.length,
  "dry_run.left_out.withheld_overrides": diagnostics.withheldOverrideEventStateIds?.length ?? 0,
  "dry_run.over_budget_event_state_ids": diagnostics.overBudgetSourceEventStateIds
    .slice(0, MAX_LOGGED_OVER_BUDGET_IDS)
    .map((id) => recordId(id, fingerprinter)),
});

const refusalsBySource = (kit: KitRun | null): ReadonlyMap<string, string> => {
  if (kit?.kind !== "planned") {
    return new Map();
  }
  return new Map(
    kit.catalog.coverage.flatMap(({ refusal, sourceCalendar }): [string, string][] => {
      if (refusal === null) {
        return [];
      }
      return [[sourceCalendar.calendar.value, refusal]];
    }),
  );
};

const encodeSource = (
  source: SourceAuthorityRecord,
  refusal: string | null,
  request: SummaryRequest,
): string => {
  const recordedAt = epochSeconds(source.recordedAt);
  const asOf = epochSeconds(request.asOf);
  let age: number | null = null;
  if (recordedAt !== null && asOf !== null) {
    age = asOf - recordedAt;
  }
  return JSON.stringify(presentFields({
    id: recordId(source.sourceCalendarId, request.fingerprinter),
    start: epochSeconds(source.window?.timeMin),
    end: epochSeconds(source.window?.timeMax),
    recorded_at: recordedAt,
    age,
    would_be_stale: (age ?? 0) > OAUTH_STALE_SECONDS,
    would_be_stale_if_polled: (age ?? 0) > POLLED_STALE_SECONDS,
    refusal: refusal && reasonToken(refusal),
  }));
};

const sourceFields = (request: SummaryRequest): OptionalFields => {
  const refusals = refusalsBySource(request.kit);
  const { sources } = request.context;
  const isRefused = (source: SourceAuthorityRecord): boolean =>
    refusals.has(source.sourceCalendarId) || source.window === null;
  const refused = sources.filter((source) => isRefused(source));
  const refusedFirst = [...refused, ...sources.filter((source) => !isRefused(source))];
  const logged = new Map<SourceAuthorityRecord, string>();
  let occupied = 0;
  for (const source of refusedFirst.slice(0, MAX_LOGGED_SOURCES)) {
    const encoded = encodeSource(
      source,
      refusals.get(source.sourceCalendarId) ?? null,
      request,
    );
    occupied += encodedBytes(encoded);
    if (occupied > MAX_SOURCE_BYTES) {
      break;
    }
    logged.set(source, encoded);
  }
  return {
    "dry_run.sources": sources.flatMap((source) => logged.get(source) ?? []),
    "dry_run.sources_logged": logged.size,
    "dry_run.sources_refused": refused.length,
    "dry_run.sources_total": sources.length,
  };
};

const observedLiveFields = (finish: DestinationRunFinish | null): OptionalFields => {
  const fields: Record<string, LogValue> = {};
  for (const [key, field] of Object.entries(liveFieldBySyncEventKey)) {
    const value = finish?.syncEvent?.[key];
    if (typeof value === "boolean" || typeof value === "number" && Number.isFinite(value)) {
      fields[`dry_run.live.${field}`] = value;
    }
  }
  const outcome = finish?.syncEvent?.outcome;
  if (typeof outcome === "string") {
    fields["dry_run.live.outcome"] = reasonToken(outcome);
  }
  if (finish?.errorName) {
    fields["dry_run.live.error_name"] = errorClassToken(finish.errorName);
  }
  return fields;
};

const livePlanFields = ({ mappingUpdates, operations }: SyncRunDecision): OptionalFields => {
  const removals = operations.filter(({ type }) => type === "remove").length;
  const unclaimed = operations.filter(
    (operation) => operation.type === "remove" && !operation.mappingId,
  ).length;
  return {
    "dry_run.live.bookkeeping": mappingUpdates.length,
    "dry_run.live.planned_create": operations.filter(({ type }) => type === "add").length,
    "dry_run.live.planned_delete": removals - unclaimed,
    "dry_run.live.planned_unclaimed_delete": unclaimed,
    "dry_run.live.planned_write": operations.filter(({ type }) => type === "replace").length,
  };
};

const kitPlanFields = (catalog: KitCatalog): OptionalFields => {
  const retiredFor = (cause: KitCatalog["retirements"][number]["cause"]): number =>
    catalog.retirements.filter((retirement) => retirement.cause === cause).length;
  const recreations = catalog.creations.filter(
    ({ explanation }) => explanation?.mirrorId,
  ).length;
  return {
    "dry_run.kit.caveats": catalog.caveats,
    "dry_run.kit.conflict": catalog.conflicts.length,
    "dry_run.kit.create": catalog.creations.length - recreations,
    "dry_run.kit.delete": catalog.deletions.filter(({ origin }) => origin === "tombstone").length,
    "dry_run.kit.recreate": recreations,
    "dry_run.kit.replace": catalog.replacements.length,
    "dry_run.kit.retire_outside_window": retiredFor("outsideMirrorWindow"),
    "dry_run.kit.retire_unclaimed": retiredFor("unclaimedCopy"),
    "dry_run.kit.retire_unmapped_source": retiredFor("sourceNoLongerMapped"),
    "dry_run.kit.unresolved": catalog.unresolved.length,
    "dry_run.kit.update": catalog.updates.length,
  };
};

const tallyOf = <Name extends string>(
  prefix: string,
  names: readonly Name[],
  observed: readonly Name[],
): Record<string, number> => {
  const tally = Object.fromEntries(names.map((name) => [`${prefix}.${name}`, 0]));
  for (const name of observed) {
    tally[`${prefix}.${name}`] = (tally[`${prefix}.${name}`] ?? 0) + 1;
  }
  return tally;
};

const everyRowIsLabelledOnce = (tally: Record<string, number>, rowCount: number): boolean =>
  Object.values(tally).reduce((total, count) => total + count, 0) === rowCount;

const everyLiveOperationIsAccounted = ({ decision, livePlan }: SummaryRequest): boolean =>
  livePlan.rows.size + livePlan.unaccounted
    === decision.operations.length + decision.mappingUpdates.length;

const everyVerdictIsReported = (request: SummaryRequest): boolean =>
  request.verdicts.filter(({ liveAction }) => liveAction !== "none").length
    === request.livePlan.rows.size;

const comparisonFields = (request: SummaryRequest): OptionalFields => {
  const { kitPlan, livePlan, rowFacts, verdicts } = request;
  const labelTally = tallyOf("dry_run.labels", labels, verdicts.map(({ label }) => label));
  const fields: Record<string, LogValue> = {
    ...labelTally,
    ...tallyOf("dry_run.set_aside", setAsideCauses, rowFacts.setAside),
    ...tallyOf("dry_run.checks.live", checkCodes, verdicts.flatMap(({ liveChecks }) => liveChecks)),
    "dry_run.digest.live": request.digests.live,
    "dry_run.live_plan_unaccounted": livePlan.unaccounted,
    "dry_run.live_reason_mismatch": livePlan.reasonMismatch,
    "dry_run.rows_considered": verdicts.length,
    "dry_run.sum_ok": everyRowIsLabelledOnce(labelTally, verdicts.length)
      && everyLiveOperationIsAccounted(request)
      && everyVerdictIsReported(request),
  };
  if (kitPlan) {
    Object.assign(
      fields,
      tallyOf("dry_run.checks.kit", checkCodes, verdicts.flatMap(({ kitChecks }) => kitChecks)),
      {
        "dry_run.digest.kit": request.digests.kit,
        "dry_run.kit_plan_unaccounted": kitPlan.unaccounted,
        "dry_run.kit_unresolved_unaccounted": kitPlan.unresolvedUnaccounted,
      },
    );
  }
  return fields;
};

const roundedMs = (duration: number): number => Math.round(duration * 100) / 100;

const costFields = ({
  partCount,
  selection,
  timings,
  verdicts,
}: SummaryRequest): OptionalFields => ({
  "dry_run.complete": selection.everyNotableRowLogged,
  "dry_run.longest_slice_ms": roundedMs(timings.longestSliceMs),
  "dry_run.map_ms": roundedMs(timings.mapMs),
  "dry_run.parts_total": partCount,
  "dry_run.plan_ms": roundedMs(timings.planMs),
  "dry_run.queued_ms": roundedMs(timings.queuedMs),
  "dry_run.rows_logged": selection.logged.length,
  "dry_run.rows_omitted": verdicts.length - selection.logged.length,
  "dry_run.rows_total": verdicts.length,
});

const uncomparedOutcomeOf = (kit: KitRun): UncomparedOutcome | null => {
  switch (kit.kind) {
    case "refused": {
      return { detail: kit.reason, status: "kit_refused" };
    }
    case "failed": {
      return { detail: kit.errorName, status: "kit_failed" };
    }
    default: {
      return null;
    }
  }
};

const kitFields = (kit: KitRun | null): OptionalFields => {
  if (kit?.kind !== "planned") {
    return {};
  }
  return kitPlanFields(kit.catalog);
};

const zeroMeansAbsent = /^dry_run\.(?:checks|kit|labels|left_out|set_aside)\./;

const withoutZeroTallies = (fields: LogFields): LogFields =>
  Object.fromEntries(
    Object.entries(fields).filter(([name, value]) => value !== 0 || !zeroMeansAbsent.test(name)),
  );

const composeSummary = (request: SummaryRequest): LogFields => {
  const detail = request.uncompared?.detail ?? null;
  const status = request.uncompared?.status ?? "compared";
  return withoutZeroTallies(presentFields({
    ...identityFields(request.capture, status, detail),
    ...contextFields(request),
    ...sourceFields(request),
    ...leftOutFields(request.context, request.fingerprinter),
    ...livePlanFields(request.decision),
    ...observedLiveFields(request.capture.finish),
    ...kitFields(request.kit),
    ...comparisonFields(request),
    ...costFields(request),
    "dry_run.parsing_tested": false,
    "dry_run.reads_tested": false,
    "dry_run.substitutions": request.substitutions
      .slice(0, MAX_LOGGED_TOKENS)
      .map((name) => reasonToken(name)),
    "dry_run.versions_tested": false,
    "dry_run.writes_tested": false,
    "dry_run.zero_counts_omitted": true,
  }));
};

const composeStatusSummary = (
  capture: StatusCapture,
  status: RunStatus,
  detail: string | null,
): LogFields => presentFields(identityFields(capture, status, detail ?? capture.skipReason));

export { composeStatusSummary, composeSummary, uncomparedOutcomeOf };
export type { StatusCapture, SummaryRequest, UncomparedOutcome };
