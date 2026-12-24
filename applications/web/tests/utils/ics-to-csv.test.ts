import { describe, expect, it } from "vitest";
import { parseCsv } from "../../src/utils/csv";
import { convertCsvToIcs } from "../../src/utils/csv-to-ics";
import { parseIcsFile } from "../../src/utils/ics";
import { ICS_CSV_COLUMNS, icsEventsToCsv } from "../../src/utils/ics-to-csv";
import { validateIcs } from "../../src/utils/ics-validator";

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
      ["Planning, Q3", "20260820T090000", "20260820T103000"],
      ["Berlin call", "20260821T070000Z", "20260821T080000Z"],
      ["Offsite", "20260824", "20260826"],
    ]);
  });
});

describe("ICS to CSV to ICS", () => {
  const source = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Example//EN",
    "BEGIN:VEVENT",
    "UID:standup@example.com",
    "DTSTAMP:20261205T180000Z",
    "DTSTART;TZID=America/Chicago:20261208T183000",
    "DTEND;TZID=America/Chicago:20261208T190000",
    "RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=6",
    "STATUS:CONFIRMED",
    "SUMMARY:Weekly standup",
    "END:VEVENT",
    "BEGIN:VEVENT",
    "UID:maybe@example.com",
    "DTSTAMP:20261205T180000Z",
    "DTSTART;VALUE=DATE:20261224",
    "DTEND;VALUE=DATE:20261227",
    "RRULE:FREQ=YEARLY",
    "STATUS:TENTATIVE",
    "SUMMARY:Office closed",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");

  const csv = icsEventsToCsv(parseIcsFile(source).events, "America/New_York");
  const result = convertCsvToIcs(csv, {
    timeZone: "America/New_York",
    stamp: new Date("2026-12-05T18:00:00Z"),
    createUid: () => "generated@keeper.sh",
  });
  const events = parseIcsFile(result.calendar ?? "").events;

  it("keeps the repeat rule, UID and status of every event", () => {
    expect(result.problems).toEqual([]);
    expect(events.map((event) => [event.uid, event.recurrenceRule, event.status])).toEqual([
      ["standup@example.com", "FREQ=WEEKLY;BYDAY=TU;COUNT=6", "CONFIRMED"],
      ["maybe@example.com", "FREQ=YEARLY", "TENTATIVE"],
    ]);
  });

  it("anchors a repeating timed event in its own zone so the weekday holds", () => {
    expect([events[0].start?.raw, events[0].start?.timeZoneId, events[0].end?.raw]).toEqual([
      "20261208T183000",
      "America/Chicago",
      "20261208T190000",
    ]);
    expect([events[1].start?.raw, events[1].end?.raw]).toEqual(["20261224", "20261227"]);
  });

  it("writes a file the validator accepts", () => {
    expect(validateIcs(result.calendar ?? "").errorCount).toBe(0);
  });
});

describe("icsEventsToCsv encoding", () => {
  it("starts with a UTF-8 byte order mark so Excel reads accented text", () => {
    expect(icsEventsToCsv([], "UTC").startsWith("﻿Subject,")).toBe(true);
  });
});
