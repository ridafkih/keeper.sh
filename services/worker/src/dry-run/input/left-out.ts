import type { EventMapping } from "@keeper.sh/calendar";
import type { DestinationReadContext } from "@keeper.sh/sync";
import type { EventLeftOutBy } from "../contract";

type LeftOutLookup = (mapping: EventMapping) => EventLeftOutBy | null;

const leftOutLookupOf = (context: DestinationReadContext): LeftOutLookup => {
  const { eventReadDiagnostics: diagnostics, suppressedNativeDuplicateEventIds = [] } = context;
  const suppressedEventIds = new Set(suppressedNativeDuplicateEventIds);
  const reasonByStateId = new Map<string, EventLeftOutBy>();
  const remember = (stateIds: readonly string[] | undefined, reason: EventLeftOutBy): void => {
    for (const stateId of stateIds ?? []) {
      reasonByStateId.set(stateId, reason);
    }
  };
  remember(diagnostics.missingSourceEventUidEventStateIds, "missing_uid");
  remember(diagnostics.excludedBySyncPolicyEventStateIds, "sync_policy");
  remember(diagnostics.overBudgetSourceEventStateIds, "over_budget_series");
  remember(diagnostics.withheldOverrideEventStateIds, "over_budget_series");
  return (mapping) => {
    if (suppressedEventIds.has(mapping.syncEventId)) {
      return "native_duplicate";
    }
    return reasonByStateId.get(mapping.eventStateId ?? mapping.syncEventId) ?? null;
  };
};

export { leftOutLookupOf };
