import type { EventMapping } from "@keeper.sh/calendar";
import type { DestinationReadContext } from "@keeper.sh/sync";
import type { EventLeftOutBy } from "../contract";

type LeftOutLookup = (mapping: EventMapping) => EventLeftOutBy | null;

interface SeriesSlot {
  readonly eventStateId: string | null;
  readonly startTime: Date;
}

const slotKeyOf = ({ eventStateId, startTime }: SeriesSlot): string =>
  JSON.stringify([eventStateId, startTime.getTime()]);

const leftOutLookupOf = (context: DestinationReadContext): LeftOutLookup => {
  const { eventReadDiagnostics: diagnostics, suppressedNativeDuplicates = [] } = context;
  const suppressedEventIds = new Set(suppressedNativeDuplicates.map(({ eventId }) => eventId));
  const suppressedStateIds = new Set(
    suppressedNativeDuplicates.map(({ eventStateId }) => eventStateId),
  );
  const reasonByStateId = new Map<string, EventLeftOutBy>();
  const reasonBySlot = new Map<string, EventLeftOutBy>();
  const remember = (stateIds: readonly string[] | undefined, reason: EventLeftOutBy): void => {
    for (const stateId of stateIds ?? []) {
      reasonByStateId.set(stateId, reason);
    }
  };
  const rememberSlots = (
    slots: readonly SeriesSlot[] | undefined,
    reason: EventLeftOutBy,
  ): void => {
    for (const slot of slots ?? []) {
      reasonBySlot.set(slotKeyOf(slot), reason);
    }
  };
  remember(diagnostics.missingSourceEventUidEventStateIds, "missing_uid");
  remember(diagnostics.excludedBySyncPolicyEventStateIds, "sync_policy");
  remember(diagnostics.overBudgetSourceEventStateIds, "over_budget_series");
  remember(diagnostics.withheldOverrideEventStateIds, "over_budget_series");
  rememberSlots(suppressedNativeDuplicates, "native_duplicate");
  rememberSlots(diagnostics.excludedOverrideSlots, "sync_policy");

  const reasonForItsSeries = (mapping: EventMapping): EventLeftOutBy | null => {
    if (mapping.eventStateId === null) {
      return null;
    }
    const slotReason = reasonBySlot.get(slotKeyOf(mapping));
    if (slotReason) {
      return slotReason;
    }
    if (suppressedStateIds.has(mapping.eventStateId)) {
      return "native_duplicate_in_series";
    }
    return null;
  };

  return (mapping) => {
    if (suppressedEventIds.has(mapping.syncEventId)) {
      return "native_duplicate";
    }
    return reasonByStateId.get(mapping.eventStateId ?? mapping.syncEventId)
      ?? reasonForItsSeries(mapping);
  };
};

export { leftOutLookupOf };
export type { LeftOutLookup };
