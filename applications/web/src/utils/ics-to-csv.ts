import { serializeCsv } from "@/utils/csv";
import type { IcsDateValue, ParsedIcsEvent } from "@/utils/ics";
import { utcToWallClock, type WallClock } from "@/utils/zoned-time";

export const ICS_CSV_COLUMNS = [
  "Subject",
  "Start Date",
  "Start Time",
  "End Date",
  "End Time",
  "All Day Event",
  "Time Zone",
  "Location",
  "Description",
  "Organizer",
  "Status",
  "Repeats",
  "UID",
] as const;

const DAY_IN_MILLISECONDS = 86_400_000;
const EXCEL_UTF8_MARK = "\uFEFF";

interface CsvMoment {
  date: string;
  time: string;
  timeZone: string;
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function formatUsDate(year: number, month: number, day: number): string {
  return `${pad(month)}/${pad(day)}/${year}`;
}

function formatTwelveHourTime(hour: number, minute: number): string {
  const period = hour < 12 ? "AM" : "PM";
  const twelveHour = hour % 12 === 0 ? 12 : hour % 12;
  return `${twelveHour}:${pad(minute)} ${period}`;
}

function previousDay(value: IcsDateValue): { year: number; month: number; day: number } {
  const shifted = new Date(Date.UTC(value.year, value.month - 1, value.day) - DAY_IN_MILLISECONDS);
  return { year: shifted.getUTCFullYear(), month: shifted.getUTCMonth() + 1, day: shifted.getUTCDate() };
}

function wallClockOf(value: IcsDateValue, timeZone: string): { clock: WallClock; zone: string } {
  if (!value.isUtc) {
    return { clock: value, zone: value.timeZoneId ?? "" };
  }

  const instant = new Date(Date.UTC(
    value.year,
    value.month - 1,
    value.day,
    value.hour,
    value.minute,
    value.second,
  ));
  return { clock: utcToWallClock(instant, timeZone), zone: timeZone };
}

function toMoment(value: IcsDateValue, timeZone: string, exclusiveEnd: boolean): CsvMoment {
  if (value.isDateOnly) {
    const day = exclusiveEnd ? previousDay(value) : value;
    return { date: formatUsDate(day.year, day.month, day.day), time: "", timeZone: "" };
  }

  const { clock, zone } = wallClockOf(value, timeZone);
  return {
    date: formatUsDate(clock.year, clock.month, clock.day),
    time: formatTwelveHourTime(clock.hour, clock.minute),
    timeZone: zone,
  };
}

function eventRow(event: ParsedIcsEvent, timeZone: string): string[] {
  const start = event.start ? toMoment(event.start, timeZone, false) : null;
  const end = event.end ? toMoment(event.end, timeZone, true) : null;
  const allDay = event.start?.isDateOnly ?? false;

  return [
    event.summary ?? "",
    start?.date ?? "",
    start?.time ?? "",
    end?.date ?? "",
    end?.time ?? "",
    allDay ? "True" : "False",
    start?.timeZone || end?.timeZone || "",
    event.location ?? "",
    event.description ?? "",
    event.organizer ?? "",
    event.status ?? "",
    event.recurrenceRule ?? "",
    event.uid ?? "",
  ];
}

export function icsEventsToCsvRows(events: ParsedIcsEvent[], timeZone: string): string[][] {
  return [[...ICS_CSV_COLUMNS], ...events.map((event) => eventRow(event, timeZone))];
}

export function icsEventsToCsv(events: ParsedIcsEvent[], timeZone: string): string {
  return `${EXCEL_UTF8_MARK}${serializeCsv(icsEventsToCsvRows(events, timeZone))}`;
}
