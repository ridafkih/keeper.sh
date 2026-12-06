import { parseCsv } from "@/utils/csv";
import { serializeIcsCalendar, type IcsEventContent, type IcsEventTime } from "@/utils/ics";
import { isKnownTimeZone, utcToWallClock, wallClockToUtc } from "@/utils/zoned-time";

type CsvField =
  | "summary"
  | "startDate"
  | "startTime"
  | "endDate"
  | "endTime"
  | "allDay"
  | "timeZone"
  | "description"
  | "location"
  | "status"
  | "recurrenceRule"
  | "uid";

const FIELD_ALIASES: Record<CsvField, string[]> = {
  summary: ["subject", "title", "summary", "event", "eventname", "eventtitle", "name"],
  startDate: ["startdate", "start", "startdatetime", "date", "begins", "from"],
  startTime: ["starttime", "time"],
  endDate: ["enddate", "end", "enddatetime", "ends", "to", "until"],
  endTime: ["endtime"],
  allDay: ["alldayevent", "allday"],
  timeZone: ["timezone", "tz", "tzid", "zone"],
  description: ["description", "notes", "details", "body"],
  location: ["location", "place", "venue", "where", "address"],
  status: ["status"],
  recurrenceRule: ["repeats", "rrule", "recurrence", "recurrencerule", "repeat"],
  uid: ["uid", "icaluid", "eventuid"],
};

const TRUE_VALUES = new Set(["true", "yes", "y", "1", "x"]);
const EVENT_STATUSES = new Set(["TENTATIVE", "CONFIRMED", "CANCELLED"]);
const RRULE_PREFIX = /^RRULE:/i;
const RRULE_FREQUENCY = /(^|;)FREQ=[A-Z]+(;|$)/;
const HOUR_IN_MILLISECONDS = 3_600_000;
const HEADER_ROW_NUMBER = 1;

const ISO_DATE = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/;
const US_DATE = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/;
const DOTTED_DATE = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/;
const TIME = /^(\d{1,2})(?::(\d{2}))?(?::(\d{2}))?\s*([ap]\.?m\.?)?$/i;

export interface CalendarDate {
  year: number;
  month: number;
  day: number;
}

export interface ClockTime {
  hour: number;
  minute: number;
  second: number;
}

export interface CsvRowProblem {
  row: number;
  message: string;
}

export interface CsvToIcsResult {
  calendar: string | null;
  eventCount: number;
  problems: CsvRowProblem[];
  missingColumns: string[];
}

export interface CsvToIcsOptions {
  timeZone: string;
  stamp: Date;
  createUid: () => string;
}

function normalizeHeader(value: string): string {
  return value.toLowerCase().replace(/[^a-z]/g, "");
}

function mapColumns(header: string[]): Partial<Record<CsvField, number>> {
  const normalized = header.map(normalizeHeader);
  const columns: Partial<Record<CsvField, number>> = {};

  for (const [field, aliases] of Object.entries(FIELD_ALIASES) as [CsvField, string[]][]) {
    const index = aliases
      .map((alias) => normalized.indexOf(alias))
      .find((candidate) => candidate !== -1);
    if (index !== undefined) columns[field] = index;
  }

  return columns;
}

function isRealDate({ year, month, day }: CalendarDate): boolean {
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

export function parseCalendarDate(value: string): CalendarDate | null {
  const text = value.trim();
  const iso = text.match(ISO_DATE);
  const us = text.match(US_DATE);
  const dotted = text.match(DOTTED_DATE);

  let date: CalendarDate | null = null;
  if (iso) date = { year: Number(iso[1]), month: Number(iso[2]), day: Number(iso[3]) };
  if (us) date = { year: Number(us[3]), month: Number(us[1]), day: Number(us[2]) };
  if (dotted) date = { year: Number(dotted[3]), month: Number(dotted[2]), day: Number(dotted[1]) };

  return date && isRealDate(date) ? date : null;
}

export function parseClockTime(value: string): ClockTime | null {
  const match = value.trim().match(TIME);
  if (!match) return null;

  const [, hourText, minuteText = "0", secondText = "0", period] = match;
  let hour = Number(hourText);
  const minute = Number(minuteText);
  const second = Number(secondText);

  if (period) {
    if (hour < 1 || hour > 12) return null;
    const isPm = period.toLowerCase().startsWith("p");
    hour = (hour % 12) + (isPm ? 12 : 0);
  }

  if (!period && match[2] === undefined) return null;
  if (hour > 23 || minute > 59 || second > 59) return null;

  return { hour, minute, second };
}

function splitDateAndTime(value: string): { date: string; time: string } {
  const text = value.trim();
  const separator = text.search(/[T ]/);
  if (separator === -1) return { date: text, time: "" };
  return { date: text.slice(0, separator), time: text.slice(separator + 1).trim() };
}

interface RowCells {
  summary: string;
  startDate: string;
  startTime: string;
  endDate: string;
  endTime: string;
  allDay: string;
  timeZone: string;
  description: string;
  location: string;
  status: string;
  recurrenceRule: string;
  uid: string;
}

function readCells(row: string[], columns: Partial<Record<CsvField, number>>): RowCells {
  const cell = (field: CsvField) => {
    const index = columns[field];
    return index === undefined ? "" : (row[index] ?? "").trim();
  };

  const start = splitDateAndTime(cell("startDate"));
  const end = splitDateAndTime(cell("endDate"));

  return {
    summary: cell("summary"),
    startDate: start.date,
    startTime: cell("startTime") || start.time,
    endDate: end.date,
    endTime: cell("endTime") || end.time,
    allDay: cell("allDay"),
    timeZone: cell("timeZone"),
    description: cell("description"),
    location: cell("location"),
    status: cell("status").toUpperCase(),
    recurrenceRule: cell("recurrenceRule").replace(RRULE_PREFIX, "").toUpperCase(),
    uid: cell("uid"),
  };
}

function toIsoDate({ year, month, day }: CalendarDate): string {
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

type RowOutcome = { time: IcsEventTime } | { problem: string };

function resolveAllDay(cells: RowCells, start: CalendarDate): RowOutcome {
  const end = cells.endDate ? parseCalendarDate(cells.endDate) : start;
  if (!end) return { problem: `The end date "${cells.endDate}" is not a date this converter can read.` };

  const firstDay = toIsoDate(start);
  const lastDay = toIsoDate(end);
  if (lastDay < firstDay) return { problem: "The end date falls before the start date." };

  return { time: { allDay: true, firstDay, lastDay } };
}

function resolveTimed(cells: RowCells, start: CalendarDate, timeZone: string): RowOutcome {
  const startTime = parseClockTime(cells.startTime);
  if (!startTime) return { problem: `The start time "${cells.startTime}" is not a time this converter can read.` };

  const startInstant = wallClockToUtc({ ...start, ...startTime }, timeZone);

  if (!cells.endTime) {
    return {
      time: { allDay: false, start: startInstant, end: new Date(startInstant.getTime() + HOUR_IN_MILLISECONDS) },
    };
  }

  const endDate = cells.endDate ? parseCalendarDate(cells.endDate) : start;
  if (!endDate) return { problem: `The end date "${cells.endDate}" is not a date this converter can read.` };

  const endTime = parseClockTime(cells.endTime);
  if (!endTime) return { problem: `The end time "${cells.endTime}" is not a time this converter can read.` };

  const endInstant = wallClockToUtc({ ...endDate, ...endTime }, timeZone);
  if (endInstant.getTime() <= startInstant.getTime()) {
    return { problem: "The end comes before, or at the same moment as, the start." };
  }

  return { time: { allDay: false, start: startInstant, end: endInstant } };
}

function findDetailProblem(cells: RowCells): string | null {
  if (cells.status && !EVENT_STATUSES.has(cells.status)) {
    return `The status "${cells.status}" is not one of TENTATIVE, CONFIRMED or CANCELLED.`;
  }

  if (cells.recurrenceRule && !RRULE_FREQUENCY.test(cells.recurrenceRule)) {
    return `The repeat rule "${cells.recurrenceRule}" has no FREQ, such as FREQ=WEEKLY.`;
  }

  return null;
}

function anchorRecurrence(time: IcsEventTime, cells: RowCells, defaultTimeZone: string): IcsEventTime {
  if (time.allDay || !cells.recurrenceRule) return time;

  const timeZone = cells.timeZone || defaultTimeZone;
  return {
    ...time,
    zoned: { timeZone, start: utcToWallClock(time.start, timeZone), end: utcToWallClock(time.end, timeZone) },
  };
}

function resolveTime(cells: RowCells, defaultTimeZone: string): RowOutcome {
  if (!cells.startDate) return { problem: "There is no start date." };

  const start = parseCalendarDate(cells.startDate);
  if (!start) return { problem: `The start date "${cells.startDate}" is not a date this converter can read.` };

  const allDay = TRUE_VALUES.has(cells.allDay.toLowerCase()) || !cells.startTime;
  if (allDay) return resolveAllDay(cells, start);

  if (cells.timeZone && !isKnownTimeZone(cells.timeZone)) {
    return { problem: `"${cells.timeZone}" is not a time zone name such as America/New_York.` };
  }

  return resolveTimed(cells, start, cells.timeZone || defaultTimeZone);
}

export function convertCsvToIcs(text: string, options: CsvToIcsOptions): CsvToIcsResult {
  const [header = [], ...rows] = parseCsv(text);
  const columns = mapColumns(header);
  const missingColumns = [
    ...(columns.summary === undefined ? ["a title column, such as Subject"] : []),
    ...(columns.startDate === undefined ? ["a start date column, such as Start Date"] : []),
  ];

  if (missingColumns.length > 0) {
    return { calendar: null, eventCount: 0, problems: [], missingColumns };
  }

  const events: IcsEventContent[] = [];
  const problems: CsvRowProblem[] = [];

  rows.forEach((row, index) => {
    if (row.every((value) => value.trim() === "")) return;

    const rowNumber = index + HEADER_ROW_NUMBER + 1;
    const cells = readCells(row, columns);

    if (!cells.summary) {
      problems.push({ row: rowNumber, message: "There is no title." });
      return;
    }

    const detailProblem = findDetailProblem(cells);
    if (detailProblem) {
      problems.push({ row: rowNumber, message: detailProblem });
      return;
    }

    const outcome = resolveTime(cells, options.timeZone);
    if ("problem" in outcome) {
      problems.push({ row: rowNumber, message: outcome.problem });
      return;
    }

    events.push({
      uid: cells.uid || options.createUid(),
      summary: cells.summary,
      description: cells.description,
      location: cells.location,
      time: anchorRecurrence(outcome.time, cells, options.timeZone),
      status: cells.status,
      recurrenceRule: cells.recurrenceRule,
    });
  });

  return {
    calendar: events.length > 0 ? serializeIcsCalendar(events, options.stamp) : null,
    eventCount: events.length,
    problems,
    missingColumns: [],
  };
}
