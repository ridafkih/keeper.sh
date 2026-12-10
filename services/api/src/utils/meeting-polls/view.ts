import type { MeetingPollView } from "@keeper.sh/data-schemas";
import type { TimeInterval } from "@/utils/free-time";
import { formatWallClock, resolveMeetingPollWindows } from "./schedule";
import { clipToWindows, rankSlots } from "./slots";
import type { MeetingPollParticipantRecord, MeetingPollRecord } from "./store";

const MAX_LISTED_SLOTS = 60;

const toPollBusyTime = (poll: MeetingPollRecord, intervals: TimeInterval[]) =>
  clipToWindows(
    intervals.map(({ end, start }) => ({ end: end.getTime(), start: start.getTime() })),
    resolveMeetingPollWindows(poll),
  );

const buildMeetingPollView = (
  poll: MeetingPollRecord,
  participants: MeetingPollParticipantRecord[],
): MeetingPollView => {
  const slots = rankSlots(
    resolveMeetingPollWindows(poll),
    participants.map(({ busy, id }) => ({ busy, participantId: id })),
    poll.durationMinutes,
  ).slice(0, MAX_LISTED_SLOTS);

  return {
    dayEnd: formatWallClock(poll.dayEndMinute),
    dayStart: formatWallClock(poll.dayStartMinute),
    durationMinutes: poll.durationMinutes,
    expiresAt: poll.expiresAt.toISOString(),
    firstDate: poll.firstDate,
    id: poll.id,
    lastDate: poll.lastDate,
    participants: participants.map(({ id, name }) => ({ id, name })),
    slots: slots.map((slot) => ({
      busyParticipantIds: slot.busyParticipantIds,
      end: new Date(slot.end).toISOString(),
      start: new Date(slot.start).toISOString(),
    })),
    timeZone: poll.timeZone,
    title: poll.title,
  };
};

export { buildMeetingPollView, toPollBusyTime };
