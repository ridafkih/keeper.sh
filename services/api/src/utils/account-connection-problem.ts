import {
  calendarAccountsTable,
  calendarsTable,
  sourceDestinationMappingsTable,
  sourceIngestScheduleTable,
} from "@keeper.sh/database/schema";
import { sql } from "drizzle-orm";

const isReadFailing = sql`(${sourceIngestScheduleTable.parkedReason} is null and ${sourceIngestScheduleTable.failureCount} > 0)`;

const isReadHealthy = sql`(${sourceIngestScheduleTable.parkedReason} is null and ${sourceIngestScheduleTable.failureCount} = 0 and ${sourceIngestScheduleTable.lastSuccessAt} is not null)`;

const isWriteFailing = sql`(${calendarsTable.failureCount} > 0 and exists (
  select 1 from ${sourceDestinationMappingsTable}
  where ${sourceDestinationMappingsTable.destinationCalendarId} = ${calendarsTable.id}
))`;

/*
 * A CalDAV server refusing us may be a blip or a revoked password, and the two look alike. The
 * account is only reported as having trouble while its calendars are backing off and none reads.
 */
const hasConnectionProblem = sql<boolean>`(
  ${calendarAccountsTable.authType} = 'caldav'
  and not ${calendarAccountsTable.needsReauthentication}
  and coalesce(bool_or(not ${calendarsTable.disabled} and (${isReadFailing} or ${isWriteFailing})), false)
  and not coalesce(bool_or(not ${calendarsTable.disabled} and ${isReadHealthy}), false)
)`;

export { hasConnectionProblem };
