import { describe, expect, it } from "vitest";
import { isKnownTimeZone, utcToWallClock, wallClockToUtc } from "../../src/utils/zoned-time";

const clock = (year: number, month: number, day: number, hour: number, minute = 0) => ({
  year, month, day, hour, minute, second: 0,
});

describe("wallClockToUtc", () => {
  it("applies standard and daylight offsets for the same zone", () => {
    expect(wallClockToUtc(clock(2026, 1, 15, 9), "America/New_York").toISOString()).toBe("2026-01-15T14:00:00.000Z");
    expect(wallClockToUtc(clock(2026, 7, 15, 9), "America/New_York").toISOString()).toBe("2026-07-15T13:00:00.000Z");
  });

  it("handles zones east of UTC and with half-hour offsets", () => {
    expect(wallClockToUtc(clock(2026, 7, 15, 9), "Europe/Berlin").toISOString()).toBe("2026-07-15T07:00:00.000Z");
    expect(wallClockToUtc(clock(2026, 7, 15, 9, 30), "Asia/Kolkata").toISOString()).toBe("2026-07-15T04:00:00.000Z");
  });

  it("picks the first of the two times a clock shows when it falls back", () => {
    expect(wallClockToUtc(clock(2026, 11, 1, 1, 30), "America/New_York").toISOString()).toBe("2026-11-01T05:30:00.000Z");
  });
});

describe("utcToWallClock", () => {
  it("reads an instant in the zone it is asked for", () => {
    expect(utcToWallClock(new Date("2026-07-15T13:00:00Z"), "America/New_York")).toEqual(clock(2026, 7, 15, 9));
    expect(utcToWallClock(new Date("2026-12-31T23:30:00Z"), "Asia/Tokyo")).toEqual(clock(2027, 1, 1, 8, 30));
  });
});

describe("isKnownTimeZone", () => {
  it("accepts zone names and rejects anything else", () => {
    expect(isKnownTimeZone("Europe/London")).toBe(true);
    expect(isKnownTimeZone("Not/AZone")).toBe(false);
    expect(isKnownTimeZone("")).toBe(false);
  });
});
