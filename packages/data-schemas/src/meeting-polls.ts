import { type } from "arktype";

const MEETING_POLL_LIFETIME_DAYS = 30;
const MEETING_POLL_MAX_DAYS = 31;
const MEETING_POLL_MAX_PARTICIPANTS = 50;
const MEETING_POLL_MAX_TITLE_LENGTH = 120;
const MEETING_POLL_MAX_NAME_LENGTH = 60;
const MEETING_POLL_MIN_DURATION_MINUTES = 15;
const MEETING_POLL_MAX_DURATION_MINUTES = 480;
const MEETING_POLL_MAX_CALENDARS = 20;
const MEETING_POLL_MAX_ICS_LENGTH = 5_000_000;

const CALENDAR_DATE_PATTERN = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const WALL_CLOCK_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

const meetingPollTitleSchema = type("string").pipe((value) => value.trim()).to(
  `0 < string <= ${MEETING_POLL_MAX_TITLE_LENGTH}`,
);
const meetingPollNameSchema = type("string").pipe((value) => value.trim()).to(
  `0 < string <= ${MEETING_POLL_MAX_NAME_LENGTH}`,
);

const meetingPollCreateSchema = type({
  "+": "reject",
  title: meetingPollTitleSchema,
  firstDate: CALENDAR_DATE_PATTERN,
  lastDate: CALENDAR_DATE_PATTERN,
  dayStart: WALL_CLOCK_PATTERN,
  dayEnd: WALL_CLOCK_PATTERN,
  durationMinutes: `${MEETING_POLL_MIN_DURATION_MINUTES} <= number.integer <= ${MEETING_POLL_MAX_DURATION_MINUTES}`,
  timeZone: "0 < string <= 64",
});
type MeetingPollCreate = typeof meetingPollCreateSchema.infer;

const meetingPollLinkJoinSchema = type({
  "+": "reject",
  name: meetingPollNameSchema,
  icsUrl: "0 < string <= 2048",
});

const meetingPollFileJoinSchema = type({
  "+": "reject",
  name: meetingPollNameSchema,
  ics: `0 < string <= ${MEETING_POLL_MAX_ICS_LENGTH}`,
});

const meetingPollIcsJoinSchema = meetingPollLinkJoinSchema.or(meetingPollFileJoinSchema);
type MeetingPollIcsJoin = typeof meetingPollIcsJoinSchema.infer;

const meetingPollCalendarJoinSchema = type({
  "+": "reject",
  name: meetingPollNameSchema,
  calendarIds: type("string.uuid").array().atLeastLength(1).atMostLength(MEETING_POLL_MAX_CALENDARS),
});
type MeetingPollCalendarJoin = typeof meetingPollCalendarJoinSchema.infer;

interface MeetingPollParticipant {
  id: string;
  name: string;
}

interface MeetingPollSlot {
  start: string;
  end: string;
  busyParticipantIds: string[];
}

interface MeetingPollView {
  id: string;
  title: string;
  firstDate: string;
  lastDate: string;
  dayStart: string;
  dayEnd: string;
  durationMinutes: number;
  timeZone: string;
  expiresAt: string;
  participants: MeetingPollParticipant[];
  slots: MeetingPollSlot[];
}

export {
  MEETING_POLL_LIFETIME_DAYS,
  MEETING_POLL_MAX_CALENDARS,
  MEETING_POLL_MAX_DAYS,
  MEETING_POLL_MAX_DURATION_MINUTES,
  MEETING_POLL_MAX_ICS_LENGTH,
  MEETING_POLL_MAX_NAME_LENGTH,
  MEETING_POLL_MAX_PARTICIPANTS,
  MEETING_POLL_MAX_TITLE_LENGTH,
  MEETING_POLL_MIN_DURATION_MINUTES,
  meetingPollCalendarJoinSchema,
  meetingPollCreateSchema,
  meetingPollIcsJoinSchema,
};
export type {
  MeetingPollCalendarJoin,
  MeetingPollCreate,
  MeetingPollIcsJoin,
  MeetingPollParticipant,
  MeetingPollSlot,
  MeetingPollView,
};
