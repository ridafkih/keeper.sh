import { materializeRecurrenceEvents } from "@keeper.sh/calendar";
import type { SourceEvent, SyncableEvent } from "@keeper.sh/calendar";
import { readIcsEvents } from "@keeper.sh/calendar/ics";
import { MS_PER_DAY } from "@keeper.sh/constants";
import { toBusyIntervals } from "@/queries/find-free-time";
import type { TimeInterval } from "@/utils/free-time";

const ICS_CALENDAR_ID = "meeting-poll-ics";

const describeOccurrence = (event: SourceEvent): string =>
  `${event.uid}:${event.recurrenceId?.getTime() ?? "series"}`;

const toSyncableEvent = (event: SourceEvent): SyncableEvent => ({
  calendarId: ICS_CALENDAR_ID,
  calendarName: null,
  calendarUrl: null,
  endTime: event.endTime,
  id: describeOccurrence(event),
  sourceEventUid: event.uid,
  startTime: event.startTime,
  summary: "",
  ...event.availability && { availability: event.availability },
  ...event.exceptionDates && { exceptionDates: event.exceptionDates.map(({ date }) => date) },
  ...typeof event.isAllDay === "boolean" && { isAllDay: event.isAllDay },
  ...event.recurrenceDuration && { recurrenceDuration: event.recurrenceDuration },
  ...event.recurrenceId && { recurrenceId: event.recurrenceId },
  ...event.recurrenceRule && { recurrenceRule: event.recurrenceRule },
  ...event.startTimeZone && { startTimeZone: event.startTimeZone },
});

const widenForAllDayProjection = (range: TimeInterval): TimeInterval => ({
  end: new Date(range.end.getTime() + MS_PER_DAY),
  start: new Date(range.start.getTime() - MS_PER_DAY),
});

const readIcsBusyIntervals = (
  ical: string,
  range: TimeInterval,
  timeZone: string,
): TimeInterval[] => {
  const { events, unsupportedEventUids } = readIcsEvents(ical, {
    fallbackTimeZone: timeZone,
    includeKeeperEvents: true,
  });
  const unsupported = new Set(unsupportedEventUids);
  const syncableEvents = events
    .filter((event) => !unsupported.has(event.uid))
    .map((event) => toSyncableEvent(event));
  const occurrences = materializeRecurrenceEvents(
    syncableEvents,
    widenForAllDayProjection(range),
    { onSeriesOverBudget: () => null },
  );

  return toBusyIntervals(occurrences, range, timeZone, false);
};

export { readIcsBusyIntervals };
