import type { ChangeListing, RemoteEvent as KitEvent } from "@keeper.sh/sync-protocol";
import type { DestinationCoverage } from "@keeper.sh/sync-reconcile";
import type { RunScope } from "./run-scope";
import { calendarKeyOf } from "./run-scope";
import { timeWindowOf } from "./times";

const nothingWithheld = {
  withheld: { sample: [], total: 0 },
  selfAuthored: { sample: [], total: 0 },
  unrepresentable: { sample: [], total: 0 },
  pagesFetched: 0,
} as const;

const destinationListingOf = (scope: RunScope, events: readonly KitEvent[]): ChangeListing => {
  const calendar = calendarKeyOf(scope, scope.context.destination.calendarId);
  const window = timeWindowOf(scope.context.requestedWindow);
  const listingScope = { calendar, window, expandRecurrences: false };
  if (scope.context.authoritativeMappingIds) {
    return {
      kind: "partial",
      scope: listingScope,
      events,
      withheld: [],
      continuation: { kind: "continuation", value: "targetedRead", scope: listingScope },
      diagnostics: nothingWithheld,
    };
  }
  return {
    kind: "snapshot",
    scope: listingScope,
    coverage: { covered: window, calendar },
    events,
    removals: [],
    withheld: [],
    cursor: null,
    diagnostics: nothingWithheld,
  };
};

const destinationReadOf = (scope: RunScope): DestinationCoverage => {
  const { authoritativeMappingIds } = scope.context;
  if (authoritativeMappingIds) {
    return { kind: "namedMirrors", ids: authoritativeMappingIds };
  }
  return { kind: "wholeWindow" };
};

export { destinationListingOf, destinationReadOf };
