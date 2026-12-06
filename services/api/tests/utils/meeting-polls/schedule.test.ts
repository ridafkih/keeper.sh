import { describe, expect, it } from "vitest";
import {
  parseMeetingPollSchedule,
  resolveMeetingPollExpiry,
  resolveMeetingPollRange,
  resolveMeetingPollWindows,
} from "../../../src/utils/meeting-polls/schedule";
import { FreeTimeValidationError } from "../../../src/utils/free-time";

const NOW = new Date("2026-12-05T18:00:00Z");

const input = (overrides: Record<string, unknown> = {}) => ({
  dayEnd: "17:00",
  dayStart: "09:00",
  durationMinutes: 60,
  firstDate: "2026-12-07",
  lastDate: "2026-12-09",
  timeZone: "America/Toronto",
  title: "Planning",
  ...overrides,
});

describe("parseMeetingPollSchedule", () => {
  it("reads the dates, hours and zone of a poll", () => {
    expect(parseMeetingPollSchedule(input(), NOW)).toEqual({
      dayEndMinute: 17 * 60,
      dayStartMinute: 9 * 60,
      durationMinutes: 60,
      firstDate: "2026-12-07",
      lastDate: "2026-12-09",
      timeZone: "America/Toronto",
    });
  });

  it.each([
    ["a last day before the first", { firstDate: "2026-12-09", lastDate: "2026-12-07" }],
    ["a first day that has passed", { firstDate: "2026-12-04" }],
    ["a last day past the poll's deletion", { lastDate: "2027-01-10" }],
    ["a date that does not exist", { lastDate: "2026-02-30" }],
    ["hours that end before they start", { dayEnd: "08:00" }],
    ["a meeting longer than the day", { dayEnd: "09:30" }],
    ["an unknown time zone", { timeZone: "Mars/Olympus" }],
  ])("rejects %s", (_description, overrides) => {
    expect(() => parseMeetingPollSchedule(input(overrides), NOW)).toThrow(FreeTimeValidationError);
  });

  it("accepts today in the poll's zone even when UTC is already tomorrow", () => {
    const lateEvening = new Date("2026-12-06T03:00:00Z");
    expect(parseMeetingPollSchedule(input({ firstDate: "2026-12-05" }), lateEvening).firstDate)
      .toBe("2026-12-05");
  });
});

describe("resolveMeetingPollExpiry", () => {
  it("deletes a poll 30 days after it is made", () => {
    expect(resolveMeetingPollExpiry(NOW).toISOString()).toBe("2027-01-04T18:00:00.000Z");
  });
});

describe("resolveMeetingPollWindows", () => {
  it("covers each day's hours in the poll's zone", () => {
    const schedule = parseMeetingPollSchedule(input(), NOW);

    expect(resolveMeetingPollRange(schedule)).toEqual({
      end: new Date("2026-12-10T05:00:00Z"),
      start: new Date("2026-12-07T05:00:00Z"),
    });
    expect(resolveMeetingPollWindows(schedule).map(({ end, start }) => [
      new Date(start).toISOString(),
      new Date(end).toISOString(),
    ])).toEqual([
      ["2026-12-07T14:00:00.000Z", "2026-12-07T22:00:00.000Z"],
      ["2026-12-08T14:00:00.000Z", "2026-12-08T22:00:00.000Z"],
      ["2026-12-09T14:00:00.000Z", "2026-12-09T22:00:00.000Z"],
    ]);
  });
});
