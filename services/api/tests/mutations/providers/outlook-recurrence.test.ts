import type { OutlookRecurrence } from "@keeper.sh/data-schemas";
import { describe, expect, it } from "vitest";
import { buildRecurrenceRule } from "../../../src/mutations/providers/outlook-recurrence";

const buildRule = (
  pattern: Partial<OutlookRecurrence["pattern"]> & { type: string },
  range: Partial<OutlookRecurrence["range"]> = {},
): string => buildRecurrenceRule({
  pattern: { interval: 1, ...pattern },
  range: { startDate: "2027-02-04", type: "noEnd", ...range },
}, false, "America/Toronto");

describe("reading an Outlook recurrence as an RFC 5545 rule", () => {
  it.each([
    [{ interval: 3, type: "daily" }, "FREQ=DAILY;INTERVAL=3"],
    [
      { daysOfWeek: ["monday", "friday"], firstDayOfWeek: "monday", interval: 2, type: "weekly" },
      "FREQ=WEEKLY;BYDAY=MO,FR;WKST=MO;INTERVAL=2",
    ],
    [{ dayOfMonth: 15, type: "absoluteMonthly" }, "FREQ=MONTHLY;BYMONTHDAY=15;INTERVAL=1"],
    [{ dayOfMonth: 31, type: "absoluteMonthly" }, "FREQ=MONTHLY;BYMONTHDAY=28,29,30,31;BYSETPOS=-1;INTERVAL=1"],
    [{ daysOfWeek: ["thursday"], index: "last", type: "relativeMonthly" }, "FREQ=MONTHLY;BYDAY=-1TH;INTERVAL=1"],
    [
      { daysOfWeek: ["saturday", "sunday"], index: "second", type: "relativeMonthly" },
      "FREQ=MONTHLY;BYDAY=SA,SU;BYSETPOS=2;INTERVAL=1",
    ],
    [
      { dayOfMonth: 15, month: 3, type: "absoluteYearly" },
      "FREQ=YEARLY;BYMONTH=3;BYMONTHDAY=15;INTERVAL=1",
    ],
    [
      { daysOfWeek: ["thursday"], index: "second", month: 11, type: "relativeYearly" },
      "FREQ=YEARLY;BYMONTH=11;BYDAY=2TH;INTERVAL=1",
    ],
  ])("reads %o", (pattern, rule) => {
    expect(buildRule(pattern)).toBe(rule);
  });

  it("ends at the end of the last day in the zone of the series", () => {
    expect(buildRule({ type: "daily" }, { endDate: "2027-03-20", type: "endDate" }))
      .toBe("FREQ=DAILY;INTERVAL=1;UNTIL=20270321T035959Z");
    expect(buildRule({ type: "daily" }, { numberOfOccurrences: 5, type: "numbered" }))
      .toBe("FREQ=DAILY;INTERVAL=1;COUNT=5");
  });
});
