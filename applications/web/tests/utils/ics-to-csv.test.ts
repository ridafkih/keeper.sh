import { describe, expect, it } from "vitest";
import { parseCsv } from "../../src/utils/csv";
import { convertCsvToIcs } from "../../src/utils/csv-to-ics";
import { parseIcsFile } from "../../src/utils/ics";
import { ICS_CSV_COLUMNS, icsEventsToCsv } from "../../src/utils/ics-to-csv";

const ics = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "PRODID:-//Example//EN",
  "BEGIN:VEVENT",
  "UID:utc@example.com",
  "DTSTAMP:20260801T000000Z",
  "DTSTART:20260820T130000Z",
  "DTEND:20260820T143000Z",
  "SUMMARY:Planning\\, Q3",
  "LOCATION:Room 4",
  "DESCRIPTION:Line one\\nLine two",
  "ORGANIZER;CN=Ada:mailto:ada@example.com",
  "RRULE:FREQ=WEEKLY;COUNT=4",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "UID:zoned@example.com",
  "DTSTAMP:20260801T000000Z",
  "DTSTART;TZID=Europe/Berlin:20260821T090000",
  "DTEND;TZID=Europe/Berlin:20260821T100000",
  "SUMMARY:Berlin call",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "UID:allday@example.com",
  "DTSTAMP:20260801T000000Z",
  "DTSTART;VALUE=DATE:20260824",
  "DTEND;VALUE=DATE:20260826",
  "SUMMARY:Offsite",
  "END:VEVENT",
  "END:VCALENDAR",
].join("\r\n");

describe("icsEventsToCsv", () => {
  const rows = parseCsv(icsEventsToCsv(parseIcsFile(ics).events, "America/New_York"));

  it("writes a header and one row per event", () => {
    expect(rows[0]).toEqual([...ICS_CSV_COLUMNS]);
    expect(rows).toHaveLength(4);
  });

  it("shows UTC times in the chosen zone", () => {
    expect(rows[1]).toEqual([
      "Planning, Q3",
      "08/20/2026",
      "9:00 AM",
      "08/20/2026",
      "10:30 AM",
      "False",
      "America/New_York",
      "Room 4",
      "Line one\nLine two",
      "Ada",
      "",
      "FREQ=WEEKLY;COUNT=4",
      "utc@example.com",
    ]);
  });

  it("keeps zoned times as written and names their zone", () => {
    expect(rows[2].slice(0, 7)).toEqual([
      "Berlin call", "08/21/2026", "9:00 AM", "08/21/2026", "10:00 AM", "False", "Europe/Berlin",
    ]);
  });

  it("writes all-day events with the last day they cover", () => {
    expect(rows[3].slice(0, 7)).toEqual(["Offsite", "08/24/2026", "", "08/25/2026", "", "True", ""]);
  });

  it("reads back into the same events through the CSV to ICS converter", () => {
    const csv = icsEventsToCsv(parseIcsFile(ics).events, "America/New_York");
    let counter = 0;
    const result = convertCsvToIcs(csv, {
      timeZone: "UTC",
      stamp: new Date("2026-08-14T12:00:00Z"),
      createUid: () => `round-${(counter += 1)}`,
    });
    const events = parseIcsFile(result.calendar ?? "").events;

    expect(result.problems).toEqual([]);
    expect(events.map((event) => [event.summary, event.start?.raw, event.end?.raw])).toEqual([
      ["Planning, Q3", "20260820T130000Z", "20260820T143000Z"],
      ["Berlin call", "20260821T070000Z", "20260821T080000Z"],
      ["Offsite", "20260824", "20260826"],
    ]);
  });
});

describe("icsEventsToCsv encoding", () => {
  it("starts with a UTF-8 byte order mark so Excel reads accented text", () => {
    expect(icsEventsToCsv([], "UTC").startsWith("﻿Subject,")).toBe(true);
  });
});
