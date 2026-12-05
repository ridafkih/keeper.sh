import { resolveSourceKind } from "@keeper.sh/calendar";
import type { SourceKind } from "@keeper.sh/calendar";
import {
  calendarAccountsTable,
  calendarsTable,
  sourceDestinationMappingsTable,
} from "@keeper.sh/database/schema";
import { and, eq, inArray } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { BunSQLDatabase } from "drizzle-orm/bun-sql";

interface MappedSource {
  accountId: string;
  calendarId: string;
  directionPair: boolean;
  kind: SourceKind;
  mappingId: string | null;
  provider: string;
}

interface MappingDestination {
  accountId: string;
  calendarId: string;
  provider: string;
}

const reverseSourceCalendars = alias(calendarsTable, "reverse_source_calendars");
const reverseDestinationCalendars = alias(calendarsTable, "reverse_destination_calendars");

const readAccountsMirroringBack = async (
  database: BunSQLDatabase,
  destinationAccountId: string,
  sourceAccountIds: string[],
): Promise<Set<string>> => {
  const rows = await database
    .selectDistinct({ accountId: reverseDestinationCalendars.accountId })
    .from(sourceDestinationMappingsTable)
    .innerJoin(
      reverseSourceCalendars,
      eq(sourceDestinationMappingsTable.sourceCalendarId, reverseSourceCalendars.id),
    )
    .innerJoin(
      reverseDestinationCalendars,
      eq(sourceDestinationMappingsTable.destinationCalendarId, reverseDestinationCalendars.id),
    )
    .where(and(
      eq(reverseSourceCalendars.accountId, destinationAccountId),
      inArray(reverseDestinationCalendars.accountId, sourceAccountIds),
    ));
  return new Set(rows.map((row) => row.accountId));
};

const readMappedSources = async (
  database: BunSQLDatabase,
  destination: MappingDestination,
  sourceCalendarIds: string[],
): Promise<MappedSource[]> => {
  if (sourceCalendarIds.length === 0) {
    return [];
  }
  const sources = await database
    .select({
      accountId: calendarsTable.accountId,
      calendarId: calendarsTable.id,
      calendarType: calendarsTable.calendarType,
      capabilities: calendarsTable.capabilities,
      provider: calendarAccountsTable.provider,
    })
    .from(calendarsTable)
    .innerJoin(calendarAccountsTable, eq(calendarsTable.accountId, calendarAccountsTable.id))
    .where(inArray(calendarsTable.id, sourceCalendarIds));
  const mappings = await database
    .select({
      id: sourceDestinationMappingsTable.id,
      sourceCalendarId: sourceDestinationMappingsTable.sourceCalendarId,
    })
    .from(sourceDestinationMappingsTable)
    .where(and(
      eq(sourceDestinationMappingsTable.destinationCalendarId, destination.calendarId),
      inArray(sourceDestinationMappingsTable.sourceCalendarId, sourceCalendarIds),
    ));
  const mappingIdBySource = new Map(mappings.map((mapping) => [mapping.sourceCalendarId, mapping.id]));
  const accountsMirroringBack = await readAccountsMirroringBack(
    database,
    destination.accountId,
    [...new Set(sources.map((source) => source.accountId))],
  );
  return sources.map((source) => ({
    accountId: source.accountId,
    calendarId: source.calendarId,
    directionPair: accountsMirroringBack.has(source.accountId),
    kind: resolveSourceKind(source.calendarType, source.capabilities),
    mappingId: mappingIdBySource.get(source.calendarId) ?? null,
    provider: source.provider,
  }));
};

export { readMappedSources };
export type { MappedSource, MappingDestination };
