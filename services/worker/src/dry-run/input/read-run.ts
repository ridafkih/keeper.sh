import type { EventMapping, MaterializedSyncableEvent, RemoteEvent } from "@keeper.sh/calendar";
import { createSyncEventContentHash, matchRemoteEventsToMappings } from "@keeper.sh/calendar";
import type { DryRunWork } from "../contract";
import { recordedCopySpanOf } from "../copy-coverage";
import { textOfEvent } from "../event-text";
import { visitPaced } from "./pacing";
import type { EventSources, RunScope } from "./run-scope";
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
  readonly plannableSources: EventSources;
  readonly writtenEventOf: (
    mapping: EventMapping,
    sourceCalendarId: string | null,
  ) => MaterializedSyncableEvent | null;
  readonly sharesItsCopy: (mapping: EventMapping) => boolean;
}

const slotOf = (
  sourceCalendarId: string,
  owner: { readonly eventStateId?: string | null; readonly startTime: Date; readonly endTime: Date },
): string =>
  JSON.stringify([
    sourceCalendarId,
    owner.eventStateId ?? null,
    owner.startTime.getTime(),
    owner.endTime.getTime(),
  ]);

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
  const sourceByEventId = new Map<string, string>();
  const sourceByStateId = new Map<string, string>();
  const eventBySlot = new Map<string, MaterializedSyncableEvent>();
  const mappingsByDeleteId = new Map<string, number>();
  const plannableSources: EventSources = { byEventId: sourceByEventId, byStateId: sourceByStateId };

  yield* visitPaced(scope.decision.localEvents, (event) => {
    eventsById.set(event.id, event);
    if (!liesWhereTheSourceIsKnown(scope, event)) {
      return;
    }
    plannableById.set(event.id, event);
    plannableEvents.add(event);
    sourceByEventId.set(event.id, event.calendarId);
    if (event.eventStateId) {
      sourceByStateId.set(event.eventStateId, event.calendarId);
    }
    const hasUsableTimes = isCanonicalSpan(event);
    ledger.claim("event", {
      sourceCalendarId: event.calendarId,
      uid: eventUidOf(event),
      span: event,
      hasUsableTimes,
    });
    if (hasUsableTimes) {
      contentHashById.set(event.id, createSyncEventContentHash(event));
      eventBySlot.set(slotOf(event.calendarId, event), event);
    }
  }, textOfEvent);

  const remoteByMappingId = matchRemoteEventsToMappings(
    [...scope.decision.existingMappings],
    [...scope.decision.remoteEvents],
  );
  yield;

  const copyDeleteIdOf = (mapping: EventMapping): string =>
    remoteByMappingId.get(mapping.id)?.deleteId ?? mapping.deleteIdentifier;

  const writtenEventOf: ReadRun["writtenEventOf"] = (mapping, sourceCalendarId) => {
    let event = plannableById.get(mapping.syncEventId) ?? null;
    if (!event && mapping.eventStateId !== null && sourceCalendarId !== null) {
      event = eventBySlot.get(slotOf(sourceCalendarId, mapping)) ?? null;
    }
    if (!event || contentHashById.get(event.id) !== mapping.syncEventHash) {
      return null;
    }
    return event;
  };

  yield* visitPaced(scope.decision.existingMappings, (mapping) => {
    const deleteId = copyDeleteIdOf(mapping);
    mappingsByDeleteId.set(deleteId, (mappingsByDeleteId.get(deleteId) ?? 0) + 1);
    const sourceCalendarId = linkedSourceOf(scope, mapping, plannableSources);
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
    plannableSources,
    writtenEventOf,
    sharesItsCopy: (mapping) => (mappingsByDeleteId.get(copyDeleteIdOf(mapping)) ?? 0) > 1,
  };
};

export { mappingTimesAreUsable, readRun };
export type { ReadRun };
