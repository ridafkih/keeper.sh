import { instantToWallTime, wallTimeToInstant } from "@keeper.sh/calendar";
import { MS_PER_DAY } from "@keeper.sh/constants";
import { MEETING_POLL_LIFETIME_DAYS, MEETING_POLL_MAX_DAYS } from "@keeper.sh/data-schemas";
import type { MeetingPollCreate } from "@keeper.sh/data-schemas";
import {
  buildCandidateWindows,
  FreeTimeValidationError,
  parseWorkingHours,
  resolveRequestTimeZone,
} from "@/utils/free-time";
import type { MsInterval, TimeInterval } from "@/utils/free-time";

const MINUTES_PER_HOUR = 60;

interface MeetingPollSchedule {
  firstDate: string;
  lastDate: string;
  dayStartMinute: number;
  dayEndMinute: number;
  durationMinutes: number;
  timeZone: string;
}

const parseCalendarDate = (value: string): number => {
  const [year, month, day] = value.split("-").map(Number);
  const date = Date.UTC(year ?? 0, (month ?? 1) - 1, day ?? 1);
  if (new Date(date).toISOString().slice(0, 10) !== value) {
    throw new FreeTimeValidationError(`${value} is not a calendar date`);
  }
  return date;
};

const formatCalendarDate = (date: number): string => new Date(date).toISOString().slice(0, 10);

const formatWallClock = (minute: number): string => {
  const hours = String(Math.floor(minute / MINUTES_PER_HOUR)).padStart(2, "0");
  const minutes = String(minute % MINUTES_PER_HOUR).padStart(2, "0");
  return `${hours}:${minutes}`;
};

const localDateOf = (instant: Date, timeZone: string): number => {
  const wallTime = instantToWallTime(instant, timeZone);
  return Date.UTC(wallTime.getUTCFullYear(), wallTime.getUTCMonth(), wallTime.getUTCDate());
};

const resolveMeetingPollExpiry = (now: Date): Date =>
  new Date(now.getTime() + MEETING_POLL_LIFETIME_DAYS * MS_PER_DAY);

const parseMeetingPollSchedule = (input: MeetingPollCreate, now: Date): MeetingPollSchedule => {
  const timeZone = resolveRequestTimeZone(input.timeZone);
  const workingHours = parseWorkingHours(input.dayStart, input.dayEnd, null);
  if (!workingHours) {
    throw new FreeTimeValidationError("dayStart and dayEnd are required");
  }
  if (workingHours.endMinute - workingHours.startMinute < input.durationMinutes) {
    throw new FreeTimeValidationError("The meeting is longer than the hours of each day");
  }

  const firstDate = parseCalendarDate(input.firstDate);
  const lastDate = parseCalendarDate(input.lastDate);
  if (lastDate < firstDate) {
    throw new FreeTimeValidationError("The last day is before the first day");
  }
  if ((lastDate - firstDate) / MS_PER_DAY + 1 > MEETING_POLL_MAX_DAYS) {
    throw new FreeTimeValidationError(`A poll can cover at most ${MEETING_POLL_MAX_DAYS} days`);
  }
  if (firstDate < localDateOf(now, timeZone)) {
    throw new FreeTimeValidationError("The first day has already passed");
  }
  if (lastDate > localDateOf(resolveMeetingPollExpiry(now), timeZone)) {
    throw new FreeTimeValidationError(
      `The last day must be within ${MEETING_POLL_LIFETIME_DAYS} days, when the poll is deleted`,
    );
  }

  return {
    dayEndMinute: workingHours.endMinute,
    dayStartMinute: workingHours.startMinute,
    durationMinutes: input.durationMinutes,
    firstDate: formatCalendarDate(firstDate),
    lastDate: formatCalendarDate(lastDate),
    timeZone,
  };
};

const resolveMeetingPollRange = (schedule: MeetingPollSchedule): TimeInterval => ({
  end: wallTimeToInstant(
    new Date(parseCalendarDate(schedule.lastDate) + MS_PER_DAY),
    schedule.timeZone,
  ),
  start: wallTimeToInstant(new Date(parseCalendarDate(schedule.firstDate)), schedule.timeZone),
});

const resolveMeetingPollWindows = (schedule: MeetingPollSchedule): MsInterval[] => {
  const range = resolveMeetingPollRange(schedule);
  return buildCandidateWindows(
    { end: range.end.getTime(), start: range.start.getTime() },
    schedule.timeZone,
    { days: null, endMinute: schedule.dayEndMinute, startMinute: schedule.dayStartMinute },
  );
};

export {
  formatWallClock,
  parseMeetingPollSchedule,
  resolveMeetingPollExpiry,
  resolveMeetingPollRange,
  resolveMeetingPollWindows,
};
export type { MeetingPollSchedule };
