import { describe, expect, it } from "vitest";
import {
  buildCreateEventArguments,
  groupSlotsByDay,
  parseCreatedEvent,
  parseFreeTime,
} from "../views/free-time-picker/free-time";

const CALENDAR_ID = "019c0000-0000-7000-8000-000000000001";

const freeTime = {
  durationMinutes: 30,
  from: "2026-12-07T00:00:00-05:00",
  slots: [
    { durationMinutes: 90, end: "2026-12-07T10:30:00-05:00", start: "2026-12-07T09:00:00-05:00" },
    { durationMinutes: 60, end: "2026-12-07T15:00:00-05:00", start: "2026-12-07T14:00:00-05:00" },
    { durationMinutes: 30, end: "2026-12-08T23:59:00-05:00", start: "2026-12-08T23:29:00-05:00" },
  ],
  timezone: "America/New_York",
  to: "2026-12-09T00:00:00-05:00",
};

describe("free time picker model", () => {
  it("groups slots by local day in the result's timezone", () => {
    const days = groupSlotsByDay(freeTime);

    expect(days.map((day) => day.label)).toEqual(["Mon, Dec 7", "Tue, Dec 8"]);
    expect(days[0]?.choices.map((choice) => [choice.startLabel, choice.freeUntilLabel])).toEqual([
      ["9:00 AM", "10:30 AM"],
      ["2:00 PM", "3:00 PM"],
    ]);
    expect(days[1]?.choices.map((choice) => choice.startLabel)).toEqual(["11:29 PM"]);
  });

  it("books the requested duration from the slot start, in UTC for create_event", () => {
    const [slot] = freeTime.slots;
    if (!slot) {
      throw new Error("fixture has no slots");
    }

    expect(
      buildCreateEventArguments({
        calendarId: CALENDAR_ID,
        durationMinutes: 30,
        slot,
        timezone: "America/New_York",
        title: "  Design review ",
      }),
    ).toEqual({
      calendarId: CALENDAR_ID,
      endTime: "2026-12-07T14:30:00.000Z",
      startTime: "2026-12-07T14:00:00.000Z",
      timezone: "America/New_York",
      title: "Design review",
    });
  });

  it("rejects payloads that are not free time", () => {
    expect(parseFreeTime({ slots: "none" })).toBeNull();
    expect(parseFreeTime(freeTime)).toEqual(freeTime);
  });

  it("reads the calendar name from a created event", () => {
    const event = {
      calendarId: CALENDAR_ID,
      calendarName: "Work",
      id: "evt-1",
      startTime: "2026-12-07T14:00:00.000Z",
      title: "Design review",
    };

    expect(parseCreatedEvent(event)?.calendarName).toBe("Work");
    expect(parseCreatedEvent({ error: "nope" })).toBeNull();
  });
});
