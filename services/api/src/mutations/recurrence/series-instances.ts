import {
  materializeRecurrenceEvents,
  RecurrenceMaterializationLimitError,
} from "@keeper.sh/calendar";
import type { SourceEvent, SyncableEvent } from "@keeper.sh/calendar";
import type { IcsRecurrenceRule } from "ts-ics";

interface RecurringSourceEvent extends SourceEvent {
  recurrenceRule: IcsRecurrenceRule;
}

interface OccurrenceTimes {
  endTime: Date;
  startTime: Date;
}

const LATEST_INSTANT = new Date("9998-12-31T00:00:00.000Z");

const isRecurringSourceEvent = (event: SourceEvent): event is RecurringSourceEvent =>
  Boolean(event.recurrenceRule) && !event.recurrenceId;

const toSyncableSeries = (series: RecurringSourceEvent): SyncableEvent => ({
  calendarId: series.uid,
  calendarName: null,
  calendarUrl: null,
  endTime: series.endTime,
  id: series.uid,
  isAllDay: series.isAllDay,
  recurrenceDuration: series.recurrenceDuration,
  recurrenceRule: series.recurrenceRule,
  sourceEventUid: series.uid,
  startTime: series.startTime,
  startTimeZone: series.startTimeZone,
  summary: "",
});

const listSeriesSlots = (series: RecurringSourceEvent, through: Date): Date[] => {
  if (through < series.startTime) {
    return [];
  }
  const instantaneousSeries: SyncableEvent = {
    ...toSyncableSeries(series),
    endTime: series.startTime,
    recurrenceDuration: globalThis.undefined,
  };
  return materializeRecurrenceEvents([instantaneousSeries], {
    end: new Date(through.getTime() + 1),
    start: series.startTime,
  }).map((occurrence) => occurrence.startTime);
};

const findSeriesOccurrence = (series: RecurringSourceEvent, slot: Date): OccurrenceTimes | null => {
  const occurrences = materializeRecurrenceEvents([toSyncableSeries(series)], {
    end: new Date(slot.getTime() + 1),
    start: slot,
  });
  return occurrences.find((occurrence) => occurrence.startTime.getTime() === slot.getTime()) ?? null;
};

const hasSlotOtherThan = (series: RecurringSourceEvent, removedSlots: ReadonlySet<number>): boolean => {
  if (!series.recurrenceRule.until && typeof series.recurrenceRule.count !== "number") {
    return true;
  }
  try {
    return listSeriesSlots(series, LATEST_INSTANT).some((slot) => !removedSlots.has(slot.getTime()));
  } catch (error) {
    if (error instanceof RecurrenceMaterializationLimitError) {
      return true;
    }
    throw error;
  }
};

export { findSeriesOccurrence, hasSlotOtherThan, isRecurringSourceEvent, listSeriesSlots };
export type { OccurrenceTimes, RecurringSourceEvent };
