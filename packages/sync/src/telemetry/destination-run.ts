import type {
  DestinationRunRecord,
  DestinationWrite,
  EventMapping,
  IdentifierHasher,
  MaterializedSyncableEvent,
} from "@keeper.sh/calendar";
import type { CompletedSpan, SpanAttributes, SpanEventRecord } from "@keeper.sh/otelemetry/tracing";
import type { MappedSource, MappingDestination } from "./mapping-context";

/*
 * Write events ride the span they belong to instead of becoming spans, and a first
 * sync can make thousands of them, so each span keeps a bounded head and a count of
 * what it left out.
 */
const WRITE_EVENTS_PER_SPAN = 50;
const MAPPING_SPAN_NAME = "mapping sync";
const WRITE_EVENT_NAME = "destination write";

type RunOutcome = "backed_off" | "failed" | "ok" | "partial" | "throttled";

interface BackoffState {
  failureCount: number;
  nextAttemptAt: Date | null;
}

interface DestinationRunTelemetry {
  backoff: BackoffState;
  destination: MappingDestination;
  excludedBySource: Record<string, number>;
  existingMappings: Pick<EventMapping, "id" | "sourceCalendarId">[];
  hashIdentifier: IdentifierHasher;
  localEvents: Pick<MaterializedSyncableEvent, "calendarId" | "eventStateId" | "id">[];
  outcome: RunOutcome;
  run: DestinationRunRecord;
  sources: MappedSource[];
  startTime: number;
  userId: string;
}

interface DescribedDestinationRun {
  destinationAttributes: SpanAttributes;
  destinationEvents: SpanEventRecord[];
  mappingSpans: CompletedSpan[];
}

const describeWrite = (write: DestinationWrite, hashIdentifier: IdentifierHasher): SpanEventRecord => ({
  attributes: {
    "keeper.write.op": write.operation,
    "keeper.write.uid_hash": hashIdentifier(write.destinationUid),
    "keeper.write.echo_diff_fields": write.echoDiffFields,
    ...(write.mirrorOf && { "keeper.write.mirror_of": write.mirrorOf }),
  },
  name: WRITE_EVENT_NAME,
});

const describeWrites = (
  writes: DestinationWrite[],
  hashIdentifier: IdentifierHasher,
): { attributes: SpanAttributes; events: SpanEventRecord[] } => ({
  attributes: { "keeper.run.write_events_dropped": Math.max(writes.length - WRITE_EVENTS_PER_SPAN, 0) },
  events: writes.slice(0, WRITE_EVENTS_PER_SPAN).map((write) => describeWrite(write, hashIdentifier)),
});

const describeBackoff = (backoff: BackoffState, outcome: RunOutcome): SpanAttributes => ({
  "keeper.run.outcome": outcome,
  "keeper.calendar.failure_count": backoff.failureCount,
  ...(backoff.nextAttemptAt && { "keeper.calendar.backoff_until": backoff.nextAttemptAt.toISOString() }),
});

const countOperations = (writes: DestinationWrite[]): SpanAttributes => ({
  "keeper.run.created": writes.filter((write) => write.operation === "create").length,
  "keeper.run.updated": writes.filter((write) => write.operation === "update").length,
  "keeper.run.deleted": writes.filter((write) => write.operation === "delete").length,
});

const describeStaleReasons = (
  run: DestinationRunRecord,
  sourceCalendarId: string,
): SpanAttributes =>
  Object.fromEntries(
    Object.entries(run.staleReasonsBySource.get(sourceCalendarId) ?? {})
      .map(([reason, count]) => [`keeper.run.stale_reasons.${reason}`, count]),
  );

const describeMappingSpan = (
  telemetry: DestinationRunTelemetry,
  source: MappedSource,
): CompletedSpan => {
  const writes = telemetry.run.writes.filter((write) => write.sourceCalendarId === source.calendarId);
  const sourceEvents = telemetry.localEvents.filter((event) => event.calendarId === source.calendarId);
  const unchanged = telemetry.existingMappings.filter((mapping) =>
    mapping.sourceCalendarId === source.calendarId
    && !telemetry.run.touchedMappingIds.has(mapping.id)).length;
  const { attributes: writeAttributes, events } = describeWrites(writes, telemetry.hashIdentifier);
  return {
    attributes: {
      "keeper.user.id": telemetry.userId,
      ...(source.mappingId && { "keeper.mapping.id": source.mappingId }),
      "keeper.mapping.inherited": source.mappingId === null,
      "keeper.mapping.direction_pair": source.directionPair,
      "keeper.source.calendar.id": source.calendarId,
      "keeper.source.provider": source.provider,
      "keeper.source.kind": source.kind,
      "keeper.dest.calendar.id": telemetry.destination.calendarId,
      "keeper.dest.provider": telemetry.destination.provider,
      "keeper.run.source_events": sourceEvents.length,
      "keeper.run.instances_expanded": sourceEvents
        .filter((event) => typeof event.eventStateId === "string" && event.eventStateId !== event.id)
        .length,
      "keeper.run.skipped_filtered": telemetry.excludedBySource[source.calendarId] ?? 0,
      ...countOperations(writes),
      "keeper.run.unchanged": unchanged,
      ...describeStaleReasons(telemetry.run, source.calendarId),
      ...describeBackoff(telemetry.backoff, telemetry.outcome),
      ...writeAttributes,
    },
    events,
    failed: telemetry.outcome === "failed",
    name: MAPPING_SPAN_NAME,
    startTime: telemetry.startTime,
  };
};

const describeDestinationRun = (telemetry: DestinationRunTelemetry): DescribedDestinationRun => {
  const mappedSourceIds = new Set(telemetry.sources.map((source) => source.calendarId));
  const unattributedWrites = telemetry.run.writes.filter((write) =>
    write.sourceCalendarId === null || !mappedSourceIds.has(write.sourceCalendarId));
  const { attributes: writeAttributes, events } = describeWrites(
    unattributedWrites,
    telemetry.hashIdentifier,
  );
  return {
    destinationAttributes: {
      "keeper.dest.provider": telemetry.destination.provider,
      "keeper.run.mappings": telemetry.sources.length,
      ...countOperations(telemetry.run.writes),
      "keeper.run.unattributed_deleted": unattributedWrites
        .filter((write) => write.operation === "delete").length,
      ...describeBackoff(telemetry.backoff, telemetry.outcome),
      ...writeAttributes,
    },
    destinationEvents: events,
    mappingSpans: telemetry.sources.map((source) => describeMappingSpan(telemetry, source)),
  };
};

export { WRITE_EVENTS_PER_SPAN, describeDestinationRun };
export type { BackoffState, DestinationRunTelemetry, RunOutcome };
