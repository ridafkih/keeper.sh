import type { MaterializedSyncableEvent, RemoteEvent, SyncRunDecision } from "@keeper.sh/calendar";
import { lengthOf, textOfEvent } from "../event-text";

const textOfRemote = ({ editableContent }: RemoteEvent): number =>
  lengthOf([editableContent?.summary, editableContent?.description, editableContent?.location]);

const textOfLocalEvents = (events: readonly MaterializedSyncableEvent[]): number => {
  const countedStates = new Set<string>();
  let characters = 0;
  for (const event of events) {
    const { eventStateId = event.id } = event;
    if (!countedStates.has(eventStateId)) {
      characters += textOfEvent(event);
    }
    countedStates.add(eventStateId);
  }
  return characters;
};

const textCharactersOf = (decision: SyncRunDecision | null): number => {
  if (!decision) {
    return 0;
  }
  return decision.remoteEvents.reduce(
    (total, remote) => total + textOfRemote(remote),
    textOfLocalEvents(decision.localEvents),
  );
};

export { textCharactersOf, textOfRemote };
