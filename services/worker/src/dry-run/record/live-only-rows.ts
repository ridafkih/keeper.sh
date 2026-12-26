import type { EventMapping, RemoteEvent, SyncRunDecision } from "@keeper.sh/calendar";
import { matchRemoteEventsToMappings } from "@keeper.sh/calendar";
import type { DryRunWork, RowFact, RowSeed } from "../contract";
import { copyWasLookedFor } from "../copy-coverage";
import { visitPaced } from "./pace";

interface LiveOnlyRows {
  readonly foreignRemoteCount: number;
  readonly rows: readonly RowSeed[];
}

const nothingKnown = {
  copyExpected: null,
  copyObserved: null,
  drifted: [],
  event: null,
  eventBeyondWindow: null,
  facts: new Set(),
  leftOutBy: null,
  mapping: null,
  remote: null,
  setAside: null,
  sourceBaseline: null,
  sourceObserved: null,
} as const satisfies Omit<RowSeed, "key">;

const copyFactsOf = (
  { scope }: SyncRunDecision,
  mapping: EventMapping,
  remote: RemoteEvent | null,
): ReadonlySet<RowFact> => {
  const facts = new Set<RowFact>();
  const readScope = {
    mappingIdsReadById: scope.authoritativeMappingIds ?? null,
    requestedWindow: scope.requestedWindow,
  };
  if (copyWasLookedFor(readScope, mapping, remote)) {
    facts.add("copy_covered");
  }
  if (remote) {
    facts.add("copy_present");
  }
  return facts;
};

const listLiveOnlyRows = function* listLiveOnlyRows(
  decision: SyncRunDecision,
): DryRunWork<LiveOnlyRows> {
  const { existingMappings, localEvents, remoteEvents } = decision;
  const rows: RowSeed[] = [];
  const eventsById = new Map(localEvents.map((event) => [event.id, event]));
  const mappedEventIds = new Set(existingMappings.map(({ syncEventId }) => syncEventId));
  const remoteByMappingId = matchRemoteEventsToMappings([...existingMappings], [...remoteEvents]);
  const claimedCopies = new Set(remoteByMappingId.values());
  let foreignRemoteCount = 0;
  yield;

  yield* visitPaced(existingMappings, (mapping) => {
    const remote = remoteByMappingId.get(mapping.id) ?? null;
    rows.push({
      ...nothingKnown,
      event: eventsById.get(mapping.syncEventId) ?? null,
      facts: copyFactsOf(decision, mapping, remote),
      key: `mapping:${mapping.id}`,
      mapping,
      remote,
      sourceBaseline: mapping.syncEventHash,
    });
  });
  yield* visitPaced(localEvents, (event) => {
    if (!mappedEventIds.has(event.id)) {
      rows.push({ ...nothingKnown, event, key: `event:${event.id}` });
    }
  });
  yield* visitPaced(remoteEvents.entries(), ([position, remote]) => {
    if (claimedCopies.has(remote)) {
      return;
    }
    if (!remote.isKeeperEvent) {
      foreignRemoteCount += 1;
      return;
    }
    rows.push({
      ...nothingKnown,
      facts: new Set(["copy_present"]),
      key: `copy:${position}`,
      remote,
    });
  });
  return { foreignRemoteCount, rows };
};

export { listLiveOnlyRows };
