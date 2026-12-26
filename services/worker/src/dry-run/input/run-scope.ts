import type {
  EventMapping,
  MaterializedSyncableEvent,
  SyncRunDecision,
  SyncWindow,
} from "@keeper.sh/calendar";
import { overlapsTimeWindow } from "@keeper.sh/calendar";
import type { DestinationReadContext, SourceAuthorityRecord } from "@keeper.sh/sync";
import type { CalendarKey } from "@keeper.sh/sync-protocol";
import type { ProviderFamily } from "./capabilities";
import type { TimeSpan } from "./times";

interface RunScope {
  readonly context: DestinationReadContext;
  readonly decision: SyncRunDecision;
  readonly family: ProviderFamily;
  readonly asOf: Date;
  readonly sources: ReadonlyMap<string, SourceAuthorityRecord>;
  readonly withheldStateIds: ReadonlySet<string>;
  readonly withheldOverrideStateIds: ReadonlySet<string>;
}

interface RunScopeRequest {
  readonly context: DestinationReadContext;
  readonly decision: SyncRunDecision;
  readonly family: ProviderFamily;
  readonly asOf: Date;
}

interface EventSources {
  readonly byEventId: ReadonlyMap<string, string>;
  readonly byStateId: ReadonlyMap<string, string>;
}

const runScopeOf = (request: RunScopeRequest): RunScope => ({
  ...request,
  sources: new Map(request.context.sources.map((source) => [source.sourceCalendarId, source])),
  withheldStateIds: new Set(request.context.eventReadDiagnostics.overBudgetSourceEventStateIds),
  withheldOverrideStateIds: new Set(
    request.context.eventReadDiagnostics.withheldOverrideEventStateIds,
  ),
});

const calendarKeyOf = (scope: RunScope, calendarId: string): CalendarKey => ({
  provider: scope.family,
  account: { kind: "accountId", value: scope.context.destination.accountId },
  calendar: { kind: "calendarId", value: calendarId },
});

const insideWindow = (span: TimeSpan, window: SyncWindow | null): boolean =>
  window !== null && overlapsTimeWindow(span, window.timeMin, window.timeMax);

const sourceWindowOf = (scope: RunScope, sourceCalendarId: string | null): SyncWindow | null => {
  if (sourceCalendarId === null) {
    return scope.context.requestedWindow;
  }
  const source = scope.sources.get(sourceCalendarId);
  if (!source) {
    return scope.context.requestedWindow;
  }
  return source.window;
};

const sourceOfSeries = (
  scope: RunScope,
  mapping: EventMapping,
  { byStateId }: EventSources,
): string | null => {
  const sourceCalendarId = byStateId.get(mapping.eventStateId ?? "") ?? null;
  if (!insideWindow(mapping, sourceWindowOf(scope, sourceCalendarId))) {
    return null;
  }
  return sourceCalendarId;
};

const anySourceThatCanShield = (scope: RunScope, mapping: EventMapping): string | null => {
  if (!scope.withheldStateIds.has(mapping.eventStateId ?? "")) {
    return null;
  }
  const [firstSource] = scope.sources.keys();
  return firstSource ?? null;
};

const linkedSourceOf = (
  scope: RunScope,
  mapping: EventMapping,
  plannableSources: EventSources,
): string | null => {
  const sourceCalendarId = mapping.sourceCalendarId
    ?? plannableSources.byEventId.get(mapping.syncEventId)
    ?? sourceOfSeries(scope, mapping, plannableSources)
    ?? anySourceThatCanShield(scope, mapping);
  if (sourceCalendarId === null || !scope.sources.has(sourceCalendarId)) {
    return null;
  }
  return sourceCalendarId;
};

const eventUidOf = (event: MaterializedSyncableEvent): string => event.eventStateId ?? event.id;

const mirrorUidOf = (
  mapping: EventMapping,
  eventsById: ReadonlyMap<string, MaterializedSyncableEvent>,
): string => {
  const event = eventsById.get(mapping.syncEventId);
  if (event) {
    return eventUidOf(event);
  }
  return mapping.eventStateId ?? `mapping:${mapping.syncEventId}`;
};

export {
  calendarKeyOf,
  eventUidOf,
  insideWindow,
  linkedSourceOf,
  mirrorUidOf,
  runScopeOf,
  sourceWindowOf,
};
export type { EventSources, RunScope };
