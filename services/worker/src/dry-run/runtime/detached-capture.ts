import type {
  ObservedProviderWrite,
  PendingChanges,
  RemoteEvent,
  SyncOperation,
  SyncRunDecision,
} from "@keeper.sh/calendar";
import type { DryRunWork, RunCapture } from "../contract";
import { TEXT_PER_STEP } from "../event-text";
import { textOfRemote } from "./held-text";

const ITEMS_PER_STEP = 250;

type DetachText = (text: string) => string;

const copyOfText = (text: string): string => {
  const written = JSON.stringify(text);
  return String(JSON.parse(written));
};

const createDetacher = (): DetachText => {
  const copies = new Map<string, string>();
  return (text) => {
    const known = copies.get(text);
    if (typeof known === "string") {
      return known;
    }
    const copy = copyOfText(text);
    copies.set(copy, copy);
    return copy;
  };
};

const mapPaced = function* mapPaced<Item, Mapped>(
  items: readonly Item[],
  map: (item: Item) => Mapped,
  textCopiedFor: (item: Item) => number = () => 0,
): DryRunWork<Mapped[]> {
  const mapped: Mapped[] = [];
  let textSinceRest = 0;
  for (const item of items) {
    mapped.push(map(item));
    textSinceRest += textCopiedFor(item);
    if (mapped.length % ITEMS_PER_STEP === 0 || textSinceRest >= TEXT_PER_STEP) {
      textSinceRest = 0;
      yield;
    }
  }
  yield;
  return mapped;
};

const detachRemote = (remote: RemoteEvent, detach: DetachText): RemoteEvent => {
  const { editableContent } = remote;
  return {
    deleteId: detach(remote.deleteId),
    editableAvailability: remote.editableAvailability,
    editableContentHash: remote.editableContentHash,
    endTime: remote.endTime,
    isKeeperEvent: remote.isKeeperEvent,
    startTime: remote.startTime,
    supportedAvailabilities: remote.supportedAvailabilities,
    uid: detach(remote.uid),
    ...(editableContent && {
      editableContent: {
        description: detach(editableContent.description),
        isAllDay: editableContent.isAllDay,
        location: detach(editableContent.location),
        summary: detach(editableContent.summary),
      },
    }),
  };
};

const detachOperation = (operation: SyncOperation, detach: DetachText): SyncOperation => {
  if (operation.type === "add") {
    return operation;
  }
  return { ...operation, deleteId: detach(operation.deleteId), uid: detach(operation.uid) };
};

const detachWrite = (write: ObservedProviderWrite, detach: DetachText): ObservedProviderWrite => {
  if (write.kind === "delete") {
    return { ...write, deleteIds: write.deleteIds.map((deleteId) => detach(deleteId)) };
  }
  if (write.kind === "update") {
    return {
      ...write,
      updates: write.updates.map((update) => ({ ...update, deleteId: detach(update.deleteId) })),
    };
  }
  return write;
};

const detachChanges = (changes: PendingChanges, detach: DetachText): PendingChanges => ({
  ...changes,
  ...(changes.updates && {
    updates: changes.updates.map((update) => ({
      ...update,
      deleteIdentifier: detach(update.deleteIdentifier),
    })),
  }),
});

const detachDecision = function* detachDecision(
  decision: SyncRunDecision,
  detach: DetachText,
): DryRunWork<SyncRunDecision> {
  return {
    ...decision,
    mappingUpdates: yield* mapPaced(decision.mappingUpdates, (update) => ({
      ...update,
      deleteIdentifier: detach(update.deleteIdentifier),
    })),
    operations: yield* mapPaced(
      decision.operations,
      (operation) => detachOperation(operation, detach),
    ),
    remoteEvents: yield* mapPaced(
      decision.remoteEvents,
      (remote) => detachRemote(remote, detach),
      textOfRemote,
    ),
  };
};

const detachCapture = function* detachCapture(capture: RunCapture): DryRunWork<RunCapture> {
  const { decision } = capture;
  if (!decision) {
    return capture;
  }
  const detach = createDetacher();
  return {
    ...capture,
    decision: yield* detachDecision(decision, detach),
    recorded: yield* mapPaced(capture.recorded, (changes) => detachChanges(changes, detach)),
    writes: yield* mapPaced(capture.writes, (write) => detachWrite(write, detach)),
  };
};

export { detachCapture };
