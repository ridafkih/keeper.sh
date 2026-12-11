import { eventStatesTable } from "@keeper.sh/database/schema";
import { isNotNull, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { IcsExceptionDates, IcsRecurrenceRule } from "ts-ics";
import type { SourceEvent } from "../types";
import { serializeEventConference } from "../events/conference";
import { serializeStoredIcsRecurrenceRule } from "../events/stored-recurrence";
import { adoptPlaceholderIds, removeIngestedPlaceholders } from "./user-event-placeholders";
import type { UserEventPlaceholderClient } from "./user-event-placeholders";

const EMPTY_ROW_COUNT = 0;

type EventStateInsertRow = typeof eventStatesTable.$inferInsert;

const serializeOptionalJson = (
  value: IcsExceptionDates | IcsRecurrenceRule | undefined,
): string | null => {
  if (!value) {
    return null;
  }
  return JSON.stringify(value);
};

const buildEventStateInsertRow = (
  calendarId: string,
  event: SourceEvent,
): EventStateInsertRow => ({
  availability: event.availability,
  calendarId,
  conference: serializeEventConference(event.conference),
  description: event.description,
  endTime: event.endTime,
  exceptionDates: serializeOptionalJson(event.exceptionDates),
  isAllDay: event.isAllDay,
  location: event.location,
  meetingLink: event.meetingLink,
  recurrenceId: event.recurrenceId,
  recurrenceRule: serializeStoredIcsRecurrenceRule(
    event.recurrenceRule,
    event.recurrenceDuration,
  ),
  sourceEventId: event.sourceEventId,
  sourceEventType: event.sourceEventType ?? "default",
  sourceEventUid: event.uid,
  startTime: event.startTime,
  startTimeZone: event.startTimeZone,
  title: event.title,
});

const LEGACY_RECURRING_EVENT_STATE_CONFLICT_TARGET: [
  typeof eventStatesTable.calendarId,
  typeof eventStatesTable.sourceEventUid,
  typeof eventStatesTable.recurrenceId,
] = [
  eventStatesTable.calendarId,
  eventStatesTable.sourceEventUid,
  eventStatesTable.recurrenceId,
];

const LEGACY_NON_RECURRING_EVENT_STATE_CONFLICT_TARGET: [
  typeof eventStatesTable.calendarId,
  typeof eventStatesTable.sourceEventUid,
  typeof eventStatesTable.startTime,
  typeof eventStatesTable.endTime,
] = [
  eventStatesTable.calendarId,
  eventStatesTable.sourceEventUid,
  eventStatesTable.startTime,
  eventStatesTable.endTime,
];

const PROVIDER_EVENT_STATE_CONFLICT_TARGET: [
  typeof eventStatesTable.calendarId,
  typeof eventStatesTable.sourceEventId,
] = [
  eventStatesTable.calendarId,
  eventStatesTable.sourceEventId,
];

const excludedColumn = (columnName: string) => sql.raw(`excluded."${columnName}"`);

const EVENT_STATE_CONFLICT_SET = {
  availability: excludedColumn(eventStatesTable.availability.name),
  conference: excludedColumn(eventStatesTable.conference.name),
  description: excludedColumn(eventStatesTable.description.name),
  exceptionDates: excludedColumn(eventStatesTable.exceptionDates.name),
  isAllDay: excludedColumn(eventStatesTable.isAllDay.name),
  location: excludedColumn(eventStatesTable.location.name),
  meetingLink: excludedColumn(eventStatesTable.meetingLink.name),
  recurrenceRule: excludedColumn(eventStatesTable.recurrenceRule.name),
  recurrenceId: excludedColumn(eventStatesTable.recurrenceId.name),
  sourceEventId: excludedColumn(eventStatesTable.sourceEventId.name),
  sourceEventType: excludedColumn(eventStatesTable.sourceEventType.name),
  sourceEventUid: excludedColumn(eventStatesTable.sourceEventUid.name),
  startTime: excludedColumn(eventStatesTable.startTime.name),
  startTimeZone: excludedColumn(eventStatesTable.startTimeZone.name),
  endTime: excludedColumn(eventStatesTable.endTime.name),
  title: excludedColumn(eventStatesTable.title.name),
};

const PROVIDER_EVENT_STATE_CONFLICT_SET = EVENT_STATE_CONFLICT_SET;

type EventStateConflictTarget =
  | typeof LEGACY_RECURRING_EVENT_STATE_CONFLICT_TARGET
  | typeof LEGACY_NON_RECURRING_EVENT_STATE_CONFLICT_TARGET
  | typeof PROVIDER_EVENT_STATE_CONFLICT_TARGET;

interface EventStateConflictConfig {
  target: EventStateConflictTarget;
  targetWhere: SQL;
  set: Record<string, SQL>;
}

interface EventStateInsertClient extends UserEventPlaceholderClient {
  insert: (table: typeof eventStatesTable) => {
    values: {
      (row: EventStateInsertRow): {
        onConflictDoUpdate: (config: EventStateConflictConfig) => Promise<unknown>;
      };
      (rows: EventStateInsertRow[]): {
      onConflictDoUpdate: (config: EventStateConflictConfig) => Promise<unknown>;
      };
    };
  };
}

/*
 * Postgres caps a bind message at 65535 parameters and each row spends roughly
 * fifteen of them, so a snapshot source reporting its whole history in one fetch
 * can exceed the ceiling in a single statement. That rejection rolls the whole
 * ingest back and recurs every tick, so the calendar never stores anything again.
 */
const INSERT_CHUNK_SIZE = 1000;

const insertEventStateRows = async (
  database: EventStateInsertClient,
  rows: EventStateInsertRow[],
  conflictConfig: EventStateConflictConfig,
  onStatement?: () => void,
): Promise<void> => {
  if (rows.length === EMPTY_ROW_COUNT) {
    return;
  }

  for (let offset = 0; offset < rows.length; offset += INSERT_CHUNK_SIZE) {
    const chunk = await adoptPlaceholderIds(database, rows.slice(offset, offset + INSERT_CHUNK_SIZE));
    onStatement?.();
    await database
      .insert(eventStatesTable)
      .values(chunk)
      .onConflictDoUpdate(conflictConfig);
  }
};

const insertEventStatesWithConflictResolution = async (
  database: EventStateInsertClient,
  rows: EventStateInsertRow[],
  onStatement?: () => void,
): Promise<void> => {
  const providerRows: EventStateInsertRow[] = [];
  const legacyRecurringRows: EventStateInsertRow[] = [];
  const legacyNonRecurringRows: EventStateInsertRow[] = [];

  for (const row of rows) {
    if (row.sourceEventId) {
      providerRows.push(row);
    } else if (row.recurrenceId) {
      legacyRecurringRows.push(row);
    } else {
      legacyNonRecurringRows.push(row);
    }
  }

  await insertEventStateRows(database, providerRows, {
    set: PROVIDER_EVENT_STATE_CONFLICT_SET,
    target: PROVIDER_EVENT_STATE_CONFLICT_TARGET,
    targetWhere: isNotNull(eventStatesTable.sourceEventId),
  }, onStatement);
  await insertEventStateRows(database, legacyRecurringRows, {
    set: EVENT_STATE_CONFLICT_SET,
    target: LEGACY_RECURRING_EVENT_STATE_CONFLICT_TARGET,
    targetWhere: sql`${eventStatesTable.sourceEventId} is null and ${eventStatesTable.recurrenceId} is not null`,
  }, onStatement);
  await insertEventStateRows(database, legacyNonRecurringRows, {
    set: EVENT_STATE_CONFLICT_SET,
    target: LEGACY_NON_RECURRING_EVENT_STATE_CONFLICT_TARGET,
    targetWhere: sql`${eventStatesTable.sourceEventId} is null and ${eventStatesTable.recurrenceId} is null`,
  }, onStatement);

  if (rows.length > EMPTY_ROW_COUNT) {
    onStatement?.();
    await removeIngestedPlaceholders(database, rows.map((row) => row.calendarId));
  }
};

export { buildEventStateInsertRow, insertEventStatesWithConflictResolution };
export type { EventStateInsertRow, EventStateInsertClient };
