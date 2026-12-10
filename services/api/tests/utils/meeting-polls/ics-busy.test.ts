import { describe, expect, it } from "vitest";
import { readIcsBusyIntervals } from "../../../src/utils/meeting-polls/ics-busy";

const calendar = (...lines: string[]): string => [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "PRODID:-//test//test//EN",
  ...lines,
  "END:VCALENDAR",
].join("\r\n");

const event = (...lines: string[]): string[] => [
  "BEGIN:VEVENT",
  "DTSTAMP:20261201T000000Z",
  ...lines,
  "END:VEVENT",
];

const range = {
  end: new Date("2026-12-10T07:00:00Z"),
  start: new Date("2026-12-07T07:00:00Z"),
};

const toIso = (intervals: { start: Date; end: Date }[]) =>
  intervals.map(({ end, start }) => [start.toISOString(), end.toISOString()]);

describe("readIcsBusyIntervals", () => {
  it("reads busy times and leaves out free ones", () => {
    const ical = calendar(
      ...event("UID:busy", "DTSTART:20261207T170000Z", "DTEND:20261207T180000Z", "SUMMARY:Dentist"),
      ...event("UID:free", "DTSTART:20261207T190000Z", "DTEND:20261207T200000Z", "TRANSP:TRANSPARENT"),
    );

    expect(toIso(readIcsBusyIntervals(ical, range, "America/Toronto"))).toEqual([
      ["2026-12-07T17:00:00.000Z", "2026-12-07T18:00:00.000Z"],
    ]);
  });

  it("expands repeating events inside the poll's dates", () => {
    const ical = calendar(
      ...event(
        "UID:standup",
        "DTSTART;TZID=America/Toronto:20261201T093000",
        "DTEND;TZID=America/Toronto:20261201T100000",
        "RRULE:FREQ=DAILY",
        "EXDATE;TZID=America/Toronto:20261208T093000",
      ),
    );

    expect(toIso(readIcsBusyIntervals(ical, range, "America/Toronto"))).toEqual([
      ["2026-12-07T14:30:00.000Z", "2026-12-07T15:00:00.000Z"],
      ["2026-12-09T14:30:00.000Z", "2026-12-09T15:00:00.000Z"],
    ]);
  });

  it("reads floating times in the poll's zone", () => {
    const ical = calendar(
      ...event("UID:floating", "DTSTART:20261208T140000", "DTEND:20261208T150000"),
    );

    expect(toIso(readIcsBusyIntervals(ical, range, "America/Toronto"))).toEqual([
      ["2026-12-08T19:00:00.000Z", "2026-12-08T20:00:00.000Z"],
    ]);
  });

  it("counts the copies Keeper.sh wrote into the calendar", () => {
    const ical = calendar(
      ...event("UID:copy@keeper.sh", "DTSTART:20261208T170000Z", "DTEND:20261208T180000Z"),
    );

    expect(readIcsBusyIntervals(ical, range, "UTC")).toHaveLength(1);
  });

  it("rejects text that is not a calendar", () => {
    expect(() => readIcsBusyIntervals("<html></html>", range, "UTC")).toThrow();
  });
});
