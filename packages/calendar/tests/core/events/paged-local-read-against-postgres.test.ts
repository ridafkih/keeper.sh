import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SQL } from "bun";
import { sql } from "drizzle-orm";
import { closeDatabase, createDatabase } from "@keeper.sh/database";
import {
  calendarAccountsTable,
  calendarsTable,
  eventStatesTable,
} from "@keeper.sh/database/schema";
import { getEventsForCalendarsWithDiagnostics } from "../../../src/core/events/events";

const administrativeUrl = process.env.KEEPER_TEST_DATABASE_URL;
const migrationScript = `${import.meta.dirname}/../../../../database/scripts/migrate.ts`;
const databaseName = `keeper_calendar_paged_read_${process.pid}`;

const EVENT_COUNT = 2500;
const MINUTE_MS = 60 * 1000;
const WINDOW_START = new Date("2031-03-03T00:00:00.000Z");
const WINDOW = {
  timeMax: new Date(WINDOW_START.getTime() + 30 * 24 * 60 * MINUTE_MS),
  timeMin: WINDOW_START,
};

type Database = Awaited<ReturnType<typeof createDatabase>>;

const buildDatabaseUrl = (name: string): string => {
  const url = new URL(administrativeUrl ?? "postgres://localhost");
  url.pathname = `/${name}`;
  return url.toString();
};

const withAdministrativeClient = async (run: (client: SQL) => Promise<void>): Promise<void> => {
  const client = new SQL(administrativeUrl ?? "");
  try {
    await run(client);
  } finally {
    await client.close();
  }
};

describe.skipIf(!administrativeUrl)("reading a source larger than one page", () => {
  let database: Database | null = null;

  const db = (): Database => {
    if (!database) {
      throw new Error("database not ready");
    }
    return database;
  };

  const seedSource = async (): Promise<string> => {
    const userId = `user-${crypto.randomUUID()}`;
    await db().execute(
      sql`INSERT INTO "user" ("id", "email", "name") VALUES (${userId}, ${`${userId}@example.com`}, 'Owner')`,
    );
    const [account] = await db()
      .insert(calendarAccountsTable)
      .values({ authType: "oauth", provider: "google", userId })
      .returning({ id: calendarAccountsTable.id });
    if (!account) {
      throw new Error("Account fixture was not inserted");
    }
    const [source] = await db()
      .insert(calendarsTable)
      .values({ accountId: account.id, calendarType: "oauth", name: "Work", userId })
      .returning({ id: calendarsTable.id });
    if (!source) {
      throw new Error("Calendar fixture was not inserted");
    }
    await db().insert(eventStatesTable).values(
      Array.from({ length: EVENT_COUNT }, (_event, index) => ({
        calendarId: source.id,
        endTime: new Date(WINDOW_START.getTime() + (index + 1) * MINUTE_MS),
        sourceEventId: `event-${index}`,
        sourceEventUid: `event-${index}@google.com`,
        startTime: new Date(WINDOW_START.getTime() + index * MINUTE_MS),
        title: `Event ${index}`,
      })),
    );
    return source.id;
  };

  beforeAll(async () => {
    await withAdministrativeClient(async (client) => {
      await client.unsafe(`CREATE DATABASE ${databaseName}`);
    });
    const url = buildDatabaseUrl(databaseName);
    const migration = Bun.spawnSync(["bun", migrationScript], {
      env: { ...process.env, DATABASE_URL: url },
    });
    if (migration.exitCode !== 0) {
      throw new Error(migration.stderr.toString());
    }
    database = await createDatabase(url);
  }, 120_000);

  afterAll(async () => {
    if (database) {
      await closeDatabase(database);
    }
    await withAdministrativeClient(async (client) => {
      await client.unsafe(`DROP DATABASE IF EXISTS ${databaseName} WITH (FORCE)`);
    });
  });

  it("returns every event once, in start order", async () => {
    const sourceId = await seedSource();

    const read = await getEventsForCalendarsWithDiagnostics(db(), [sourceId], WINDOW);

    expect(read.diagnostics.candidateEventStateCount).toBe(EVENT_COUNT);
    expect(read.events.map((event) => event.sourceEventUid)).toEqual(
      Array.from({ length: EVENT_COUNT }, (_event, index) => `event-${index}@google.com`),
    );
  });
});
