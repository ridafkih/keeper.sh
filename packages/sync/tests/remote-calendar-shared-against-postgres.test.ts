import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SQL } from "bun";
import { closeDatabase, createDatabase } from "@keeper.sh/database";
import { getDestinationAttempt } from "../src/sync-user";

const administrativeUrl = process.env.KEEPER_TEST_DATABASE_URL;
const migrationScript = `${import.meta.dirname}/../../database/scripts/migrate.ts`;
const databaseName = `keeper_sync_remote_calendar_shared_${process.pid}`;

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

describe.skipIf(!administrativeUrl)("telling whether another destination shares the remote calendar", () => {
  let client: SQL | null = null;
  let database: Awaited<ReturnType<typeof createDatabase>> | null = null;
  const calendarIds = new Map<string, string>();
  const userOf = new Map<string, string>();

  beforeAll(async () => {
    await withAdministrativeClient(async (admin) => {
      await admin.unsafe(`DROP DATABASE IF EXISTS "${databaseName}"`);
      await admin.unsafe(`CREATE DATABASE "${databaseName}"`);
    });
    const migrated = await Bun.$`bun ${migrationScript}`
      .env({ ...process.env, DATABASE_URL: buildDatabaseUrl(databaseName) })
      .quiet()
      .nothrow();
    if (migrated.exitCode !== 0) {
      throw new Error(`Migration failed: ${migrated.stderr.toString()}`);
    }
    client = new SQL(buildDatabaseUrl(databaseName));
    database = await createDatabase(buildDatabaseUrl(databaseName), { maxConnections: 2 });

    await client`
      INSERT INTO "user" ("id", "email", "name") VALUES
        ('first', 'first@example.com', 'First'),
        ('second', 'second@example.com', 'Second')
    `;
    const accounts = await client<{ id: string; userId: string }[]>`
      INSERT INTO "calendar_accounts" ("authType", "provider", "userId")
      VALUES ('oauth', 'google', 'first'), ('oauth', 'google', 'second')
      RETURNING "id", "userId"
    `;
    const accountOf = (userId: string): string =>
      accounts.find((account) => account.userId === userId)?.id ?? "";
    const rows = [
      { externalCalendarId: "shared@group.calendar.google.com", name: "first-shared", userId: "first" },
      { externalCalendarId: "shared@group.calendar.google.com", name: "second-shared", userId: "second" },
      { externalCalendarId: "sole@group.calendar.google.com", name: "first-sole", userId: "first" },
      { externalCalendarId: "sole@group.calendar.google.com", name: "second-sole-source", userId: "second" },
      { externalCalendarId: null, name: "first-unidentified", userId: "first" },
      { externalCalendarId: null, name: "source", userId: "first" },
    ];
    for (const row of rows) {
      const [inserted] = await client<{ id: string }[]>`
        INSERT INTO "calendars" ("accountId", "calendarType", "name", "userId", "capabilities", "externalCalendarId")
        VALUES (${accountOf(row.userId)}::uuid, 'oauth', ${row.name}, ${row.userId}, ARRAY['pull', 'push'], ${row.externalCalendarId})
        RETURNING "id"
      `;
      calendarIds.set(row.name, inserted?.id ?? "");
      userOf.set(row.name, row.userId);
    }
    for (const destination of ["first-shared", "second-shared", "first-sole", "first-unidentified"]) {
      await client`
        INSERT INTO "source_destination_mappings" ("sourceCalendarId", "destinationCalendarId")
        VALUES (${calendarIds.get("source")}::uuid, ${calendarIds.get(destination)}::uuid)
      `;
    }
  }, 300_000);

  afterAll(async () => {
    if (database) {
      closeDatabase(database, { graceSeconds: 1 });
    }
    await client?.close();
    await withAdministrativeClient(async (admin) => {
      await admin.unsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    });
  }, 120_000);

  const isShared = async (name: string): Promise<boolean | undefined> => {
    if (!database) {
      throw new Error("database not ready");
    }
    const attempt = await getDestinationAttempt(database, userOf.get(name) ?? "", calendarIds.get(name) ?? "");
    return attempt?.remoteCalendarShared;
  };

  it("is shared when another user's destination writes into the same calendar", async () => {
    expect(await isShared("first-shared")).toBe(true);
    expect(await isShared("second-shared")).toBe(true);
  });

  it("is not shared when the other row naming the calendar is never a destination", async () => {
    expect(await isShared("first-sole")).toBe(false);
  });

  it("is treated as shared when the row names no remote calendar to compare", async () => {
    expect(await isShared("first-unidentified")).toBe(true);
  });
});
