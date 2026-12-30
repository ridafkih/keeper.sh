import type { DryRunWork, RowKey, RowSeed } from "../contract";
import { epochSeconds } from "./safe-values";
import { visitPaced } from "./pace";

interface EventSpan {
  readonly start: number;
  readonly end: number;
}

interface RowIndex {
  readonly mappingRow: (mappingId: string) => RowSeed | null;
  readonly eventRow: (eventId: string) => RowSeed | null;
  readonly mappingRowsOfEvent: (eventId: string) => readonly RowSeed[];
  readonly copyRowsOfRemote: (uid: string, deleteId: string) => readonly RowSeed[];
  readonly rowOfCopyId: (copyId: string) => RowSeed | null;
  readonly spanOfEvent: (eventId: string | null) => EventSpan | null;
  readonly mappingRowsSharingCopyWith: (row: RowSeed) => readonly RowSeed[];
  readonly contentOfEvent: (eventId: string) => string | null;
  readonly sameSlotEventOf: (mappingKey: RowKey) => string | null;
  readonly sameSlotMappingOf: (eventId: string) => RowSeed | null;
}

interface SlotOwner {
  readonly eventStateId?: string | null;
  readonly startTime: Date;
  readonly endTime: Date;
}

const appendTo = <Key, Value>(groups: Map<Key, Value[]>, key: Key, value: Value): void => {
  const group = groups.get(key);
  if (group) {
    group.push(value);
    return;
  }
  groups.set(key, [value]);
};

const spanOf = (event: RowSeed["event"]): EventSpan | null => {
  const start = epochSeconds(event?.startTime);
  const end = epochSeconds(event?.endTime);
  if (start === null || end === null) {
    return null;
  }
  return { end, start };
};

const seriesKeyOf = ({ event, mapping }: RowSeed): string => {
  if (mapping) {
    return mapping.eventStateId ?? `mapping:${mapping.id}`;
  }
  return event?.eventStateId ?? event?.id ?? "";
};

const slotKeyOf = (owner: SlotOwner): string | null => {
  const start = epochSeconds(owner.startTime);
  const end = epochSeconds(owner.endTime);
  if (!owner.eventStateId || start === null || end === null) {
    return null;
  }
  return `${owner.eventStateId}\u0000${start}\u0000${end}`;
};

const remoteKeyOf = (uid: string, deleteId: string): string => `${uid}\u0000${deleteId}`;

const copyDeleteIdOf = ({ mapping, remote }: RowSeed): string =>
  remote?.deleteId ?? mapping?.deleteIdentifier ?? "";

const indexRows = function* indexRows(rows: readonly RowSeed[]): DryRunWork<RowIndex> {
  const rowByKey = new Map<string, RowSeed>();
  const mappingRowsByEvent = new Map<string, RowSeed[]>();
  const copyRowsByRemote = new Map<string, RowSeed[]>();
  const contentByEvent = new Map<string, string>();
  const spanByEvent = new Map<string, EventSpan>();
  const mappingRowsByCopy = new Map<string, RowSeed[]>();
  const vacatedBySlot = new Map<string, RowSeed[]>();

  yield* visitPaced(rows, (row) => {
    rowByKey.set(row.key, row);
    const span = spanOf(row.event);
    if (row.event && span) {
      spanByEvent.set(row.event.id, span);
    }
    if (row.event && row.sourceObserved !== null) {
      contentByEvent.set(row.event.id, row.sourceObserved);
    }
    if (!row.mapping) {
      if (row.remote && !row.event) {
        appendTo(copyRowsByRemote, remoteKeyOf(row.remote.uid, row.remote.deleteId), row);
      }
      return;
    }
    appendTo(mappingRowsByEvent, row.mapping.syncEventId, row);
    if (row.facts.has("copy_shared")) {
      appendTo(mappingRowsByCopy, copyDeleteIdOf(row), row);
    }
    const slot = slotKeyOf(row.mapping);
    if (slot !== null && row.setAside === null && !row.facts.has("source_present")) {
      appendTo(vacatedBySlot, slot, row);
    }
  });

  const eventBySameSlotMapping = new Map<RowKey, string>();
  const mappingBySameSlotEvent = new Map<string, RowSeed>();
  yield* visitPaced(rows, (row) => {
    if (row.mapping || !row.event || row.setAside !== null) {
      return;
    }
    const slot = slotKeyOf(row.event);
    if (slot === null) {
      return;
    }
    const mappingRow = vacatedBySlot.get(slot)?.shift();
    if (mappingRow) {
      eventBySameSlotMapping.set(mappingRow.key, row.event.id);
      mappingBySameSlotEvent.set(row.event.id, mappingRow);
    }
  });

  return {
    mappingRow: (mappingId) => rowByKey.get(`mapping:${mappingId}`) ?? null,
    eventRow: (eventId) => rowByKey.get(`event:${eventId}`) ?? null,
    mappingRowsOfEvent: (eventId) => mappingRowsByEvent.get(eventId) ?? [],
    copyRowsOfRemote: (uid, deleteId) => copyRowsByRemote.get(remoteKeyOf(uid, deleteId)) ?? [],
    rowOfCopyId: (copyId) =>
      rowByKey.get(`mapping:${copyId}`)
        ?? rowByKey.get(copyId)
        ?? rowByKey.get(`copy:${copyId}`)
        ?? null,
    spanOfEvent: (eventId) => spanByEvent.get(eventId ?? "") ?? null,
    mappingRowsSharingCopyWith: (row) =>
      (mappingRowsByCopy.get(copyDeleteIdOf(row)) ?? []).filter(({ key }) => key !== row.key),
    contentOfEvent: (eventId) => contentByEvent.get(eventId) ?? null,
    sameSlotEventOf: (mappingKey) => eventBySameSlotMapping.get(mappingKey) ?? null,
    sameSlotMappingOf: (eventId) => mappingBySameSlotEvent.get(eventId) ?? null,
  };
};

export { appendTo, indexRows, seriesKeyOf };
export type { EventSpan, RowIndex };
