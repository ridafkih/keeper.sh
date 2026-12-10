import { describeCalendarRead } from "@keeper.sh/calendar";
import type { IdentifierHasher, RemoteEvent } from "@keeper.sh/calendar";
import {
  addActiveSpanEvents,
  isActiveSpanRecording,
  recordCompletedSpan,
  setActiveSpanAttributes,
} from "@keeper.sh/otelemetry/tracing";
import type { BunSQLDatabase } from "drizzle-orm/bun-sql";
import { describeDestinationRun } from "./destination-run";
import type { BackoffState, DestinationRunTelemetry, RunOutcome } from "./destination-run";
import { readMappedSources } from "./mapping-context";

type DestinationReadScope = "targeted" | "window";

interface RecordDestinationRunOptions extends Omit<DestinationRunTelemetry, "backoff" | "sources"> {
  database: BunSQLDatabase;
  readBackoff: () => Promise<BackoffState>;
  sourceCalendarIds: string[];
}

const recordDestinationRead = (
  remoteEvents: RemoteEvent[],
  scope: DestinationReadScope,
  hashIdentifier: IdentifierHasher,
): void => {
  if (!isActiveSpanRecording()) {
    return;
  }
  const foreignEvents = remoteEvents.filter((event) => !event.isKeeperEvent);
  setActiveSpanAttributes({
    ...describeCalendarRead({
      events: foreignEvents.map((event) => ({ uid: event.uid })),
      hashIdentifier,
      ownDetected: remoteEvents.length - foreignEvents.length,
      ownMethod: "uid_suffix",
    }),
    "keeper.read.scope": scope,
  });
};

const recordBackedOffDestination = (backoff: BackoffState): void => {
  setActiveSpanAttributes({
    "keeper.run.outcome": "backed_off" satisfies RunOutcome,
    "keeper.calendar.failure_count": backoff.failureCount,
    ...(backoff.nextAttemptAt && { "keeper.calendar.backoff_until": backoff.nextAttemptAt.toISOString() }),
  });
};

/*
 * Telemetry must never decide a sync's fate: a failed context lookup is noted on the
 * span and swallowed, because the attempt's verdict has already been applied.
 */
const recordDestinationRun = async (options: RecordDestinationRunOptions): Promise<void> => {
  if (!isActiveSpanRecording()) {
    return;
  }
  try {
    const { database, readBackoff, sourceCalendarIds, ...telemetry } = options;
    const sources = await readMappedSources(database, telemetry.destination, sourceCalendarIds);
    const described = describeDestinationRun({ ...telemetry, backoff: await readBackoff(), sources });
    setActiveSpanAttributes(described.destinationAttributes);
    addActiveSpanEvents(described.destinationEvents);
    for (const mappingSpan of described.mappingSpans) {
      recordCompletedSpan(mappingSpan);
    }
  } catch {
    setActiveSpanAttributes({ "keeper.run.telemetry_incomplete": true });
  }
};

export { recordBackedOffDestination, recordDestinationRead, recordDestinationRun };
export type { DestinationReadScope };
