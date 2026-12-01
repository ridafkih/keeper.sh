import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SQL } from "bun";
import { closeDatabase, createDatabase } from "@keeper.sh/database";
import { readMappedSources } from "../../src/telemetry/mapping-context";

const administrativeUrl = process.env.KEEPER_TEST_DATABASE_URL;
const migrationScript = `${import.meta.dirname}/../../../database/scripts/migrate.ts`;
const databaseName = `keeper_sync_mapping_context_${process.pid}`;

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

describe.skipIf(!administrativeUrl)("reading mapping telemetry context against Postgres", () => {
  let client: SQL | null = null;
  let database: Awaited<ReturnType<typeof createDatabase>> | null = null;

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

  it("resolves each source's mapping, kind and whether its account mirrors back", async () => {
    if (!client || !database) {
      throw new Error("database not ready");
    }
    await client`INSERT INTO "user" ("id", "email", "name") VALUES ('owner', 'owner@example.com', 'Owner')`;
    const accounts = await client<{ id: string; provider: string }[]>`
      INSERT INTO "calendar_accounts" ("authType", "provider", "userId")
      VALUES ('oauth', 'google', 'owner'), ('oauth', 'outlook', 'owner'), ('none', 'ical', 'owner')
      RETURNING "id", "provider"
    `;
    const accountOf = (provider: string): string =>
      accounts.find((account) => account.provider === provider)?.id ?? "";
    const calendars = await client<{ id: string; name: string }[]>`
      INSERT INTO "calendars" ("accountId", "calendarType", "name", "userId", "capabilities")
      VALUES
        (${accountOf("google")}::uuid, 'oauth', 'personal', 'owner', ARRAY['pull', 'push']),
        (${accountOf("outlook")}::uuid, 'oauth', 'work', 'owner', ARRAY['pull', 'push']),
        (${accountOf("outlook")}::uuid, 'oauth', 'shared', 'owner', ARRAY['pull']),
        (${accountOf("ical")}::uuid, 'ical', 'feed', 'owner', ARRAY['pull'])
      RETURNING "id", "name"
    `;
    const idOf = (name: string): string => calendars.find((calendar) => calendar.name === name)?.id ?? "";
    const mappings = await client<{ id: string; sourceCalendarId: string }[]>`
      INSERT INTO "source_destination_mappings" ("sourceCalendarId", "destinationCalendarId")
      VALUES
        (${idOf("work")}::uuid, ${idOf("personal")}::uuid),
        (${idOf("feed")}::uuid, ${idOf("personal")}::uuid),
        (${idOf("personal")}::uuid, ${idOf("work")}::uuid)
      RETURNING "id", "sourceCalendarId"
    `;
    const mappingOf = (name: string): string | null =>
      mappings.find((mapping) => mapping.sourceCalendarId === idOf(name))?.id ?? null;

    const sources = await readMappedSources(
      database,
      { accountId: accountOf("google"), calendarId: idOf("personal"), provider: "google" },
      [idOf("work"), idOf("shared"), idOf("feed")],
    );

    expect(sources.toSorted((first, second) => first.provider.localeCompare(second.provider)
      || first.kind.localeCompare(second.kind))).toEqual([
      {
        accountId: accountOf("ical"),
        calendarId: idOf("feed"),
        directionPair: false,
        kind: "feed",
        mappingId: mappingOf("feed"),
        provider: "ical",
      },
      {
        accountId: accountOf("outlook"),
        calendarId: idOf("shared"),
        directionPair: true,
        kind: "read_only",
        mappingId: null,
        provider: "outlook",
      },
      {
        accountId: accountOf("outlook"),
        calendarId: idOf("work"),
        directionPair: true,
        kind: "writable",
        mappingId: mappingOf("work"),
        provider: "outlook",
      },
    ]);
  });
});
