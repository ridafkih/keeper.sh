import { convertIcsCalendar } from "ts-ics";
import type { Line, ParseNonStandardValues } from "ts-ics";
import { stripIcsByteOrderMark } from "./apply-patches";
import { CONFERENCE_STAND_IN, exposeWebConferences } from "./conference-property";
import { extractVtimezones } from "./extract-vtimezones";
import { resolveCalendarZonedInstants } from "./resolve-zoned-instants";

interface CalendarNonStandardValues {
  busyStatus?: string;
  conference?: string;
  googleConference?: string;
  onlineMeetingExternalLink?: string;
  teamsMeetingUrl?: string;
  wrTimezone?: string;
}

interface ParseIcsCalendarOptions {
  icsString: string;
}

const parseTextLine = (line: Line): string => line.value;

const CALENDAR_NON_STANDARD_VALUES: ParseNonStandardValues<CalendarNonStandardValues> = {
  busyStatus: {
    name: "X-MICROSOFT-CDO-BUSYSTATUS",
    convert: parseTextLine,
  },
  conference: {
    name: CONFERENCE_STAND_IN,
    convert: parseTextLine,
  },
  googleConference: {
    name: "X-GOOGLE-CONFERENCE",
    convert: parseTextLine,
  },
  onlineMeetingExternalLink: {
    name: "X-MICROSOFT-ONLINEMEETINGEXTERNALLINK",
    convert: parseTextLine,
  },
  teamsMeetingUrl: {
    name: "X-MICROSOFT-SKYPETEAMSMEETINGURL",
    convert: parseTextLine,
  },
  wrTimezone: {
    name: "X-WR-TIMEZONE",
    convert: parseTextLine,
  },
};

const CALENDAR_BEGIN_PATTERN = /(?:^|[\r\n])BEGIN:VCALENDAR[ \t]*(?:[\r\n]|$)/i;

/*
 * A body that never opened a VCALENDAR is unreadable, not empty; parsing it
 * into zero events would read downstream as "delete everything".
 */
const parseIcsCalendar = (options: ParseIcsCalendarOptions) => {
  const icsString = stripIcsByteOrderMark(options.icsString);
  if (!CALENDAR_BEGIN_PATTERN.test(icsString)) {
    throw new Error("Not an iCalendar document: no BEGIN:VCALENDAR line");
  }
  const extracted = extractVtimezones(exposeWebConferences(icsString));
  const calendar = convertIcsCalendar<CalendarNonStandardValues>(
    globalThis.undefined,
    extracted.icsString,
    { nonStandard: CALENDAR_NON_STANDARD_VALUES },
  );
  return resolveCalendarZonedInstants(calendar, extracted.blocksByTimeZoneId);
};

export { parseIcsCalendar };
export type { CalendarNonStandardValues };
