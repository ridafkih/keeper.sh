import type { CalendarKey, WithheldEvent } from "@keeper.sh/sync-protocol";
import { assertNever } from "@keeper.sh/sync-protocol";
import { calendarKeyString } from "@keeper.sh/sync-reconcile";

const withholdingCounters = [
  "overBudgetRecurrenceSeries",
  "emptyTimeRange",
  "invertedTimeRange",
  "missingSourceEventUid",
  "excludedBySyncPolicy",
  "outsideReconciliationWindow",
  "unparseableStoredPayload",
  "unresolvableTimeZone",
  "supersededRevision",
] as const;
type WithholdingCounter = (typeof withholdingCounters)[number];

interface WithheldSourceEvent {
  readonly sourceCalendar: CalendarKey;
  readonly event: WithheldEvent;
}

interface LocalReadCompleteness {
  readonly withheldCounts: Readonly<Record<WithholdingCounter, number>>;
  readonly withheld: readonly WithheldSourceEvent[];
}

const withheldTotalOf = (completeness: LocalReadCompleteness): number =>
  withholdingCounters.reduce((total, counter) => total + completeness.withheldCounts[counter], 0);

const readIsComplete = (completeness: LocalReadCompleteness): boolean =>
  withheldTotalOf(completeness) === 0;

const countsAgreeWithTheWithheldList = (completeness: LocalReadCompleteness): boolean =>
  withheldTotalOf(completeness) === completeness.withheld.length;

const withheldRules = ["partialListing", "shieldNamedUids"] as const;
type WithheldRule = (typeof withheldRules)[number];

const everyWithheldRowNamesItsUid = (completeness: LocalReadCompleteness): boolean =>
  completeness.withheld.every((withheld) => Boolean(withheld.event.uid?.value));

const readSupportsASnapshot = (
  completeness: LocalReadCompleteness,
  rule: WithheldRule,
): boolean => {
  switch (rule) {
    case "partialListing": {
      return readIsComplete(completeness);
    }
    case "shieldNamedUids": {
      return (
        countsAgreeWithTheWithheldList(completeness) && everyWithheldRowNamesItsUid(completeness)
      );
    }
    default: {
      return assertNever(rule);
    }
  }
};

const withheldFromSource = (
  completeness: LocalReadCompleteness,
  sourceCalendar: CalendarKey,
): readonly WithheldEvent[] => {
  const wanted = calendarKeyString(sourceCalendar);
  return completeness.withheld
    .filter((withheld) => calendarKeyString(withheld.sourceCalendar) === wanted)
    .map((withheld) => withheld.event);
};

export {
  countsAgreeWithTheWithheldList,
  readIsComplete,
  readSupportsASnapshot,
  withheldFromSource,
  withheldRules,
  withheldTotalOf,
  withholdingCounters,
};
export type { LocalReadCompleteness, WithheldRule, WithheldSourceEvent, WithholdingCounter };
