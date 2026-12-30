import { describe, expect, it } from "vitest";
import { getEventsForCalendarsWithDiagnostics } from "../../../src/core/events/events";

const WINDOW = {
  timeMax: new Date("2026-02-01T00:00:00.000Z"),
  timeMin: new Date("2026-01-01T00:00:00.000Z"),
};

const storedEvent = (id: string, changes: Record<string, unknown> = {}) => ({
  availability: "busy",
  calendarId: "source-1",
  calendarName: "Work",
  calendarUrl: null,
  conference: null,
  customEventName: "",
  description: null,
  disableEventReminders: false,
  endTime: new Date("2026-01-05T10:00:00.000Z"),
  exceptionDates: null,
  excludeAllDayEvents: false,
  excludeAvailabilities: [],
  excludeEventDescription: false,
  excludeEventLocation: false,
  excludeEventMeetingLink: false,
  excludeEventName: false,
  excludeFocusTime: true,
  excludeOutOfOffice: false,
  excludeTitleKeywords: [],
  id,
  isAllDay: false,
  location: null,
  markEventsAsPrivate: false,
  meetingLink: null,
  recurrenceId: null,
  recurrenceRule: null,
  sourceEventType: "default",
  sourceEventUid: `${id}@source.example`,
  startTime: new Date("2026-01-05T09:00:00.000Z"),
  startTimeZone: null,
  title: "Review",
  ...changes,
});

const databaseHolding = (rows: readonly unknown[]) => {
  const chain = {
    from: () => chain,
    innerJoin: () => chain,
    limit: () => Promise.resolve(rows),
    orderBy: () => chain,
    where: () => chain,
  };
  return { select: () => chain } as never;
};

describe("the event states a destination read leaves out", () => {
  it("names the slot of each excluded override by the series it belongs to", async () => {
    const slot = new Date("2026-01-12T09:00:00.000Z");
    const { diagnostics, events } = await getEventsForCalendarsWithDiagnostics(
      databaseHolding([
        storedEvent("weekly", {
          recurrenceRule: JSON.stringify({ frequency: "WEEKLY" }),
          sourceEventUid: "weekly-series",
        }),
        storedEvent("focus-override", {
          recurrenceId: slot,
          sourceEventType: "focusTime",
          sourceEventUid: "weekly-series",
        }),
        storedEvent("override-without-series", {
          recurrenceId: slot,
          sourceEventType: "focusTime",
        }),
      ]),
      ["source-1"],
      WINDOW,
    );

    expect(events.map((event) => event.startTime)).not.toContainEqual(slot);
    expect(diagnostics.excludedBySyncPolicyEventStateIds)
      .toEqual(["focus-override", "override-without-series"]);
    expect(diagnostics.excludedOverrideSlots).toEqual([{ eventStateId: "weekly", startTime: slot }]);
  });

  it("names them beside the counts it already reported", async () => {
    const { diagnostics, events } = await getEventsForCalendarsWithDiagnostics(
      databaseHolding([
        storedEvent("kept"),
        storedEvent("focus", { sourceEventType: "focusTime" }),
        storedEvent("without-uid", { sourceEventUid: null }),
        storedEvent("endless", {
          endTime: new Date("2026-01-01T00:00:01.000Z"),
          recurrenceRule: JSON.stringify({ frequency: "SECONDLY" }),
          sourceEventUid: "endless-series",
          startTime: new Date("2026-01-01T00:00:00.000Z"),
        }),
        storedEvent("endless-override", {
          recurrenceId: new Date("2026-01-05T09:00:00.000Z"),
          sourceEventUid: "endless-series",
        }),
      ]),
      ["source-1"],
      WINDOW,
    );

    expect(events.map((event) => event.eventStateId)).toEqual(["kept"]);
    expect(diagnostics).toMatchObject({
      excludedBySyncPolicyCount: 1,
      excludedBySyncPolicyEventStateIds: ["focus"],
      missingSourceEventUidCount: 1,
      missingSourceEventUidEventStateIds: ["without-uid"],
      overBudgetSourceEventStateIds: ["endless"],
      withheldOverrideEventStateIds: ["endless-override"],
    });
  });
});
