import { describe, expect, it } from "vitest";
import {
  formatDateSpan,
  formatDuration,
  formatNameList,
  formatSlotTimes,
  formatWallClock,
  groupSlotsByDay,
  slotLengthMinutes,
} from "../../../src/features/meeting-polls/meeting-poll-format";

const slot = (start: string, end: string) => ({ busyParticipantIds: [], end, start });

describe("meeting poll formatting", () => {
  it("writes a poll's dates and hours in plain words", () => {
    expect(formatDateSpan("2026-12-07", "2026-12-11")).toBe("Mon, Dec 7 to Fri, Dec 11");
    expect(formatDateSpan("2026-12-07", "2026-12-07")).toBe("Mon, Dec 7");
    expect(formatWallClock("09:00")).toBe("9:00 AM");
    expect(formatWallClock("17:30")).toBe("5:30 PM");
  });

  it("writes meeting lengths in hours and minutes", () => {
    expect(formatDuration(30)).toBe("30 min");
    expect(formatDuration(60)).toBe("1 h");
    expect(formatDuration(90)).toBe("1 h 30 min");
  });

  it("names everyone who is busy", () => {
    expect(formatNameList(["Ana"])).toBe("Ana");
    expect(formatNameList(["Ana", "Ben"])).toBe("Ana and Ben");
    expect(formatNameList(["Ana", "Ben", "Cy"])).toBe("Ana, Ben and Cy");
  });

  it("shows slot times in the poll's zone and groups them by day", () => {
    const morning = slot("2026-12-07T14:00:00.000Z", "2026-12-07T16:00:00.000Z");
    const nextDay = slot("2026-12-08T15:00:00.000Z", "2026-12-08T15:30:00.000Z");
    const afternoon = slot("2026-12-07T19:00:00.000Z", "2026-12-07T20:00:00.000Z");

    expect(formatSlotTimes(morning, "America/Toronto")).toBe("9:00 AM to 11:00 AM");
    expect(slotLengthMinutes(morning)).toBe(120);
    expect(groupSlotsByDay([nextDay, afternoon, morning], "America/Toronto")).toEqual([
      { day: "Monday, December 7", slots: [morning, afternoon] },
      { day: "Tuesday, December 8", slots: [nextDay] },
    ]);
  });
});
