import type { MappedEvents } from "./events";
import type { ReadRun } from "./read-run";
import type { RunScope } from "./run-scope";

const standingSubstitutions = [
  "live_content_hash",
  "live_copy_matching",
  "text_left_out",
  "times_as_utc_spans",
  "claimed_copy_time_from_mapping",
  "versions_constant",
  "coverage_age_not_refused",
] as const;

const whenTrue = (condition: boolean, substitution: string): readonly string[] => {
  if (!condition) {
    return [];
  }
  return [substitution];
};

const substitutionsOf = (
  scope: RunScope,
  run: ReadRun,
  events: MappedEvents,
): readonly string[] => {
  const verified = scope.context.sources.filter((source) => source.window);
  return [
    ...standingSubstitutions,
    ...whenTrue(events.foldedAvailabilityCount > 0, "availability_folded_to_destination"),
    ...whenTrue(events.declinedByGoogleCount > 0, "working_elsewhere_planned_for_google"),
    ...whenTrue(
      run.ledger.hasDuplicate("mapping"),
      "duplicate_mappings_would_refuse_destination",
    ),
    ...whenTrue(run.ledger.hasDuplicate("event"), "duplicate_events_would_stay_unwritten"),
    ...whenTrue(
      verified.some((source) => source.recordedAt && source.recordedAt > scope.asOf),
      "coverage_recorded_at_clamped",
    ),
    ...whenTrue(
      verified.some((source) => !source.recordedAt),
      "coverage_recorded_at_assumed",
    ),
  ];
};

export { standingSubstitutions, substitutionsOf };
