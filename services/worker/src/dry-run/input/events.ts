import type { StoredSourceEvent } from "@keeper.sh/sync-shadow";
import type { DryRunWork, RowSeed } from "../contract";
import { isFoldedBy } from "./availability";
import { eventFactsOf } from "./facts";
import { storedSourceEventOf } from "./kit-rows";
import { visitPaced } from "./pacing";
import type { ReadRun } from "./read-run";
import type { RunScope } from "./run-scope";
import { eventUidOf } from "./run-scope";

interface MappedEvents {
  readonly rows: readonly RowSeed[];
  readonly storedSourceEvents: readonly StoredSourceEvent[];
  readonly foldedAvailabilityCount: number;
  readonly declinedByGoogleCount: number;
}

const mapEvents = function* mapEvents(scope: RunScope, run: ReadRun): DryRunWork<MappedEvents> {
  const rows: RowSeed[] = [];
  const storedSourceEvents: StoredSourceEvent[] = [];
  const mappedEventIds = new Set(
    scope.decision.existingMappings.map((mapping) => mapping.syncEventId),
  );
  let foldedAvailabilityCount = 0;
  let declinedByGoogleCount = 0;

  yield* visitPaced(scope.decision.localEvents, (event) => {
    const isPlannable = run.plannableEvents.has(event);
    const setAside = run.ledger.reasonFor(event.calendarId, eventUidOf(event));
    const sourceObserved = run.contentHashById.get(event.id) ?? null;
    if (!mappedEventIds.has(event.id)) {
      rows.push({
        key: `event:${event.id}`,
        mapping: null,
        event,
        eventBeyondWindow: null,
        remote: null,
        facts: eventFactsOf(scope, event, isPlannable),
        sourceBaseline: null,
        sourceObserved,
        copyExpected: null,
        copyObserved: null,
        drifted: [],
        setAside,
        leftOutBy: null,
      });
    }
    if (!isPlannable || setAside || sourceObserved === null) {
      return;
    }
    storedSourceEvents.push(storedSourceEventOf(scope, event, sourceObserved));
    if (isFoldedBy(event, scope.family)) {
      foldedAvailabilityCount += 1;
    }
    if (scope.family === "google" && event.availability === "workingElsewhere") {
      declinedByGoogleCount += 1;
    }
  });

  return { rows, storedSourceEvents, foldedAvailabilityCount, declinedByGoogleCount };
};

export { mapEvents };
export type { MappedEvents };
