import { describe, expect, it } from "vitest";
import { buildIcsCalendar } from "../../src/utils/ics";
import { validateIcs } from "../../src/utils/ics-validator";

const calendar = (...eventLines: string[]) => [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "PRODID:-//Example//EN",
  ...eventLines,
  "END:VCALENDAR",
].join("\r\n");

const event = (...properties: string[]) => [
  "BEGIN:VEVENT",
  ...properties,
  "END:VEVENT",
];

const validEvent = (uid = "one@example.com") => event(
  `UID:${uid}`,
  "DTSTAMP:20260801T000000Z",
  "DTSTART:20260820T130000Z",
  "DTEND:20260820T140000Z",
  "SUMMARY:Planning",
);

const messages = (text: string) => validateIcs(text).findings.map((finding) => [finding.severity, finding.line, finding.message]);

describe("validateIcs", () => {
  it("passes a file the ICS generator writes", () => {
    const text = buildIcsCalendar(
      { summary: "Planning", description: "", location: "", allDay: false, start: "2026-08-20T09:00", end: "2026-08-20T10:00" },
      { uid: "gen@keeper.sh", stamp: new Date("2026-08-14T12:00:00Z") },
    );
    expect(validateIcs(text)).toEqual({ findings: [], eventCount: 1, errorCount: 0, warningCount: 0 });
  });

  it("flags a file that is not wrapped in VCALENDAR", () => {
    const report = validateIcs("hello world");
    expect(report.errorCount).toBeGreaterThan(0);
    expect(report.findings.map((finding) => finding.message)).toContain("The file has to start with BEGIN:VCALENDAR.");
  });

  it("names the missing calendar and event properties", () => {
    const text = ["BEGIN:VCALENDAR", ...event("SUMMARY:Bare"), "END:VCALENDAR"].join("\r\n");
    expect(messages(text)).toEqual([
      ["error", 1, "The calendar has no VERSION line. Add VERSION:2.0."],
      ["error", 1, "The calendar has no PRODID line naming the program that wrote it."],
      ["error", 2, "This event has no UID. Calendar apps use it to tell events apart and to apply updates."],
      ["error", 2, "This event has no DTSTAMP, which the format requires."],
      ["error", 2, "This event has no DTSTART, so it has no time to show up at."],
    ]);
  });

  it("catches an end before the start, mixed value types and DTEND with DURATION", () => {
    const backwards = calendar(...event(
      "UID:a", "DTSTAMP:20260801T000000Z", "DTSTART:20260820T140000Z", "DTEND:20260820T130000Z",
    ));
    expect(messages(backwards)).toEqual([
      ["error", 8, "DTEND 20260820T130000Z does not come after DTSTART 20260820T140000Z."],
    ]);

    const mixed = calendar(...event(
      "UID:a", "DTSTAMP:20260801T000000Z", "DTSTART;VALUE=DATE:20260820", "DTEND:20260821T000000Z", "DURATION:PT1H",
    ));
    expect(messages(mixed).map(([, , message]) => message)).toEqual([
      "DTSTART and DTEND have to be the same kind of value: both dates, or both date-times.",
      "This event has both DTEND and DURATION. Only one of them is allowed.",
    ]);
  });

  it("checks date formats and the UTC-only DTSTAMP", () => {
    const text = calendar(...event(
      "UID:a", "DTSTAMP:20260801T000000", "DTSTART:2026-08-20", "DTEND;VALUE=DATE:20260821T000000",
    ));
    expect(messages(text).map(([, , message]) => message)).toEqual([
      "DTSTAMP has to be a UTC date-time ending in Z.",
      'DTSTART "2026-08-20" is not a date (YYYYMMDD) or a date-time (YYYYMMDDTHHMMSS).',
      'DTEND says VALUE=DATE, so it has to be written as YYYYMMDD, not "20260821T000000".',
    ]);
  });

  it("checks repeat rules and alarms", () => {
    const text = calendar(...event(
      "UID:a", "DTSTAMP:20260801T000000Z", "DTSTART:20260820T130000Z",
      "RRULE:COUNT=3;UNTIL=20261231T000000Z",
      "BEGIN:VALARM", "TRIGGER:-PT15M", "END:VALARM",
    ));
    expect(messages(text).map(([, , message]) => message)).toEqual([
      "RRULE has no FREQ, so there is nothing to repeat by.",
      "RRULE has both UNTIL and COUNT. Only one of them is allowed.",
      "This alarm has no ACTION.",
    ]);
  });

  it("separates a known zone without VTIMEZONE from an unknown one", () => {
    const text = calendar(
      ...event("UID:a", "DTSTAMP:20260801T000000Z", "DTSTART;TZID=Europe/Berlin:20260820T090000", "DTEND;TZID=Europe/Berlin:20260820T100000"),
      ...event("UID:b", "DTSTAMP:20260801T000000Z", "DTSTART;TZID=Office Time:20260820T090000"),
    );
    const report = validateIcs(text);
    expect(report.warningCount).toBe(1);
    expect(report.errorCount).toBe(1);
    expect(report.findings.map((finding) => finding.message)).toEqual([
      "TZID=Europe/Berlin has no VTIMEZONE block. Google, Outlook and Apple Calendar know this zone name, but the format asks for the block.",
      "TZID=Office Time has no VTIMEZONE block and is not a standard zone name, so calendar apps have to guess the time.",
    ]);
  });

  it("accepts a zone the file defines itself", () => {
    const text = calendar(
      "BEGIN:VTIMEZONE", "TZID:Office Time", "BEGIN:STANDARD", "DTSTART:19700101T000000", "TZOFFSETFROM:+0100", "TZOFFSETTO:+0100", "END:STANDARD", "END:VTIMEZONE",
      ...event("UID:b", "DTSTAMP:20260801T000000Z", "DTSTART;TZID=Office Time:20260820T090000"),
    );
    expect(validateIcs(text).findings).toEqual([]);
  });

  it("warns about duplicate UIDs, long lines and bare line feeds", () => {
    const text = calendar(
      ...validEvent("same@example.com"),
      ...validEvent("same@example.com"),
      ...event("UID:long", "DTSTAMP:20260801T000000Z", "DTSTART:20260820T130000Z", `SUMMARY:${"x".repeat(90)}`),
    ).replace(/\r\n/g, "\n");
    const report = validateIcs(text);
    expect(report.errorCount).toBe(0);
    expect(report.findings.map((finding) => finding.message)).toEqual([
      "Lines end with a bare line feed instead of CRLF. Most apps accept this, but the format asks for CRLF.",
      "UID same@example.com is also used by the event on line 5. Most calendar apps keep only one of them.",
      "1 line is longer than 75 bytes. The format asks for long lines to be folded onto continuation lines that start with a space.",
    ]);
  });

  it("skips the line ending check for pasted text, where the browser turns CRLF into LF", () => {
    const pasted = calendar(...validEvent()).replace(/\r\n/g, "\n");
    expect(validateIcs(pasted, { checkLineEndings: false }).findings).toEqual([]);
  });

  it("reports blocks that are left open or closed out of order", () => {
    const text = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:x", "BEGIN:VEVENT", "UID:a", "DTSTAMP:20260801T000000Z", "DTSTART:20260820T130000Z", "END:VCALENDAR"].join("\r\n");
    expect(messages(text).map(([, , message]) => message)).toContain("END:VCALENDAR closes BEGIN:VEVENT from line 4.");
    expect(messages(text).map(([, , message]) => message)).toContain("BEGIN:VCALENDAR is never closed with END:VCALENDAR.");
  });

  it("joins folded lines before reading them", () => {
    const text = calendar(...event(
      "UID:folded@example.com", "DTSTAMP:20260801T000000Z", "DTSTART:2026082", " 0T130000Z", "SUMMARY:Planning",
    ));
    expect(validateIcs(text).findings).toEqual([]);
  });
});
