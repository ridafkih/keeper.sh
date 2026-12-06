import type { MeetingPollCreate, MeetingPollView } from "@keeper.sh/data-schemas";
import type { KeeperDatabase } from "@/types";
import type { TimeInterval } from "@/utils/free-time";
import { parseMeetingPollSchedule, resolveMeetingPollExpiry, resolveMeetingPollRange } from "./schedule";
import {
  findMeetingPoll,
  insertMeetingPoll,
  listMeetingPollParticipants,
  saveMeetingPollParticipant,
} from "./store";
import { buildMeetingPollView, toPollBusyTime } from "./view";

type BusyTimeReader = (range: TimeInterval, timeZone: string) => Promise<TimeInterval[]>;

const createMeetingPoll = async (
  database: KeeperDatabase,
  input: MeetingPollCreate,
  now: Date,
): Promise<MeetingPollView> => {
  const schedule = parseMeetingPollSchedule(input, now);
  const poll = await insertMeetingPoll(database, {
    ...schedule,
    expiresAt: resolveMeetingPollExpiry(now),
    title: input.title,
  });
  return buildMeetingPollView(poll, []);
};

const readMeetingPoll = async (
  database: KeeperDatabase,
  pollId: string,
  now: Date,
): Promise<MeetingPollView | null> => {
  const poll = await findMeetingPoll(database, pollId, now);
  if (!poll) {
    return null;
  }
  return buildMeetingPollView(poll, await listMeetingPollParticipants(database, poll.id));
};

const joinMeetingPoll = async (
  database: KeeperDatabase,
  pollId: string,
  name: string,
  readBusyTime: BusyTimeReader,
  now: Date,
): Promise<MeetingPollView | null> => {
  const poll = await findMeetingPoll(database, pollId, now);
  if (!poll) {
    return null;
  }
  const busyTime = await readBusyTime(resolveMeetingPollRange(poll), poll.timeZone);
  await saveMeetingPollParticipant(database, poll.id, name, toPollBusyTime(poll, busyTime));
  return buildMeetingPollView(poll, await listMeetingPollParticipants(database, poll.id));
};

export { createMeetingPoll, joinMeetingPoll, readMeetingPoll };
export type { BusyTimeReader };
