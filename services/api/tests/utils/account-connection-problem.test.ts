import { PGlite } from "@electric-sql/pglite";
import {
  calendarAccountsTable,
  calendarsTable,
  sourceIngestScheduleTable,
} from "@keeper.sh/database/schema";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { hasConnectionProblem } from "../../src/utils/account-connection-problem";

const client = new PGlite();
const database = drizzle(client);
const ACCOUNT = "00000000-0000-4000-8000-000000000001";
const WORK = "00000000-0000-4000-8000-000000000011";
const HOME = "00000000-0000-4000-8000-000000000012";

const readProblem = async (): Promise<boolean | undefined> => {
  const [row] = await database
    .select({ hasConnectionProblem })
    .from(calendarAccountsTable)
    .leftJoin(calendarsTable, eq(calendarsTable.accountId, calendarAccountsTable.id))
    .leftJoin(sourceIngestScheduleTable, eq(sourceIngestScheduleTable.calendarId, calendarsTable.id))
    .groupBy(calendarAccountsTable.id);
  return row?.hasConnectionProblem;
};

const setReadFailures = (calendarId: string, failureCount: number) =>
  client.query(`update source_ingest_schedule set "failureCount" = $2 where "calendarId" = $1`, [
    calendarId,
    failureCount,
  ]);

describe("hasConnectionProblem", () => {
  beforeAll(() => client.exec(`
    create table calendar_accounts ("id" uuid primary key, "authType" text, "needsReauthentication" boolean);
    create table calendars ("id" uuid primary key, "accountId" uuid, "disabled" boolean default false, "failureCount" integer default 0);
    create table source_ingest_schedule ("calendarId" uuid primary key, "failureCount" integer, "lastSuccessAt" timestamptz, "parkedReason" text);
    create table source_destination_mappings ("destinationCalendarId" uuid);
  `));

  beforeEach(() => client.exec(`
    truncate calendar_accounts, calendars, source_ingest_schedule, source_destination_mappings;
    insert into calendar_accounts values ('${ACCOUNT}', 'caldav', false);
    insert into calendars ("id", "accountId") values ('${WORK}', '${ACCOUNT}'), ('${HOME}', '${ACCOUNT}');
    insert into source_ingest_schedule values ('${WORK}', 0, now(), null), ('${HOME}', 0, now(), null);
  `));

  it("is off while every calendar reads", async () => {
    expect(await readProblem()).toBe(false);
  });

  it("is on while no calendar reads, and clears on the first successful read", async () => {
    await setReadFailures(WORK, 1);
    await setReadFailures(HOME, 1);
    expect(await readProblem()).toBe(true);

    await setReadFailures(HOME, 0);
    expect(await readProblem()).toBe(false);
  });

  it("is off when one broken calendar sits beside a healthy one", async () => {
    await setReadFailures(WORK, 5);
    expect(await readProblem()).toBe(false);
  });

  it("covers an account that only receives events", async () => {
    await client.exec(`
      delete from source_ingest_schedule;
      update calendars set "failureCount" = 1 where "id" = '${WORK}';
    `);
    expect(await readProblem()).toBe(false);

    await client.query(`insert into source_destination_mappings values ($1)`, [WORK]);
    expect(await readProblem()).toBe(true);
  });

  it("is off for an OAuth account and for one that already needs a new sign-in", async () => {
    await setReadFailures(WORK, 1);
    await setReadFailures(HOME, 1);
    await client.exec(`update calendar_accounts set "authType" = 'oauth'`);
    expect(await readProblem()).toBe(false);

    await client.exec(`update calendar_accounts set "authType" = 'caldav', "needsReauthentication" = true`);
    expect(await readProblem()).toBe(false);
  });
});
