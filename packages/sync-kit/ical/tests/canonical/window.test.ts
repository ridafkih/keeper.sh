import type { EventTime } from "@keeper.sh/sync-protocol";
import { describe, expect, test } from "vitest";
import { withinTimeWindow } from "../../src/index";
import { instant, testWindow } from "../support/feed";

const timed = (start: string, end: string): EventTime => ({
  kind: "timed",
  start: instant(start),
  end: instant(end),
  zone: null,
});

describe("the one window predicate this package owns", () => {
  test("ICAL-I25: a degenerate zero-length event inside the window is a member", () => {
    expect(withinTimeWindow(testWindow, timed("2026-06-01T09:00:00.000Z", "2026-06-01T09:00:00.000Z"))).toBe(
      true,
    );
  });

  test("ICAL-I25: an event straddling the window start is a member", () => {
    expect(withinTimeWindow(testWindow, timed("2025-12-31T23:00:00.000Z", "2026-01-01T01:00:00.000Z"))).toBe(
      true,
    );
  });

  test("ICAL-I25: an event entirely before the window is not a member", () => {
    expect(withinTimeWindow(testWindow, timed("1998-07-04T09:00:00.000Z", "1998-07-04T10:00:00.000Z"))).toBe(
      false,
    );
  });

  test("ICAL-I25: an all-day event is judged on its exclusive end date", () => {
    const allDay: EventTime = {
      kind: "allDay",
      startDate: { kind: "calendarDate", value: "2026-06-01" },
      endDateExclusive: { kind: "calendarDate", value: "2026-06-02" },
    };

    expect(withinTimeWindow(testWindow, allDay)).toBe(true);
  });

  test("ICAL-I25: an event touching only the exclusive window end is not a member", () => {
    expect(withinTimeWindow(testWindow, timed("2027-01-01T00:00:00.000Z", "2027-01-01T01:00:00.000Z"))).toBe(
      false,
    );
  });

  test.each([
    { name: "ending exactly at the window start", start: "2025-12-31T23:00:00.000Z", end: "2026-01-01T00:00:00.000Z", member: false },
    { name: "ending one millisecond after the window start", start: "2025-12-31T23:00:00.000Z", end: "2026-01-01T00:00:00.001Z", member: true },
    { name: "covering the whole window", start: "2025-12-31T23:00:00.000Z", end: "2027-01-01T01:00:00.000Z", member: true },
    { name: "starting one millisecond before the window end", start: "2026-12-31T23:59:59.999Z", end: "2027-01-01T01:00:00.000Z", member: true },
    { name: "zero-length at the window start", start: "2026-01-01T00:00:00.000Z", end: "2026-01-01T00:00:00.000Z", member: true },
    { name: "zero-length just before the window start", start: "2025-12-31T23:59:59.999Z", end: "2025-12-31T23:59:59.999Z", member: false },
    { name: "zero-length at the window end", start: "2027-01-01T00:00:00.000Z", end: "2027-01-01T00:00:00.000Z", member: false },
    { name: "inverted across the window start", start: "2026-01-01T00:30:00.000Z", end: "2025-12-31T23:30:00.000Z", member: true },
    { name: "inverted across the window end", start: "2027-01-01T00:30:00.000Z", end: "2026-12-31T23:30:00.000Z", member: false },
  ])("ICAL-I25: a timed event $name has membership $member", ({ start, end, member }) => {
    expect(withinTimeWindow(testWindow, timed(start, end))).toBe(member);
  });

  test.each([
    { name: "the day before the window", startDate: "2025-12-31", endDate: "2026-01-01", member: false },
    { name: "the first day of the window", startDate: "2026-01-01", endDate: "2026-01-02", member: true },
    { name: "the last day of the window", startDate: "2026-12-31", endDate: "2027-01-01", member: true },
    { name: "the day after the window", startDate: "2027-01-01", endDate: "2027-01-02", member: false },
  ])("ICAL-I25: an all-day event on $name has membership $member", ({ startDate, endDate, member }) => {
    const allDay: EventTime = {
      kind: "allDay",
      startDate: { kind: "calendarDate", value: startDate },
      endDateExclusive: { kind: "calendarDate", value: endDate },
    };

    expect(withinTimeWindow(testWindow, allDay)).toBe(member);
  });
});
