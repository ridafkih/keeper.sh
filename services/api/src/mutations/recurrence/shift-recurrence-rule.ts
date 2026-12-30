import type ICAL from "ical.js";
import { MS_PER_DAY } from "@keeper.sh/constants";
import { SeriesEditError } from "./series-edit-error";

type RecurrenceRule = InstanceType<typeof ICAL.Recur>;
type RulePart = keyof RecurrenceRule["parts"];

interface ScheduleShift {
  firstStart: Date;
  isAllDay: boolean;
  selectedStart: Date;
  targetStart: Date;
}

interface OrdinalWeekday {
  day: string;
  ordinal: number | null;
}

const DAYS_PER_WEEK = 7;
const WEEKDAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
const LAST_ORDINAL = -1;
const LAST_ORDINAL_IN_EVERY_MONTH = 4;
const LAST_DAY_IN_EVERY_MONTH = 28;
const FEBRUARY = 1;
const SUB_DAILY_FREQUENCIES = new Set(["HOURLY", "MINUTELY", "SECONDLY"]);
const TIME_OF_DAY_PARTS = ["BYHOUR", "BYMINUTE", "BYSECOND"] as const;
const TIME_OF_DAY_PART_NAMES: ReadonlySet<string> = new Set(TIME_OF_DAY_PARTS);
const ORDINAL_WEEKDAY_PATTERN = /^(?<ordinal>[+-]?\d+)?(?<day>[A-Z]{2})$/u;

const startOfDay = (wallTime: Date): number =>
  Date.UTC(wallTime.getUTCFullYear(), wallTime.getUTCMonth(), wallTime.getUTCDate());

const countDaysBetween = (from: Date, to: Date): number =>
  Math.round((startOfDay(to) - startOfDay(from)) / MS_PER_DAY);

const addDays = (wallTime: Date, days: number): Date =>
  new Date(wallTime.getTime() + days * MS_PER_DAY);

const atTimeOfDay = (date: Date, timeOfDay: Date): Date =>
  new Date(startOfDay(date) + (timeOfDay.getTime() - startOfDay(timeOfDay)));

const readWeekday = (wallTime: Date): string => WEEKDAYS[wallTime.getUTCDay()] ?? "";

const countDaysInMonth = (year: number, month: number): number =>
  new Date(Date.UTC(year, month + 1, 0)).getUTCDate();

const isSameMonth = (first: Date, second: Date): boolean =>
  first.getUTCFullYear() === second.getUTCFullYear()
  && first.getUTCMonth() === second.getUTCMonth();

const readTimeOfDayPart = (wallTime: Date, part: (typeof TIME_OF_DAY_PARTS)[number]): number => {
  if (part === "BYHOUR") {
    return wallTime.getUTCHours();
  }
  if (part === "BYMINUTE") {
    return wallTime.getUTCMinutes();
  }
  return wallTime.getUTCSeconds();
};

const isTimeOfDayEqual = (first: Date, second: Date): boolean =>
  TIME_OF_DAY_PARTS.every((part) => readTimeOfDayPart(first, part) === readTimeOfDayPart(second, part));

const shiftTimeOfDay = (rule: RecurrenceRule, shift: ScheduleShift): void => {
  const { BYHOUR: _hour, BYMINUTE: _minute, BYSECOND: _second, ...datePartsOnly } = rule.parts;
  for (const part of TIME_OF_DAY_PARTS) {
    const values = rule.parts[part];
    if (!values) {
      continue;
    }
    if (values.length !== 1 || values[0] !== readTimeOfDayPart(shift.selectedStart, part)) {
      throw new SeriesEditError(
        "This series repeats at several times of day, so its time cannot be changed for more than one occurrence.",
      );
    }
    rule.setComponent(part, [readTimeOfDayPart(shift.targetStart, part)]);
  }
  if (shift.isAllDay) {
    rule.parts = datePartsOnly;
  }
};

const refuseDayChange = (): never => {
  throw new SeriesEditError(
    "This series repeats on a pattern whose day cannot be moved. Change a single occurrence, or edit the repeat pattern in your calendar app.",
  );
};

const assertOnlyRuleParts = (rule: RecurrenceRule, allowed: readonly RulePart[]): void => {
  const allowedNames: ReadonlySet<string> = new Set(allowed);
  const hasOtherPart = Object.keys(rule.parts).some(
    (part) => !allowedNames.has(part) && !TIME_OF_DAY_PART_NAMES.has(part),
  );
  if (hasOtherPart) {
    refuseDayChange();
  }
};

const parseOrdinalWeekday = (value: string): OrdinalWeekday => {
  const groups = ORDINAL_WEEKDAY_PATTERN.exec(value)?.groups;
  if (!groups?.day) {
    return refuseDayChange();
  }
  if (!groups.ordinal) {
    return { day: groups.day, ordinal: null };
  }
  return { day: groups.day, ordinal: Number(groups.ordinal) };
};

const getPositionInWeek = (weekday: string, weekStart: number): number =>
  (WEEKDAYS.indexOf(weekday) - weekStart + DAYS_PER_WEEK) % DAYS_PER_WEEK;

const shiftOneOfSeveralWeekdays = (
  rule: RecurrenceRule,
  weekdays: string[],
  shift: ScheduleShift,
  dayShift: number,
): Date => {
  const weekStart = Number(rule.wkst) - 1;
  const selectedDay = readWeekday(shift.selectedStart);
  const targetDay = readWeekday(shift.targetStart);
  const selectedPosition = getPositionInWeek(selectedDay, weekStart);
  const targetPosition = getPositionInWeek(targetDay, weekStart);
  const earliest = Math.min(selectedPosition, targetPosition);
  const latest = Math.max(selectedPosition, targetPosition);
  const passesAnotherDay = weekdays.some((weekday) => {
    const position = getPositionInWeek(weekday, weekStart);
    return weekday !== selectedDay && position >= earliest && position <= latest;
  });
  if (targetPosition - selectedPosition !== dayShift || passesAnotherDay) {
    throw new SeriesEditError(
      `This series repeats on several days (${weekdays.join(", ")}). A day can only move within its week, without reaching or passing another of those days.`,
    );
  }

  rule.setComponent("BYDAY", weekdays.map((weekday) => {
    if (weekday === selectedDay) {
      return targetDay;
    }
    return weekday;
  }));
  if (readWeekday(shift.firstStart) === selectedDay) {
    return addDays(shift.firstStart, dayShift);
  }
  return shift.firstStart;
};

const shiftWeekly = (rule: RecurrenceRule, shift: ScheduleShift, dayShift: number): Date => {
  assertOnlyRuleParts(rule, ["BYDAY"]);
  const weekdays = (rule.parts.BYDAY ?? []).map((value) => parseOrdinalWeekday(value).day);
  if (weekdays.length > 1) {
    return shiftOneOfSeveralWeekdays(rule, weekdays, shift, dayShift);
  }
  if (weekdays.length === 1) {
    rule.setComponent("BYDAY", [readWeekday(shift.targetStart)]);
  }
  return addDays(shift.firstStart, dayShift);
};

const resolveTargetOrdinal = (ordinal: number, targetStart: Date): number => {
  const day = targetStart.getUTCDate();
  if (ordinal === LAST_ORDINAL) {
    const daysInMonth = countDaysInMonth(targetStart.getUTCFullYear(), targetStart.getUTCMonth());
    if (day + DAYS_PER_WEEK <= daysInMonth) {
      return refuseDayChange();
    }
    return LAST_ORDINAL;
  }
  const targetOrdinal = Math.ceil(day / DAYS_PER_WEEK);
  if (ordinal < 1 || ordinal > LAST_ORDINAL_IN_EVERY_MONTH || targetOrdinal > LAST_ORDINAL_IN_EVERY_MONTH) {
    return refuseDayChange();
  }
  return targetOrdinal;
};

const findOrdinalWeekday = (month: Date, weekday: string, ordinal: number): Date => {
  const year = month.getUTCFullYear();
  const monthIndex = month.getUTCMonth();
  const weekdayIndex = WEEKDAYS.indexOf(weekday);
  if (ordinal === LAST_ORDINAL) {
    const lastDay = new Date(Date.UTC(year, monthIndex + 1, 0));
    return addDays(lastDay, -((lastDay.getUTCDay() - weekdayIndex + DAYS_PER_WEEK) % DAYS_PER_WEEK));
  }
  const firstDay = new Date(Date.UTC(year, monthIndex, 1));
  const daysToWeekday = (weekdayIndex - firstDay.getUTCDay() + DAYS_PER_WEEK) % DAYS_PER_WEEK;
  return addDays(firstDay, daysToWeekday + (ordinal - 1) * DAYS_PER_WEEK);
};

const shiftMonthlyWeekday = (rule: RecurrenceRule, weekdays: string[], shift: ScheduleShift): Date => {
  assertOnlyRuleParts(rule, ["BYDAY"]);
  const [weekday] = weekdays;
  if (!weekday || weekdays.length !== 1) {
    return refuseDayChange();
  }
  const { ordinal } = parseOrdinalWeekday(weekday);
  if (ordinal === null) {
    return refuseDayChange();
  }
  const targetDay = readWeekday(shift.targetStart);
  const targetOrdinal = resolveTargetOrdinal(ordinal, shift.targetStart);
  rule.setComponent("BYDAY", [`${targetOrdinal}${targetDay}`]);
  return findOrdinalWeekday(shift.firstStart, targetDay, targetOrdinal);
};

const assertSinglePartValue = (values: number[], expected: number): void => {
  if (values.length !== 1 || values[0] !== expected) {
    refuseDayChange();
  }
};

const shiftMonthDay = (rule: RecurrenceRule, shift: ScheduleShift): void => {
  if (!rule.parts.BYMONTHDAY) {
    return;
  }
  assertSinglePartValue(rule.parts.BYMONTHDAY, shift.selectedStart.getUTCDate());
  rule.setComponent("BYMONTHDAY", [shift.targetStart.getUTCDate()]);
};

const shiftMonthly = (rule: RecurrenceRule, shift: ScheduleShift): Date => {
  if (!isSameMonth(shift.selectedStart, shift.targetStart)) {
    throw new SeriesEditError("A monthly series can only move to another day of the same month.");
  }
  if (rule.parts.BYDAY) {
    return shiftMonthlyWeekday(rule, rule.parts.BYDAY, shift);
  }
  assertOnlyRuleParts(rule, ["BYMONTHDAY"]);
  const targetDay = shift.targetStart.getUTCDate();
  if (shift.selectedStart.getUTCDate() > LAST_DAY_IN_EVERY_MONTH || targetDay > LAST_DAY_IN_EVERY_MONTH) {
    throw new SeriesEditError(
      "A monthly series cannot be moved to or from the 29th, 30th or 31st, because some months do not have that day.",
    );
  }
  shiftMonthDay(rule, shift);
  return new Date(Date.UTC(
    shift.firstStart.getUTCFullYear(),
    shift.firstStart.getUTCMonth(),
    targetDay,
  ));
};

const isLeapDay = (date: Date): boolean =>
  date.getUTCMonth() === FEBRUARY && date.getUTCDate() > LAST_DAY_IN_EVERY_MONTH;

const shiftYearly = (rule: RecurrenceRule, shift: ScheduleShift): Date => {
  assertOnlyRuleParts(rule, ["BYMONTH", "BYMONTHDAY"]);
  const { firstStart, selectedStart, targetStart } = shift;
  if (
    selectedStart.getUTCFullYear() !== targetStart.getUTCFullYear()
    || isLeapDay(selectedStart)
    || isLeapDay(targetStart)
  ) {
    throw new SeriesEditError(
      "A yearly series can only move to another day of the same year, and not to or from February 29.",
    );
  }
  if (rule.parts.BYMONTHDAY && !rule.parts.BYMONTH) {
    return refuseDayChange();
  }
  if (rule.parts.BYMONTH) {
    assertSinglePartValue(rule.parts.BYMONTH, selectedStart.getUTCMonth() + 1);
    rule.setComponent("BYMONTH", [targetStart.getUTCMonth() + 1]);
  }
  shiftMonthDay(rule, shift);
  return new Date(Date.UTC(
    firstStart.getUTCFullYear(),
    targetStart.getUTCMonth(),
    targetStart.getUTCDate(),
  ));
};

const shiftDay = (rule: RecurrenceRule, shift: ScheduleShift): Date => {
  const dayShift = countDaysBetween(shift.selectedStart, shift.targetStart);
  if (dayShift === 0) {
    return shift.firstStart;
  }
  switch (rule.freq) {
    case "DAILY": {
      assertOnlyRuleParts(rule, []);
      return addDays(shift.firstStart, dayShift);
    }
    case "WEEKLY": {
      return shiftWeekly(rule, shift, dayShift);
    }
    case "MONTHLY": {
      return shiftMonthly(rule, shift);
    }
    case "YEARLY": {
      return shiftYearly(rule, shift);
    }
    default: {
      return refuseDayChange();
    }
  }
};

const shiftRecurrenceRule = (rule: RecurrenceRule, shift: ScheduleShift): Date => {
  if (SUB_DAILY_FREQUENCIES.has(rule.freq)) {
    throw new SeriesEditError(
      "This series repeats several times a day, so its time can only be changed for one occurrence.",
    );
  }
  if (shift.isAllDay || !isTimeOfDayEqual(shift.selectedStart, shift.targetStart)) {
    shiftTimeOfDay(rule, shift);
  }
  return atTimeOfDay(shiftDay(rule, shift), shift.targetStart);
};

export { shiftRecurrenceRule };
export type { RecurrenceRule, ScheduleShift };
