import type { EventMapping, MaterializedSyncableEvent, RemoteEvent } from "@keeper.sh/calendar";
import type { RowFact } from "../contract";
import { isFoldedBy } from "./availability";
import { recordedCopySpanOf } from "./copy-state";
import type { RunScope } from "./run-scope";
import { insideWindow, sourceWindowOf } from "./run-scope";
import type { TimeSpan } from "./times";

type FactCheck = readonly [RowFact, boolean];

const factsWhere = (checks: readonly FactCheck[]): ReadonlySet<RowFact> =>
  new Set(checks.flatMap(([fact, holds]) => {
    if (!holds) {
      return [];
    }
    return [fact];
  }));

const behindAggregateWindow = (scope: RunScope, span: TimeSpan): boolean => {
  const { authoritativeWindow, requestedWindow } = scope.context;
  if (!authoritativeWindow || insideWindow(span, authoritativeWindow)) {
    return false;
  }
  return insideWindow(span, {
    timeMin: requestedWindow.timeMin,
    timeMax: authoritativeWindow.timeMin,
  });
};

const placementChecks = (scope: RunScope, span: TimeSpan): readonly FactCheck[] => [
  ["in_requested", insideWindow(span, scope.context.requestedWindow)],
  ["in_aggregate", insideWindow(span, scope.context.authoritativeWindow)],
  ["behind_aggregate", behindAggregateWindow(scope, span)],
];

const sourceChecks = (
  scope: RunScope,
  span: TimeSpan,
  sourceCalendarId: string | null,
): readonly FactCheck[] => {
  const source = scope.sources.get(sourceCalendarId ?? "") ?? null;
  return [
    ["in_source", insideWindow(span, sourceWindowOf(scope, sourceCalendarId))],
    ["source_mapped", source !== null],
    ["source_verified", (source?.window ?? null) !== null],
  ];
};

const matchedExactly = (mapping: EventMapping, remote: RemoteEvent): boolean =>
  remote.uid === mapping.destinationEventUid && remote.deleteId === mapping.deleteIdentifier;

const isWithheld = (scope: RunScope, eventStateId: string | null | undefined): boolean =>
  scope.withheldStateIds.has(eventStateId ?? "")
  || scope.withheldOverrideStateIds.has(eventStateId ?? "");

const copyWasLookedFor = (
  scope: RunScope,
  mapping: EventMapping,
  remote: RemoteEvent | null,
): boolean =>
  scope.context.authoritativeMappingIds?.has(mapping.id)
    ?? (remote !== null || insideWindow(recordedCopySpanOf(mapping), scope.context.requestedWindow));

interface MappingFactsRequest {
  readonly mapping: EventMapping;
  readonly event: MaterializedSyncableEvent | null;
  readonly remote: RemoteEvent | null;
  readonly sourceObserved: string | null;
  readonly wasReadBeyondItsWindow: boolean;
  readonly sharesItsCopy: boolean;
}

const mappingFactsOf = (scope: RunScope, request: MappingFactsRequest): ReadonlySet<RowFact> => {
  const { event, mapping, remote, sharesItsCopy, sourceObserved, wasReadBeyondItsWindow } = request;
  return factsWhere([
    ...placementChecks(scope, mapping),
    ...sourceChecks(scope, mapping, mapping.sourceCalendarId),
    ["source_present", event !== null],
    ["source_beyond_window", wasReadBeyondItsWindow],
    ["withheld", isWithheld(scope, mapping.eventStateId)],
    ["source_hash_unknown", mapping.syncEventHash === null],
    ["availability_folded", event !== null && isFoldedBy(event, scope.family)],
    ["copy_covered", copyWasLookedFor(scope, mapping, remote)],
    ["copy_present", remote !== null],
    ["copy_shared", sharesItsCopy],
    ["match_exact", remote !== null && matchedExactly(mapping, remote)],
    ["match_legacy_uid", remote !== null && !matchedExactly(mapping, remote)],
    [
      "baseline_unknown",
      typeof mapping.remoteContentHash !== "string"
        && sourceObserved !== null
        && sourceObserved !== mapping.syncEventHash,
    ],
  ]);
};

const eventFactsOf = (
  scope: RunScope,
  event: MaterializedSyncableEvent,
  isPlannable: boolean,
): ReadonlySet<RowFact> =>
  factsWhere([
    ...placementChecks(scope, event),
    ...sourceChecks(scope, event, event.calendarId),
    ["source_present", isPlannable],
    ["source_beyond_window", !isPlannable],
    ["withheld", isWithheld(scope, event.eventStateId)],
    ["availability_folded", isFoldedBy(event, scope.family)],
  ]);

const copyFactsOf = (
  scope: RunScope,
  remote: RemoteEvent,
  uidIsClaimed: boolean,
): ReadonlySet<RowFact> =>
  factsWhere([
    ...placementChecks(scope, remote),
    ["copy_covered", scope.context.authoritativeMappingIds === null],
    ["copy_present", true],
    ["uid_claimed", uidIsClaimed],
  ]);

export { copyFactsOf, eventFactsOf, mappingFactsOf };
