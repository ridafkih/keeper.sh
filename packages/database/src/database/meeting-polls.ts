import type { BunSQLDatabase } from "drizzle-orm/bun-sql";
import { lte } from "drizzle-orm";
import { meetingPollsTable } from "./schema";

type MeetingPollCleanupDatabase = Pick<BunSQLDatabase, "delete">;

const deleteExpiredMeetingPolls = async (
  database: MeetingPollCleanupDatabase,
  now: Date,
): Promise<number> => {
  const deleted = await database
    .delete(meetingPollsTable)
    .where(lte(meetingPollsTable.expiresAt, now))
    .returning({ id: meetingPollsTable.id });
  return deleted.length;
};

export { deleteExpiredMeetingPolls };
export type { MeetingPollCleanupDatabase };
