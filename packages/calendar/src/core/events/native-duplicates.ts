import { eventStatesTable } from "@keeper.sh/database/schema";
import { MS_PER_DAY } from "@keeper.sh/constants";
import { and, eq, gte, isNotNull, lt, or } from "drizzle-orm";
import type { BunSQLClient } from "../database-client";
import type { MaterializedSyncableEvent, SyncableEvent } from "../types";
import type { SyncWindow } from "../sync/sync-range";
import { isKeeperEvent } from "./identity";
import {
  getRecurrenceWindowLookbackMilliseconds,
  materializeRecurrenceEvents,
} from "./recurrence-materializer";
import { resolveSeriesUid } from "./series-uid";
import { parseStoredRecurrenceForMaterialization } from "./stored-recurrence";
import type { MaterializedRecurrenceFields } from "./stored-recurrence";

interface NativeEventStateRow {
  endTime: Date;
  exceptionDates: string | null;
  id: string;
  isAllDay: boolean | null;
  recurrenceId: Date | null;
  recurrenceRule: string | null;
  sourceEventUid: string | null;
  startTime: Date;
  startTimeZone: string | null;
}

interface NativeEventParseResult {
  events: SyncableEvent[];
  unparseableSeriesUids: Set<string>;
}

interface NativeOccurrenceIndex {
  occurrenceKeys: ReadonlySet<string>;
  withheldSeriesUids: ReadonlySet<string>;
}

interface PlaceableSeriesExpansion {
  placeableStart: number;
  slots: Set<number>;
}

interface DisplaceableSlotRange {
  end: number;
  start: number;
}

interface NativeDuplicateFilterResult {
  events: MaterializedSyncableEvent[];
  suppressedCount: number;
}

const DUPLICATE_MASTER_THRESHOLD = 1;

const getNativeOccurrenceKey = (
  event: Pick<SyncableEvent, "endTime" | "sourceEventUid" | "startTime">,
): string => JSON.stringify([
  resolveSeriesUid(event.sourceEventUid),
  Math.trunc(event.startTime.getTime() / 1000),
  Math.trunc(event.endTime.getTime() / 1000),
]);

const readNativeEventStates = (
  database: BunSQLClient,
  calendarId: string,
  window: SyncWindow,
): Promise<NativeEventStateRow[]> => database
  .select({
    endTime: eventStatesTable.endTime,
    exceptionDates: eventStatesTable.exceptionDates,
    id: eventStatesTable.id,
    isAllDay: eventStatesTable.isAllDay,
    recurrenceId: eventStatesTable.recurrenceId,
    recurrenceRule: eventStatesTable.recurrenceRule,
    sourceEventUid: eventStatesTable.sourceEventUid,
    startTime: eventStatesTable.startTime,
    startTimeZone: eventStatesTable.startTimeZone,
  })
  .from(eventStatesTable)
  .where(
    and(
      eq(eventStatesTable.calendarId, calendarId),
      or(
        and(
          gte(eventStatesTable.endTime, window.timeMin),
          lt(eventStatesTable.startTime, window.timeMax),
        ),
        isNotNull(eventStatesTable.recurrenceRule),
        isNotNull(eventStatesTable.recurrenceId),
      ),
    ),
  );

const parseNativeRecurrence = (
  row: NativeEventStateRow,
): MaterializedRecurrenceFields | null => {
  try {
    return parseStoredRecurrenceForMaterialization({
      eventId: row.id,
      exceptionDates: row.exceptionDates,
      recurrenceId: row.recurrenceId,
      recurrenceRule: row.recurrenceRule,
    });
  } catch {
    return null;
  }
};

const toNativeEvents = (
  rows: NativeEventStateRow[],
  calendarId: string,
): NativeEventParseResult => {
  const events: SyncableEvent[] = [];
  const unparseableSeriesUids = new Set<string>();

  for (const row of rows) {
    if (!row.sourceEventUid || isKeeperEvent(row.sourceEventUid)) {
      continue;
    }

    const recurrence = parseNativeRecurrence(row);
    if (!recurrence) {
      unparseableSeriesUids.add(row.sourceEventUid);
      continue;
    }

    events.push({
      calendarId,
      calendarName: null,
      calendarUrl: null,
      endTime: row.endTime,
      eventStateId: row.id,
      id: row.id,
      ...(row.isAllDay !== null && { isAllDay: row.isAllDay }),
      ...recurrence,
      sourceEventUid: row.sourceEventUid,
      startTime: row.startTime,
      ...(row.startTimeZone !== null && { startTimeZone: row.startTimeZone }),
      summary: "",
    });
  }

  return { events, unparseableSeriesUids };
};

const getDuplicateMasterSeriesUids = (events: SyncableEvent[]): Set<string> => {
  const masterCountsByUid = new Map<string, number>();

  for (const event of events) {
    if (!event.recurrenceRule || event.recurrenceId) {
      continue;
    }
    const uid = event.sourceEventUid;
    masterCountsByUid.set(uid, (masterCountsByUid.get(uid) ?? 0) + 1);
  }

  const duplicateSeriesUids = new Set<string>();
  for (const [uid, masterCount] of masterCountsByUid) {
    if (masterCount > DUPLICATE_MASTER_THRESHOLD) {
      duplicateSeriesUids.add(uid);
    }
  }

  return duplicateSeriesUids;
};

const getDisplaceableSlotRange = (
  slots: Set<number>,
  window: SyncWindow,
): DisplaceableSlotRange | null => {
  const admittedSlots = [...slots].filter(
    (slot) => slot >= window.timeMin.getTime() && slot < window.timeMax.getTime(),
  );
  if (admittedSlots.length === 0) {
    return null;
  }
  const orderedSlots = admittedSlots.toSorted((first, second) => first - second);
  const [firstSlot = 0] = orderedSlots;
  let lastSlot = firstSlot;
  let widestInterval = MS_PER_DAY;
  for (const slot of orderedSlots) {
    widestInterval = Math.max(widestInterval, slot - lastSlot);
    lastSlot = slot;
  }

  return { end: lastSlot + widestInterval, start: firstSlot - widestInterval };
};

const getUnplaceableSlotSeriesUids = (
  events: SyncableEvent[],
  window: SyncWindow,
): Set<string> => {
  const claimedSlotsByUid = new Map<string, number[]>();
  const masters: SyncableEvent[] = [];

  const addClaimedSlot = (uid: string, slot: number): void => {
    const slots = claimedSlotsByUid.get(uid) ?? [];
    slots.push(slot);
    claimedSlotsByUid.set(uid, slots);
  };

  for (const event of events) {
    if (event.recurrenceId) {
      addClaimedSlot(event.sourceEventUid, event.recurrenceId.getTime());
      continue;
    }
    if (event.recurrenceRule) {
      masters.push(event);
      for (const exceptionDate of event.exceptionDates ?? []) {
        addClaimedSlot(event.sourceEventUid, exceptionDate.getTime());
      }
    }
  }

  const unplaceableSeriesUids = new Set<string>();
  const claimedMasters = masters.filter(
    (master) => claimedSlotsByUid.has(master.sourceEventUid),
  );
  if (claimedMasters.length === 0) {
    return unplaceableSeriesUids;
  }

  const mastersByLookback = new Map<number, SyncableEvent[]>();
  for (const master of claimedMasters) {
    const lookback = getRecurrenceWindowLookbackMilliseconds(master);
    const lookbackMasters = mastersByLookback.get(lookback) ?? [];
    lookbackMasters.push(master);
    mastersByLookback.set(lookback, lookbackMasters);
  }

  const placeableEnd = window.timeMax.getTime() + MS_PER_DAY;
  const expansionsByUid = new Map<string, PlaceableSeriesExpansion>();
  for (const [lookback, lookbackMasters] of mastersByLookback) {
    const placeableStart = window.timeMin.getTime() - lookback;
    const masterOccurrences = materializeRecurrenceEvents(
      lookbackMasters.map(({ exceptionDates: _exceptionDates, ...master }) => master),
      {
        end: new Date(placeableEnd),
        start: new Date(placeableStart),
      },
      {
        onSeriesOverBudget: (error) => {
          unplaceableSeriesUids.add(error.sourceEventUid);
        },
      },
    );
    for (const master of lookbackMasters) {
      const expansion = expansionsByUid.get(master.sourceEventUid);
      if (!expansion) {
        expansionsByUid.set(master.sourceEventUid, {
          placeableStart,
          slots: new Set<number>(),
        });
        continue;
      }
      expansion.placeableStart = Math.min(expansion.placeableStart, placeableStart);
    }
    for (const occurrence of masterOccurrences) {
      expansionsByUid.get(occurrence.sourceEventUid)?.slots.add(
        occurrence.startTime.getTime(),
      );
    }
  }

  for (const [uid, claimedSlots] of claimedSlotsByUid) {
    const expansion = expansionsByUid.get(uid);
    if (!expansion) {
      continue;
    }
    const displaceable = getDisplaceableSlotRange(expansion.slots, window);
    if (!displaceable) {
      continue;
    }
    const isUnplaceable = claimedSlots.some((slot) => slot >= expansion.placeableStart
      && slot >= displaceable.start
      && slot <= displaceable.end
      && slot < placeableEnd
      && !expansion.slots.has(slot));
    if (isUnplaceable) {
      unplaceableSeriesUids.add(uid);
    }
  }

  return unplaceableSeriesUids;
};

const isVerifiedNativeOccurrence = (
  occurrence: MaterializedSyncableEvent,
  storedRowIds: ReadonlySet<string>,
  window: SyncWindow,
): boolean => occurrence.startTime >= window.timeMin || storedRowIds.has(occurrence.id);

const getNativeOccurrenceIndex = async (
  database: BunSQLClient,
  calendarId: string,
  window: SyncWindow,
): Promise<NativeOccurrenceIndex> => {
  const rows = await readNativeEventStates(database, calendarId, window);
  const { events: nativeEvents, unparseableSeriesUids } = toNativeEvents(rows, calendarId);
  const withheldSeriesUids = getDuplicateMasterSeriesUids(nativeEvents);
  for (const uid of unparseableSeriesUids) {
    withheldSeriesUids.add(uid);
  }
  for (const uid of getUnplaceableSlotSeriesUids(nativeEvents, window)) {
    withheldSeriesUids.add(uid);
  }
  const indexableEvents = nativeEvents.filter(
    (event) => !withheldSeriesUids.has(event.sourceEventUid),
  );
  const occurrenceKeys = new Set<string>();

  if (indexableEvents.length > 0) {
    const occurrences = materializeRecurrenceEvents(indexableEvents, {
      end: window.timeMax,
      start: window.timeMin,
    }, {
      onSeriesOverBudget: (error) => {
        withheldSeriesUids.add(error.sourceEventUid);
      },
    });

    const storedRowIds = new Set(indexableEvents.map((event) => event.id));
    for (const occurrence of occurrences) {
      if (!isVerifiedNativeOccurrence(occurrence, storedRowIds, window)) {
        continue;
      }
      occurrenceKeys.add(getNativeOccurrenceKey(occurrence));
    }
  }

  return { occurrenceKeys, withheldSeriesUids };
};

const filterNativeDuplicateOccurrences = (
  events: MaterializedSyncableEvent[],
  index: Pick<NativeOccurrenceIndex, "occurrenceKeys">,
): NativeDuplicateFilterResult => {
  const retained: MaterializedSyncableEvent[] = [];
  let suppressedCount = 0;

  for (const event of events) {
    if (index.occurrenceKeys.has(getNativeOccurrenceKey(event))) {
      suppressedCount += 1;
      continue;
    }
    retained.push(event);
  }

  return { events: retained, suppressedCount };
};

export { filterNativeDuplicateOccurrences, getNativeOccurrenceIndex };
export type { NativeDuplicateFilterResult, NativeOccurrenceIndex };
