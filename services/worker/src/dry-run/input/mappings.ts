import type { EventMapping, MaterializedSyncableEvent, RemoteEvent } from "@keeper.sh/calendar";
import type { RemoteEvent as KitEvent } from "@keeper.sh/sync-protocol";
import type { RetirableMirror } from "@keeper.sh/sync-reconcile";
import type { MirrorRow, WithheldSourceEvent } from "@keeper.sh/sync-shadow";
import type { DryRunWork, EventLeftOutBy, RowSeed, SetAsideReason } from "../contract";
import { textOfEvent } from "../event-text";
import type { CopyComparison } from "./copy-state";
import { compareCopy } from "./copy-state";
import { mappingFactsOf } from "./facts";
import { claimedCopyOf, mirrorRowOf, retirableMirrorOf } from "./kit-rows";
import { leftOutLookupOf } from "./left-out";
import { visitPaced } from "./pacing";
import type { ReadRun } from "./read-run";
import { mappingTimesAreUsable } from "./read-run";
import type { RunScope } from "./run-scope";
import { calendarKeyOf, linkedSourceOf, mirrorUidOf } from "./run-scope";

interface MappedMappings {
  readonly rows: readonly RowSeed[];
  readonly mirrors: readonly MirrorRow[];
  readonly unlinkedMirrors: readonly RetirableMirror[];
  readonly copies: readonly KitEvent[];
  readonly withheld: readonly WithheldSourceEvent[];
  readonly keptUids: ReadonlySet<string>;
}

const setAsideReasonOf = (
  run: ReadRun,
  mapping: EventMapping,
  sourceCalendarId: string | null,
  uid: string,
): SetAsideReason | null => {
  if (sourceCalendarId !== null) {
    return run.ledger.reasonFor(sourceCalendarId, uid);
  }
  if (!mappingTimesAreUsable(mapping, run.remoteByMappingId.get(mapping.id) ?? null)) {
    return "invalidTime";
  }
  return null;
};

const comparisonOf = (
  mapping: EventMapping,
  writtenEvent: MaterializedSyncableEvent | null,
  remote: RemoteEvent | null,
  setAside: SetAsideReason | null,
): CopyComparison | null => {
  if (setAside === "invalidTime") {
    return null;
  }
  return compareCopy(mapping, writtenEvent, remote);
};

const mapMappings = function* mapMappings(
  scope: RunScope,
  run: ReadRun,
): DryRunWork<MappedMappings> {
  const rows: RowSeed[] = [];
  const mirrors: MirrorRow[] = [];
  const unlinkedMirrors: RetirableMirror[] = [];
  const copies: KitEvent[] = [];
  const keptUids = new Set<string>();
  const withheldBySeries = new Map<string, WithheldSourceEvent>();

  const eventLeftOutBy = leftOutLookupOf(scope.context);

  const shieldWhenWithheld = (mapping: EventMapping, sourceCalendarId: string): void => {
    const { eventStateId } = mapping;
    if (!eventStateId || !scope.withheldStateIds.has(eventStateId)) {
      return;
    }
    withheldBySeries.set(JSON.stringify([sourceCalendarId, eventStateId]), {
      sourceCalendar: calendarKeyOf(scope, sourceCalendarId),
      event: {
        uid: { kind: "eventUid", value: eventStateId },
        id: null,
        reason: "recurrenceBudgetExceeded",
      },
    });
  };

  const textHashedForCopy = (mapping: EventMapping): number => {
    if (typeof mapping.remoteContentHash === "string") {
      return 0;
    }
    const sourceCalendarId = linkedSourceOf(scope, mapping, run.plannableSources);
    return textOfEvent(run.writtenEventOf(mapping, sourceCalendarId));
  };

  yield* visitPaced(scope.decision.existingMappings, (mapping) => {
    const sourceCalendarId = linkedSourceOf(scope, mapping, run.plannableSources);
    const uid = mirrorUidOf(mapping, run.eventsById);
    const setAside = setAsideReasonOf(run, mapping, sourceCalendarId, uid);
    const event = run.plannableById.get(mapping.syncEventId) ?? null;
    const remote = run.remoteByMappingId.get(mapping.id) ?? null;
    const writtenEvent = run.writtenEventOf(mapping, sourceCalendarId);
    const comparison = comparisonOf(mapping, writtenEvent, remote, setAside);
    let eventBeyondWindow: MaterializedSyncableEvent | null = null;
    let leftOutBy: EventLeftOutBy | null = null;
    if (!event) {
      eventBeyondWindow = run.eventsById.get(mapping.syncEventId) ?? null;
      leftOutBy = eventLeftOutBy(mapping);
    }
    const sourceObserved = run.contentHashById.get(event?.id ?? "") ?? null;
    rows.push({
      key: `mapping:${mapping.id}`,
      mapping,
      event,
      eventBeyondWindow,
      remote,
      facts: mappingFactsOf(scope, {
        mapping,
        event,
        remote,
        lastWrittenIsKnown: writtenEvent !== null || typeof mapping.remoteContentHash === "string",
        sharesItsCopy: run.sharesItsCopy(mapping),
        wasReadBeyondItsWindow: eventBeyondWindow !== null,
      }),
      sourceBaseline: mapping.syncEventHash,
      sourceObserved,
      copyExpected: comparison?.expected ?? null,
      copyObserved: comparison?.observed ?? null,
      drifted: comparison?.drifted ?? [],
      setAside,
      leftOutBy,
    });
    if (setAside || !comparison) {
      return;
    }
    keptUids.add(mapping.destinationEventUid);
    if (remote) {
      copies.push(claimedCopyOf(scope, { mapping, event, remote, comparison }));
    }
    if (sourceCalendarId === null) {
      unlinkedMirrors.push(retirableMirrorOf(mapping));
      return;
    }
    mirrors.push(
      mirrorRowOf(scope, { mapping, sourceCalendarId, uid, expectedCopy: comparison.expected }),
    );
    shieldWhenWithheld(mapping, sourceCalendarId);
  }, textHashedForCopy);

  return {
    rows,
    mirrors,
    unlinkedMirrors,
    copies,
    withheld: [...withheldBySeries.values()],
    keptUids,
  };
};

export { mapMappings };
export type { MappedMappings };
