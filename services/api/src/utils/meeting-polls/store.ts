import {
  meetingPollBusyBlocksTable,
  meetingPollParticipantsTable,
  meetingPollsTable,
} from "@keeper.sh/database/schema";
import { MEETING_POLL_MAX_PARTICIPANTS } from "@keeper.sh/data-schemas";
import { and, asc, count, eq, gt, inArray } from "drizzle-orm";
import type { KeeperDatabase } from "@/types";
import type { MsInterval } from "@/utils/free-time";
import type { MeetingPollSchedule } from "./schedule";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface MeetingPollRecord extends MeetingPollSchedule {
  id: string;
  title: string;
  expiresAt: Date;
}

interface MeetingPollParticipantRecord {
  id: string;
  name: string;
  busy: MsInterval[];
}

class MeetingPollFullError extends Error {
  constructor() {
    super(`A poll can have at most ${MEETING_POLL_MAX_PARTICIPANTS} people`);
    this.name = "MeetingPollFullError";
  }
}

const toNameKey = (name: string): string => name.trim().toLocaleLowerCase();

const insertMeetingPoll = async (
  database: KeeperDatabase,
  poll: Omit<MeetingPollRecord, "id">,
): Promise<MeetingPollRecord> => {
  const [inserted] = await database.insert(meetingPollsTable).values(poll).returning();
  if (!inserted) {
    throw new Error("The poll was not saved");
  }
  return inserted;
};

const findMeetingPoll = async (
  database: KeeperDatabase,
  pollId: string,
  now: Date,
): Promise<MeetingPollRecord | null> => {
  if (!UUID_PATTERN.test(pollId)) {
    return null;
  }
  const [poll] = await database
    .select({
      dayEndMinute: meetingPollsTable.dayEndMinute,
      dayStartMinute: meetingPollsTable.dayStartMinute,
      durationMinutes: meetingPollsTable.durationMinutes,
      expiresAt: meetingPollsTable.expiresAt,
      firstDate: meetingPollsTable.firstDate,
      id: meetingPollsTable.id,
      lastDate: meetingPollsTable.lastDate,
      timeZone: meetingPollsTable.timeZone,
      title: meetingPollsTable.title,
    })
    .from(meetingPollsTable)
    .where(and(eq(meetingPollsTable.id, pollId), gt(meetingPollsTable.expiresAt, now)))
    .limit(1);
  return poll ?? null;
};

const listMeetingPollParticipants = async (
  database: KeeperDatabase,
  pollId: string,
): Promise<MeetingPollParticipantRecord[]> => {
  const participants = await database
    .select({ id: meetingPollParticipantsTable.id, name: meetingPollParticipantsTable.name })
    .from(meetingPollParticipantsTable)
    .where(eq(meetingPollParticipantsTable.pollId, pollId))
    .orderBy(asc(meetingPollParticipantsTable.createdAt), asc(meetingPollParticipantsTable.id));

  if (participants.length === 0) {
    return [];
  }

  const blocks = await database
    .select({
      endsAt: meetingPollBusyBlocksTable.endsAt,
      participantId: meetingPollBusyBlocksTable.participantId,
      startsAt: meetingPollBusyBlocksTable.startsAt,
    })
    .from(meetingPollBusyBlocksTable)
    .where(inArray(
      meetingPollBusyBlocksTable.participantId,
      participants.map(({ id }) => id),
    ))
    .orderBy(asc(meetingPollBusyBlocksTable.startsAt));

  return participants.map((participant) => ({
    ...participant,
    busy: blocks
      .filter((block) => block.participantId === participant.id)
      .map((block) => ({ end: block.endsAt.getTime(), start: block.startsAt.getTime() })),
  }));
};

const saveMeetingPollParticipant = (
  database: KeeperDatabase,
  pollId: string,
  name: string,
  busy: MsInterval[],
): Promise<void> => database.transaction(async (transaction) => {
  const nameKey = toNameKey(name);
  await transaction
    .delete(meetingPollParticipantsTable)
    .where(and(
      eq(meetingPollParticipantsTable.pollId, pollId),
      eq(meetingPollParticipantsTable.nameKey, nameKey),
    ));

  const [existing] = await transaction
    .select({ total: count() })
    .from(meetingPollParticipantsTable)
    .where(eq(meetingPollParticipantsTable.pollId, pollId));
  if ((existing?.total ?? 0) >= MEETING_POLL_MAX_PARTICIPANTS) {
    throw new MeetingPollFullError();
  }

  const [participant] = await transaction
    .insert(meetingPollParticipantsTable)
    .values({ name, nameKey, pollId })
    .returning({ id: meetingPollParticipantsTable.id });
  if (!participant || busy.length === 0) {
    return;
  }

  await transaction.insert(meetingPollBusyBlocksTable).values(busy.map((interval) => ({
    endsAt: new Date(interval.end),
    participantId: participant.id,
    startsAt: new Date(interval.start),
  })));
});

export {
  findMeetingPoll,
  insertMeetingPoll,
  listMeetingPollParticipants,
  MeetingPollFullError,
  saveMeetingPollParticipant,
};
export type { MeetingPollParticipantRecord, MeetingPollRecord };
