import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client } from "pg";

const ADMIN_DATABASE_URL = Bun.env.MIGRATION_TEST_DATABASE_URL;

if (!ADMIN_DATABASE_URL) {
  throw new Error("MIGRATION_TEST_DATABASE_URL is missing");
}

const PACKAGE_ROOT = `${import.meta.dirname}/../..`;
const DRIZZLE_DIRECTORY = `${PACKAGE_ROOT}/drizzle`;
const DROP_TAG = "0119_drop_cascading_event_state_foreign_keys";
const CANONICAL_FOREIGN_KEY = "event_mappings_eventStateId_event_states_id_fk";
const STRAY_FOREIGN_KEY = "event_mappings_eventStateId_fkey";

interface JournalEntry {
  idx: number;
  tag: string;
}

interface Journal {
  entries: JournalEntry[];
}

interface ForeignKeyRow {
  delete_action: string;
  name: string;
  validated: boolean;
}

const readJournal = async (): Promise<Journal> =>
  await Bun.file(`${DRIZZLE_DIRECTORY}/meta/_journal.json`).json() as Journal;

const findDropEntry = async (): Promise<JournalEntry> => {
  const journal = await readJournal();
  const entry = journal.entries.find(({ tag }) => tag === DROP_TAG);
  if (!entry) {
    throw new Error(`Migration ${DROP_TAG} is missing from the journal`);
  }
  return entry;
};

const createDatabase = async (): Promise<string> => {
  const name = `keeper_stray_fk_${randomUUID().replaceAll("-", "")}`;
  const admin = new Client({ connectionString: ADMIN_DATABASE_URL });
  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE "${name}"`);
  } finally {
    await admin.end();
  }
  const databaseUrl = new URL(ADMIN_DATABASE_URL);
  databaseUrl.pathname = `/${name}`;
  return databaseUrl.toString();
};

const dropDatabase = async (databaseUrl: string): Promise<void> => {
  const admin = new Client({ connectionString: ADMIN_DATABASE_URL });
  await admin.connect();
  try {
    const name = new URL(databaseUrl).pathname.slice(1);
    await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  } finally {
    await admin.end();
  }
};

const applyReleasedSchemaState = async (
  databaseUrl: string,
  throughIndex: number,
): Promise<void> => {
  const journal = await readJournal();
  const entries = journal.entries.filter(({ idx }) => idx <= throughIndex);
  const folder = await mkdtemp(join(tmpdir(), "keeper-released-schema-"));
  await mkdir(join(folder, "meta"));
  await writeFile(
    join(folder, "meta", "_journal.json"),
    JSON.stringify({ ...journal, entries }),
  );
  for (const entry of entries) {
    await copyFile(
      `${DRIZZLE_DIRECTORY}/${entry.tag}.sql`,
      join(folder, `${entry.tag}.sql`),
    );
  }
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await migrate(drizzle(client), { migrationsFolder: folder });
  } finally {
    await client.end();
    await rm(folder, { force: true, recursive: true });
  }
};

const runMigrationRunner = async (databaseUrl: string): Promise<void> => {
  const runner = Bun.spawn(["bun", "scripts/migrate.ts"], {
    cwd: PACKAGE_ROOT,
    env: { ...Bun.env, DATABASE_URL: databaseUrl },
    stderr: "pipe",
    stdout: "pipe",
  });
  const [exitCode, failure] = await Promise.all([
    runner.exited,
    new Response(runner.stderr).text(),
  ]);
  if (exitCode !== 0) {
    throw new Error(`Migration runner exited ${exitCode}: ${failure}`);
  }
};

const withConnection = async <Result>(
  databaseUrl: string,
  use: (client: Client) => Promise<Result>,
): Promise<Result> => {
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    return await use(client);
  } finally {
    await client.end();
  }
};

const readEventStateForeignKeys = async (client: Client): Promise<ForeignKeyRow[]> => {
  const result = await client.query<ForeignKeyRow>(`
    SELECT
      conname AS name,
      confdeltype::text AS delete_action,
      convalidated AS validated
    FROM pg_constraint
    WHERE conrelid = 'event_mappings'::regclass
      AND confrelid = 'event_states'::regclass
      AND contype = 'f'
    ORDER BY conname
  `);
  return result.rows;
};

const addStrayCascadeForeignKey = async (client: Client): Promise<void> => {
  await client.query(`
    ALTER TABLE "event_mappings"
      ADD CONSTRAINT "${STRAY_FOREIGN_KEY}"
      FOREIGN KEY ("eventStateId") REFERENCES "event_states"("id")
      ON DELETE CASCADE
  `);
};

const seedMappedEventState = async (client: Client): Promise<string> => {
  await client.query(`
    INSERT INTO "user" ("id", "name", "email")
    VALUES ('seed-user', 'Seed User', 'seed@keeper.test')
  `);
  const account = await client.query<{ id: string }>(`
    INSERT INTO "calendar_accounts" ("authType", "provider", "userId")
    VALUES ('oauth', 'google', 'seed-user')
    RETURNING "id"
  `);
  const accountId = account.rows[0]?.id;
  const calendars = await client.query<{ id: string }>(`
    INSERT INTO "calendars" ("accountId", "calendarType", "name", "userId")
    VALUES
      ('${accountId}', 'google', 'Source', 'seed-user'),
      ('${accountId}', 'google', 'Destination', 'seed-user')
    RETURNING "id"
  `);
  const [source, destination] = calendars.rows;
  if (!source || !destination) {
    throw new Error("Expected both seeded calendars to be inserted");
  }
  const state = await client.query<{ id: string }>(`
    INSERT INTO "event_states" ("calendarId", "sourceEventId", "startTime", "endTime")
    VALUES ('${source.id}', 'source-event', '2026-12-03T16:00:00', '2026-12-03T17:00:00')
    RETURNING "id"
  `);
  const eventStateId = state.rows[0]?.id;
  if (!eventStateId) {
    throw new Error("Expected the seeded event state to be inserted");
  }
  await client.query(`
    INSERT INTO "event_mappings"
      ("calendarId", "destinationEventUid", "eventStateId", "startTime", "endTime")
    VALUES (
      '${destination.id}',
      'destination-uid',
      '${eventStateId}',
      '2026-12-03T16:00:00',
      '2026-12-03T17:00:00'
    )
  `);
  return eventStateId;
};

const CANONICAL_ONLY: ForeignKeyRow[] = [{
  delete_action: "n",
  name: CANONICAL_FOREIGN_KEY,
  validated: true,
}];

describe("a stray cascading event-state foreign key", () => {
  it("is dropped on upgrade, leaving the set-null key to govern deletes", async () => {
    const dropEntry = await findDropEntry();
    const databaseUrl = await createDatabase();
    try {
      await applyReleasedSchemaState(databaseUrl, dropEntry.idx - 1);
      const eventStateId = await withConnection(databaseUrl, async (client) => {
        await addStrayCascadeForeignKey(client);
        return await seedMappedEventState(client);
      });

      await runMigrationRunner(databaseUrl);

      await withConnection(databaseUrl, async (client) => {
        expect(await readEventStateForeignKeys(client)).toEqual(CANONICAL_ONLY);

        await client.query(`DELETE FROM "event_states" WHERE "id" = $1`, [eventStateId]);
        const mappings = await client.query<{ eventStateId: string | null; syncEventId: string }>(`
          SELECT "eventStateId", "syncEventId" FROM "event_mappings"
        `);
        expect(mappings.rows).toEqual([{ eventStateId: null, syncEventId: eventStateId }]);
      });

      await runMigrationRunner(databaseUrl);

      await withConnection(databaseUrl, async (client) => {
        expect(await readEventStateForeignKeys(client)).toEqual(CANONICAL_ONLY);
      });
    } finally {
      await dropDatabase(databaseUrl);
    }
  }, 300_000);

  it("is a no-op on a database that never had one", async () => {
    const databaseUrl = await createDatabase();
    try {
      await runMigrationRunner(databaseUrl);
      await runMigrationRunner(databaseUrl);

      await withConnection(databaseUrl, async (client) => {
        expect(await readEventStateForeignKeys(client)).toEqual(CANONICAL_ONLY);
      });
    } finally {
      await dropDatabase(databaseUrl);
    }
  }, 300_000);

  it("waits out a transaction holding the mappings table instead of failing", async () => {
    const dropEntry = await findDropEntry();
    const databaseUrl = await createDatabase();
    try {
      await applyReleasedSchemaState(databaseUrl, dropEntry.idx - 1);
      await withConnection(databaseUrl, addStrayCascadeForeignKey);

      const blocker = new Client({ connectionString: databaseUrl });
      await blocker.connect();
      try {
        await blocker.query("BEGIN");
        await blocker.query(`LOCK TABLE "event_mappings" IN ACCESS SHARE MODE`);
        const release = (async () => {
          await Bun.sleep(5000);
          await blocker.query("COMMIT");
        })();

        await runMigrationRunner(databaseUrl);
        await release;
      } finally {
        await blocker.end();
      }

      await withConnection(databaseUrl, async (client) => {
        expect(await readEventStateForeignKeys(client)).toEqual(CANONICAL_ONLY);
      });
    } finally {
      await dropDatabase(databaseUrl);
    }
  }, 300_000);
});
