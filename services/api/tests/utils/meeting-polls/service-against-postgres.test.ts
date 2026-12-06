import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SQL } from "bun";
import { closeDatabase, createDatabase, deleteExpiredMeetingPolls } from "@keeper.sh/database";
import { MEETING_POLL_MAX_PARTICIPANTS } from "@keeper.sh/data-schemas";
import {
  createMeetingPoll,
  joinMeetingPoll,
  readMeetingPoll,
} from "../../../src/utils/meeting-polls/service";
import { MeetingPollFullError } from "../../../src/utils/meeting-polls/store";

const administrativeUrl = process.env.KEEPER_TEST_DATABASE_URL;
const migrationScript = `${import.meta.dirname}/../../../../../packages/database/scripts/migrate.ts`;
const databaseName = `keeper_api_meeting_polls_${process.pid}`;
const NOW = new Date("2026-12-05T18:00:00Z");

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

const busyAt = (start: string, end: string) => () =>
  Promise.resolve([{ end: new Date(end), start: new Date(start) }]);

const pollInput = {
  dayEnd: "17:00",
  dayStart: "09:00",
  durationMinutes: 60,
  firstDate: "2026-12-07",
  lastDate: "2026-12-07",
  timeZone: "America/Toronto",
  title: "Planning",
};

describe.skipIf(!administrativeUrl)("meeting polls against Postgres", () => {
  let sharedClient: SQL | null = null;
  let sharedDatabase: Awaited<ReturnType<typeof createDatabase>> | null = null;

  const requireDatabase = () => {
    if (!sharedClient || !sharedDatabase) {
      throw new Error("database not ready");
    }
    return { client: sharedClient, database: sharedDatabase };
  };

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
    sharedClient = new SQL(buildDatabaseUrl(databaseName));
    sharedDatabase = await createDatabase(buildDatabaseUrl(databaseName), { maxConnections: 2 });
  }, 300_000);

  afterAll(async () => {
    if (sharedDatabase) {
      closeDatabase(sharedDatabase, { graceSeconds: 1 });
    }
    await sharedClient?.close();
    await withAdministrativeClient(async (admin) => {
      await admin.unsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    });
  }, 120_000);

  it("finds the times two people are both free and names who is busy otherwise", async () => {
    const { database } = requireDatabase();
    const poll = await createMeetingPoll(database, pollInput, NOW);

    await joinMeetingPoll(database, poll.id, "Ana", busyAt("2026-12-07T14:00:00Z", "2026-12-07T16:00:00Z"), NOW);
    const joined = await joinMeetingPoll(
      database,
      poll.id,
      "Ben",
      busyAt("2026-12-07T18:00:00Z", "2026-12-07T20:00:00Z"),
      NOW,
    );

    const ana = joined?.participants.find(({ name }) => name === "Ana");
    const ben = joined?.participants.find(({ name }) => name === "Ben");
    expect(joined?.slots).toEqual([
      { busyParticipantIds: [], end: "2026-12-07T18:00:00.000Z", start: "2026-12-07T16:00:00.000Z" },
      { busyParticipantIds: [], end: "2026-12-07T22:00:00.000Z", start: "2026-12-07T20:00:00.000Z" },
      { busyParticipantIds: [ana?.id], end: "2026-12-07T16:00:00.000Z", start: "2026-12-07T14:00:00.000Z" },
      { busyParticipantIds: [ben?.id], end: "2026-12-07T20:00:00.000Z", start: "2026-12-07T18:00:00.000Z" },
    ]);
  });

  it("stores only busy blocks inside the poll's hours", async () => {
    const { client, database } = requireDatabase();
    const poll = await createMeetingPoll(database, pollInput, NOW);

    await joinMeetingPoll(database, poll.id, "Ana", busyAt("2026-12-07T05:00:00Z", "2026-12-07T15:00:00Z"), NOW);

    const blocks = await client<{ startsAt: Date; endsAt: Date }[]>`
      SELECT b."startsAt", b."endsAt" FROM "meeting_poll_busy_blocks" b
      JOIN "meeting_poll_participants" p ON p."id" = b."participantId"
      WHERE p."pollId" = ${poll.id}::uuid
    `;
    expect(blocks.map(({ endsAt, startsAt }) => [startsAt.toISOString(), endsAt.toISOString()])).toEqual([
      ["2026-12-07T14:00:00.000Z", "2026-12-07T15:00:00.000Z"],
    ]);
  });

  it("replaces a person's busy times when they join again under the same name", async () => {
    const { database } = requireDatabase();
    const poll = await createMeetingPoll(database, pollInput, NOW);

    await joinMeetingPoll(database, poll.id, "Ana", busyAt("2026-12-07T14:00:00Z", "2026-12-07T22:00:00Z"), NOW);
    const rejoined = await joinMeetingPoll(database, poll.id, " ana ", () => Promise.resolve([]), NOW);

    expect(rejoined?.participants).toHaveLength(1);
    expect(rejoined?.slots).toEqual([
      { busyParticipantIds: [], end: "2026-12-07T22:00:00.000Z", start: "2026-12-07T14:00:00.000Z" },
    ]);
  });

  it("turns people away once a poll is full", async () => {
    const { database } = requireDatabase();
    const poll = await createMeetingPoll(database, pollInput, NOW);
    for (const index of Array.from({ length: MEETING_POLL_MAX_PARTICIPANTS }).keys()) {
      await joinMeetingPoll(database, poll.id, `Person ${index}`, () => Promise.resolve([]), NOW);
    }

    await expect(joinMeetingPoll(database, poll.id, "One more", () => Promise.resolve([]), NOW))
      .rejects.toBeInstanceOf(MeetingPollFullError);
  });

  it("hides an expired poll and deletes everything in it", async () => {
    const { client, database } = requireDatabase();
    const poll = await createMeetingPoll(database, pollInput, NOW);
    await joinMeetingPoll(database, poll.id, "Ana", busyAt("2026-12-07T14:00:00Z", "2026-12-07T15:00:00Z"), NOW);
    const afterExpiry = new Date(poll.expiresAt);

    expect(await readMeetingPoll(database, poll.id, afterExpiry)).toBeNull();
    expect(await deleteExpiredMeetingPolls(database, afterExpiry)).toBeGreaterThanOrEqual(1);

    const [remaining] = await client<{ total: number }[]>`
      SELECT
        (SELECT count(*) FROM "meeting_polls" WHERE "id" = ${poll.id}::uuid)
        + (SELECT count(*) FROM "meeting_poll_participants" WHERE "pollId" = ${poll.id}::uuid) AS "total"
    `;
    expect(Number(remaining?.total)).toBe(0);
  });

  it("does not find a poll from an id that is not one", async () => {
    const { database } = requireDatabase();
    expect(await readMeetingPoll(database, "not-a-poll", NOW)).toBeNull();
  });
});
