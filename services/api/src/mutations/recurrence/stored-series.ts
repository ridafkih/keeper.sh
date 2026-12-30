import { eventStatesTable } from "@keeper.sh/database/schema";
import {
  buildEventStateInsertRow,
  insertEventStatesWithConflictResolution,
  withSourceIngestLock,
} from "@keeper.sh/calendar";
import type { SourceEvent } from "@keeper.sh/calendar";
import { and, eq, inArray } from "drizzle-orm";
import { createOccurrenceEventId } from "@/queries/event-read-model";
import type { KeeperDatabase } from "@/types";
import type { SeriesOccurrenceReference } from "./plan-series-edit";

interface StoredSeriesEvents {
  events: SourceEvent[];
  uid: string;
}

type SeriesDatabase = Parameters<Parameters<typeof withSourceIngestLock>[2]>[0];
type EventStateRow = ReturnType<typeof buildEventStateInsertRow>;

const selectSeriesRows = (
  database: Pick<SeriesDatabase, "select">,
  calendarId: string,
  uid: string,
) => database
  .select({ id: eventStatesTable.id, recurrenceId: eventStatesTable.recurrenceId })
  .from(eventStatesTable)
  .where(and(eq(eventStatesTable.calendarId, calendarId), eq(eventStatesTable.sourceEventUid, uid)));

const clearMissingColumns = (row: EventStateRow): EventStateRow => ({
  ...row,
  description: row.description ?? null,
  isAllDay: row.isAllDay ?? null,
  location: row.location ?? null,
  meetingLink: row.meetingLink ?? null,
  startTimeZone: row.startTimeZone ?? null,
  title: row.title ?? null,
});

const replaceSeriesRows = async (
  database: SeriesDatabase,
  calendarId: string,
  { events, uid }: StoredSeriesEvents,
): Promise<void> => {
  const storedRows = await selectSeriesRows(database, calendarId, uid);
  const storedMaster = storedRows.find((row) => row.recurrenceId === null);
  const master = events.find((event) => !event.recurrenceId);
  const keptOverrides = new Set(events.map((event) => event.recurrenceId?.getTime()));
  const removedIds = storedRows
    .filter((row) => {
      if (row.recurrenceId === null) {
        return !master || row.id !== storedMaster?.id;
      }
      return !keptOverrides.has(row.recurrenceId.getTime());
    })
    .map((row) => row.id);

  if (removedIds.length > 0) {
    await database.delete(eventStatesTable).where(inArray(eventStatesTable.id, removedIds));
  }
  if (master && storedMaster) {
    await database
      .update(eventStatesTable)
      .set(clearMissingColumns(buildEventStateInsertRow(calendarId, master)))
      .where(eq(eventStatesTable.id, storedMaster.id));
  }
  await insertEventStatesWithConflictResolution(
    database,
    events
      .filter((event) => event !== master || !storedMaster)
      .map((event) => buildEventStateInsertRow(calendarId, event)),
  );
};

const replaceStoredSeries = (
  database: KeeperDatabase,
  calendarId: string,
  seriesList: StoredSeriesEvents[],
): Promise<void> => withSourceIngestLock(database, calendarId, async (lockedDatabase) => {
  for (const series of seriesList) {
    await replaceSeriesRows(lockedDatabase, calendarId, series);
  }
});

const findStoredOccurrenceId = async (
  database: KeeperDatabase,
  calendarId: string,
  { slot, uid }: SeriesOccurrenceReference,
): Promise<string | null> => {
  const rows = await selectSeriesRows(database, calendarId, uid);
  const override = rows.find((row) => row.recurrenceId?.getTime() === slot.getTime());
  if (override) {
    return override.id;
  }
  const master = rows.find((row) => row.recurrenceId === null);
  if (!master) {
    return null;
  }
  return createOccurrenceEventId(master.id, slot);
};

export { findStoredOccurrenceId, replaceStoredSeries };
export type { StoredSeriesEvents };
