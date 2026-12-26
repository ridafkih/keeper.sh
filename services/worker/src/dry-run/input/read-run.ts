import type { EventMapping, MaterializedSyncableEvent, RemoteEvent } from "@keeper.sh/calendar";
import { createSyncEventContentHash, matchRemoteEventsToMappings } from "@keeper.sh/calendar";
import type { DryRunWork } from "../contract";
import { recordedCopySpanOf } from "./copy-state";
import { visitPaced } from "./pacing";
import type { RunScope } from "./run-scope";
import {
  eventUidOf,
  insideWindow,
  linkedSourceOf,
  mirrorUidOf,
  sourceWindowOf,
} from "./run-scope";
import type { SeriesLedger } from "./set-aside";
import { createSeriesLedger } from "./set-aside";
import { isCanonicalSpan } from "./times";

interface ReadRun {
  readonly eventsById: ReadonlyMap<string, MaterializedSyncableEvent>;
  readonly plannableById: ReadonlyMap<string, MaterializedSyncableEvent>;
  readonly plannableEvents: ReadonlySet<MaterializedSyncableEvent>;
  readonly contentHashById: ReadonlyMap<string, string>;
  readonly remoteByMappingId: ReadonlyMap<string, RemoteEvent>;
  readonly ledger: SeriesLedger;
}

const mappingTimesAreUsable = (mapping: EventMapping, remote: RemoteEvent | null): boolean =>
  isCanonicalSpan(mapping)
  && isCanonicalSpan(recordedCopySpanOf(mapping))
  && (!remote || isCanonicalSpan(remote));

const liesWhereTheSourceIsKnown = (scope: RunScope, event: MaterializedSyncableEvent): boolean =>
  !isCanonicalSpan(event) || insideWindow(event, sourceWindowOf(scope, event.calendarId));

const readRun = function* readRun(scope: RunScope): DryRunWork<ReadRun> {
  const eventsById = new Map<string, MaterializedSyncableEvent>();
  const plannableById = new Map<string, MaterializedSyncableEvent>();
  const plannableEvents = new Set<MaterializedSyncableEvent>();
  const contentHashById = new Map<string, string>();
  const ledger = createSeriesLedger();

  yield* visitPaced(scope.decision.localEvents, (event) => {
    eventsById.set(event.id, event);
    if (!liesWhereTheSourceIsKnown(scope, event)) {
      return;
    }
    plannableById.set(event.id, event);
    plannableEvents.add(event);
    const hasUsableTimes = isCanonicalSpan(event);
    ledger.claim("event", {
      sourceCalendarId: event.calendarId,
      uid: eventUidOf(event),
      span: event,
      hasUsableTimes,
    });
    if (hasUsableTimes) {
      contentHashById.set(event.id, createSyncEventContentHash(event));
    }
  });

  const remoteByMappingId = matchRemoteEventsToMappings(
    [...scope.decision.existingMappings],
    [...scope.decision.remoteEvents],
  );
  yield;

  yield* visitPaced(scope.decision.existingMappings, (mapping) => {
    const sourceCalendarId = linkedSourceOf(scope, mapping);
    if (sourceCalendarId === null) {
      return;
    }
    ledger.claim("mapping", {
      sourceCalendarId,
      uid: mirrorUidOf(mapping, eventsById),
      span: mapping,
      hasUsableTimes: mappingTimesAreUsable(mapping, remoteByMappingId.get(mapping.id) ?? null),
    });
  });

  return {
    eventsById,
    plannableById,
    plannableEvents,
    contentHashById,
    remoteByMappingId,
    ledger,
  };
};

export { mappingTimesAreUsable, readRun };
export type { ReadRun };
