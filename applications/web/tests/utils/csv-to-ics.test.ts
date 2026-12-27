import { describe, expect, it } from "vitest";
import { convertCsvToIcs, parseCalendarDate, parseClockTime } from "../../src/utils/csv-to-ics";
import { parseIcsFile } from "../../src/utils/ics";
import { validateIcs } from "../../src/utils/ics-validator";

const makeOptions = () => {
  let counter = 0;
  return {
    timeZone: "America/New_York",
    stamp: new Date("2026-08-14T12:00:00Z"),
    createUid: () => {
      counter += 1;
      return `row-${counter}@keeper.sh`;
    },
  };
};

const lines = (ics: string | null) => (ics ?? "").split("\r\n").filter(Boolean);

describe("parseCalendarDate", () => {
  it("reads ISO, US and day-first dotted dates", () => {
    expect(parseCalendarDate("2026-08-20")).toEqual({ year: 2026, month: 8, day: 20 });
    expect(parseCalendarDate("8/20/2026")).toEqual({ year: 2026, month: 8, day: 20 });
    expect(parseCalendarDate("20.08.2026")).toEqual({ year: 2026, month: 8, day: 20 });
  });

  it("rejects dates that do not exist", () => {
    expect(parseCalendarDate("02/30/2026")).toBeNull();
    expect(parseCalendarDate("next tuesday")).toBeNull();
  });
});

describe("parseClockTime", () => {
  it("reads 24-hour and 12-hour times", () => {
    expect(parseClockTime("09:30")).toEqual({ hour: 9, minute: 30, second: 0 });
    expect(parseClockTime("9:30 PM")).toEqual({ hour: 21, minute: 30, second: 0 });
    expect(parseClockTime("12:00 AM")).toEqual({ hour: 0, minute: 0, second: 0 });
    expect(parseClockTime("3pm")).toEqual({ hour: 15, minute: 0, second: 0 });
  });

  it("rejects a bare number and impossible times", () => {
    expect(parseClockTime("9")).toBeNull();
    expect(parseClockTime("25:00")).toBeNull();
    expect(parseClockTime("13:00 PM")).toBeNull();
  });
});

describe("convertCsvToIcs", () => {
  it("turns a Google Calendar style CSV into one event per row", () => {
    const csv = [
      "Subject,Start Date,Start Time,End Date,End Time,All Day Event,Description,Location",
      "Planning,08/20/2026,9:00 AM,08/20/2026,10:30 AM,False,Bring the roadmap,Room 4",
      "Offsite,08/24/2026,,08/25/2026,,True,,",
    ].join("\n");

    const result = convertCsvToIcs(csv, makeOptions());

    expect(result.problems).toEqual([]);
    expect(result.eventCount).toBe(2);
    expect(lines(result.calendar)).toEqual([
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//Keeper.sh//Keeper.sh ICS Generator//EN",
      "CALSCALE:GREGORIAN",
      "BEGIN:VEVENT",
      "UID:row-1@keeper.sh",
      "DTSTAMP:20260814T120000Z",
      "DTSTART:20260820T130000Z",
      "DTEND:20260820T143000Z",
      "SUMMARY:Planning",
      "DESCRIPTION:Bring the roadmap",
      "LOCATION:Room 4",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:row-2@keeper.sh",
      "DTSTAMP:20260814T120000Z",
      "DTSTART;VALUE=DATE:20260824",
      "DTEND;VALUE=DATE:20260826",
      "SUMMARY:Offsite",
      "END:VEVENT",
      "END:VCALENDAR",
    ]);
    expect(validateIcs(result.calendar ?? "").errorCount).toBe(0);
  });

  it("reads combined date-time columns and a per-row time zone", () => {
    const csv = "Title;Start;End;Time Zone\nCall;2026-08-20 09:00;2026-08-20 09:45;Europe/Berlin\n";
    const result = convertCsvToIcs(csv, makeOptions());

    expect(result.problems).toEqual([]);
    expect(lines(result.calendar)).toContain("DTSTART:20260820T070000Z");
    expect(lines(result.calendar)).toContain("DTEND:20260820T074500Z");
  });

  it("gives a timed event without an end one hour", () => {
    const result = convertCsvToIcs("Subject,Start Date,Start Time\nStandup,2026-01-12,09:00\n", makeOptions());
    expect(lines(result.calendar)).toContain("DTSTART:20260112T140000Z");
    expect(lines(result.calendar)).toContain("DTEND:20260112T150000Z");
  });

  it("reports each row it skips by its spreadsheet row number", () => {
    const csv = [
      "Subject,Start Date,Start Time,End Date,End Time,Time Zone",
      ",2026-08-20,09:00,,,",
      "",
      "Backwards,2026-08-20,10:00,2026-08-20,09:00,",
      "Bad date,someday,,,,",
      "Bad zone,2026-08-20,09:00,,,Mars/Olympus",
      "Fine,2026-08-20,09:00,,,",
    ].join("\n");

    const result = convertCsvToIcs(csv, makeOptions());

    expect(result.eventCount).toBe(1);
    expect(result.problems).toEqual([
      { row: 2, message: "There is no title." },
      { row: 4, message: "The end comes before, or at the same moment as, the start." },
      { row: 5, message: 'The start date "someday" is not a date this converter can read.' },
      { row: 6, message: '"Mars/Olympus" is not a time zone name such as America/New_York.' },
    ]);
  });

  it("rejects a status or repeat rule it cannot write", () => {
    const result = convertCsvToIcs(
      "Subject,Start Date,Status,Repeats\nOne,2026-08-20,Maybe,\nTwo,2026-08-21,,COUNT=3\n",
      makeOptions(),
    );
    expect(result.problems).toEqual([
      { row: 2, message: 'The status "MAYBE" is not one of TENTATIVE, CONFIRMED or CANCELLED.' },
      { row: 3, message: 'The repeat rule "COUNT=3" has no FREQ, such as FREQ=WEEKLY.' },
    ]);
  });

  it("names the columns it needs when the header has neither", () => {
    const result = convertCsvToIcs("Foo,Bar\n1,2\n", makeOptions());
    expect(result.calendar).toBeNull();
    expect(result.missingColumns).toEqual([
      "a title column, such as Subject",
      "a start date column, such as Start Date",
    ]);
  });

  it("keeps commas, semicolons and line breaks in the text it writes", () => {
    const csv = 'Subject,Start Date,Description\n"Dinner, then drinks",2026-08-20,"Bring cash; card\nmaybe"\n';
    const calendar = convertCsvToIcs(csv, makeOptions()).calendar ?? "";
    const [event] = parseIcsFile(calendar).events;
    expect(event.summary).toBe("Dinner, then drinks");
    expect(event.description).toBe("Bring cash; card\nmaybe");
  });
});
