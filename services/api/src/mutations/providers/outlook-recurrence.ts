import type { OutlookRecurrence } from "@keeper.sh/data-schemas";
import ICAL from "ical.js";
import { MS_PER_DAY } from "@keeper.sh/constants";
import { instantToWallTime, wallTimeToInstant } from "@keeper.sh/calendar";
import type { EventState, SeriesRecurrence } from "../recurrence/provider-series/types";
import { SeriesEditError } from "../recurrence/series-edit-error";

type RecurrencePattern = OutlookRecurrence["pattern"];
type RecurrenceRange = OutlookRecurrence["range"];

const WEEKDAYS: Record<string, string> = {
  friday: "FR",
  monday: "MO",
  saturday: "SA",
  sunday: "SU",
  thursday: "TH",
  tuesday: "TU",
  wednesday: "WE",
};
const WEEK_INDEXES: Record<string, number> = { first: 1, fourth: 4, last: -1, second: 2, third: 3 };
const LAST_DAY_IN_EVERY_MONTH = 28;
const MS_PER_SECOND = 1000;
const UTC_ZONE = "UTC";
const ORDINAL_WEEKDAY = /^(?<ordinal>[+-]?\d+)?(?<day>[A-Z]{2})$/u;

const refusePattern = (): never => {
  throw new SeriesEditError(
    "This series repeats on a pattern Keeper.sh cannot rewrite. Change one occurrence at a time, or edit the series in Outlook.",
  );
};

const readWeekday = (name: string | undefined): string =>
  WEEKDAYS[name?.toLowerCase() ?? ""] ?? refusePattern();

const findName = <Value>(names: Record<string, Value>, value: Value): string =>
  Object.keys(names).find((name) => names[name] === value) ?? refusePattern();

const buildMonthDayParts = (dayOfMonth: number | undefined): string[] => {
  if (!dayOfMonth) {
    return refusePattern();
  }
  if (dayOfMonth <= LAST_DAY_IN_EVERY_MONTH) {
    return [`BYMONTHDAY=${dayOfMonth}`];
  }
  const days = Array.from(
    { length: dayOfMonth - LAST_DAY_IN_EVERY_MONTH + 1 },
    (_value, index) => LAST_DAY_IN_EVERY_MONTH + index,
  );
  return [`BYMONTHDAY=${days.join(",")}`, "BYSETPOS=-1"];
};

const buildRelativeDayParts = ({ daysOfWeek, index }: RecurrencePattern): string[] => {
  const weekdays = (daysOfWeek ?? []).map((name) => readWeekday(name));
  const position = WEEK_INDEXES[index?.toLowerCase() ?? "first"] ?? refusePattern();
  if (weekdays.length === 0) {
    return refusePattern();
  }
  if (weekdays.length === 1) {
    return [`BYDAY=${position}${weekdays[0]}`];
  }
  return [`BYDAY=${weekdays.join(",")}`, `BYSETPOS=${position}`];
};

const buildMonthPart = ({ month }: RecurrencePattern): string => {
  if (!month) {
    return refusePattern();
  }
  return `BYMONTH=${month}`;
};

const buildPatternParts = (pattern: RecurrencePattern): string[] => {
  switch (pattern.type.toLowerCase()) {
    case "daily": {
      return ["FREQ=DAILY"];
    }
    case "weekly": {
      const weekdays = (pattern.daysOfWeek ?? []).map((name) => readWeekday(name));
      return [
        "FREQ=WEEKLY",
        `BYDAY=${weekdays.join(",")}`,
        `WKST=${readWeekday(pattern.firstDayOfWeek ?? "sunday")}`,
      ];
    }
    case "absolutemonthly": {
      return ["FREQ=MONTHLY", ...buildMonthDayParts(pattern.dayOfMonth)];
    }
    case "relativemonthly": {
      return ["FREQ=MONTHLY", ...buildRelativeDayParts(pattern)];
    }
    case "absoluteyearly": {
      return ["FREQ=YEARLY", buildMonthPart(pattern), ...buildMonthDayParts(pattern.dayOfMonth)];
    }
    case "relativeyearly": {
      return ["FREQ=YEARLY", buildMonthPart(pattern), ...buildRelativeDayParts(pattern)];
    }
    default: {
      return refusePattern();
    }
  }
};

const formatIcsInstant = (instant: Date): string =>
  `${instant.toISOString().slice(0, 19).replaceAll(/[-:]/gu, "")}Z`;

const buildRangePart = (range: RecurrenceRange, isAllDay: boolean, timeZone: string): string[] => {
  switch (range.type.toLowerCase()) {
    case "noend": {
      return [];
    }
    case "numbered": {
      if (!range.numberOfOccurrences) {
        return refusePattern();
      }
      return [`COUNT=${range.numberOfOccurrences}`];
    }
    case "enddate": {
      if (!range.endDate) {
        return refusePattern();
      }
      if (isAllDay) {
        return [`UNTIL=${range.endDate.replaceAll("-", "")}`];
      }
      const lastMoment = new Date(Date.parse(`${range.endDate}T00:00:00Z`) + MS_PER_DAY - MS_PER_SECOND);
      return [`UNTIL=${formatIcsInstant(wallTimeToInstant(lastMoment, timeZone))}`];
    }
    default: {
      return refusePattern();
    }
  }
};

const buildRecurrenceRule = (
  recurrence: OutlookRecurrence,
  isAllDay: boolean,
  timeZone: string,
): string => [
  ...buildPatternParts(recurrence.pattern),
  `INTERVAL=${recurrence.pattern.interval}`,
  ...buildRangePart(recurrence.range, isAllDay, timeZone),
].join(";");

const formatLocalDate = (instant: Date, isAllDay: boolean, timeZone: string): string => {
  if (isAllDay || timeZone === UTC_ZONE) {
    return instant.toISOString().slice(0, 10);
  }
  return instantToWallTime(instant, timeZone).toISOString().slice(0, 10);
};

const omitUnusedParts = ({ dayOfMonth, month, ...pattern }: RecurrencePattern): RecurrencePattern => ({
  ...pattern,
  ...(dayOfMonth && { dayOfMonth }),
  ...(month && { month }),
});

const shiftPattern = (source: RecurrencePattern, rule: string): RecurrencePattern => {
  const pattern = omitUnusedParts(source);
  const { parts } = ICAL.Recur.fromString(rule);
  if (parts.BYSETPOS) {
    return pattern;
  }
  const weekdays = (parts.BYDAY ?? []).map((value) => {
    const groups = ORDINAL_WEEKDAY.exec(value)?.groups;
    return { day: groups?.day ?? "", ordinal: Number(groups?.ordinal ?? 0) };
  });
  const ordinal = weekdays.at(0)?.ordinal;
  const [month] = parts.BYMONTH ?? [];
  const [dayOfMonth] = parts.BYMONTHDAY ?? [];
  return {
    ...pattern,
    ...(weekdays.length > 0 && { daysOfWeek: weekdays.map(({ day }) => findName(WEEKDAYS, day)) }),
    ...(ordinal && { index: findName(WEEK_INDEXES, ordinal) }),
    ...(month && { month }),
    ...(dayOfMonth && { dayOfMonth }),
  };
};

const buildRange = (
  state: EventState,
  { rule, slotsThroughEnd }: SeriesRecurrence,
  timeZoneName: string,
): RecurrenceRange => {
  const { isAllDay, start } = state;
  const shared = {
    recurrenceTimeZone: timeZoneName,
    startDate: formatLocalDate(start.instant, isAllDay, start.timeZone),
  };
  const { count } = ICAL.Recur.fromString(rule);
  if (count) {
    return { ...shared, numberOfOccurrences: count, type: "numbered" };
  }
  const lastSlot = slotsThroughEnd.at(-1);
  if (lastSlot) {
    return {
      ...shared,
      endDate: formatLocalDate(lastSlot, isAllDay, start.timeZone),
      type: "endDate",
    };
  }
  return { ...shared, type: "noEnd" };
};

const buildOutlookRecurrence = (
  source: OutlookRecurrence,
  state: EventState,
  recurrence: SeriesRecurrence,
  timeZoneName: string,
): OutlookRecurrence => {
  const rule = recurrence.rule.replace(/^RRULE[^:]*:/iu, "");
  return {
    pattern: shiftPattern(source.pattern, rule),
    range: buildRange(state, { ...recurrence, rule }, timeZoneName),
  };
};

export { buildOutlookRecurrence, buildRecurrenceRule, formatLocalDate };
