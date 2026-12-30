import type { SourceAuthorityRecord } from "@keeper.sh/sync";
import type { StoredSourceCoverage } from "@keeper.sh/sync-shadow";
import type { RunScope } from "./run-scope";
import { calendarKeyOf } from "./run-scope";
import { earlierOf, instantOf, laterOf } from "./times";

const storedCoverageOf = (scope: RunScope, source: SourceAuthorityRecord): StoredSourceCoverage => {
  const calendar = calendarKeyOf(scope, source.sourceCalendarId);
  if (!source.window) {
    return {
      calendar,
      ingestWindowStart: null,
      ingestWindowEnd: null,
      ingestWindowRecordedAt: null,
      historicRange: null,
      futureRange: null,
    };
  }
  const start = instantOf(source.window.timeMin);
  const end = instantOf(source.window.timeMax);
  const split = instantOf(
    earlierOf(laterOf(scope.asOf, source.window.timeMin), source.window.timeMax),
  );
  return {
    calendar,
    ingestWindowStart: start,
    ingestWindowEnd: end,
    ingestWindowRecordedAt: instantOf(earlierOf(source.recordedAt ?? scope.asOf, scope.asOf)),
    historicRange: { start, end: split },
    futureRange: { start: split, end },
  };
};

export { storedCoverageOf };
