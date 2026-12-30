import type { SourceEvent } from "@keeper.sh/calendar";
import type { ProviderEventReference } from "@/types";

interface EventMoment {
  instant: Date;
  timeZone: string;
}

interface EventSchedule {
  end: EventMoment;
  isAllDay: boolean;
  start: EventMoment;
}

interface EventState extends EventSchedule {
  description: string;
  isFree: boolean;
  location: string;
  title: string;
}

interface EventChanges {
  description?: string;
  isFree?: boolean;
  location?: string;
  schedule?: EventSchedule;
  title?: string;
}

interface SeriesOccurrence {
  id: string;
  slot: Date;
  state: EventState;
}

interface SeriesRecurrence {
  excludedSlots: Date[];
  lines: string[];
  rule: string;
  slotsThroughEnd: Date[];
}

interface ProviderSeries {
  cancelledSlots: Date[];
  exceptions: SeriesOccurrence[];
  findOccurrence: (slot: Date) => Promise<SeriesOccurrence | null>;
  isOrganizedBySomeoneElse: boolean;
  recurrenceLines: string[];
  state: EventState;
}

type EventRecurrence =
  | { kind: "single" }
  | { kind: "series"; occurrenceId: string | null; seriesId: string; slot: Date | null };

interface StoredWindow {
  end: Date;
  start: Date;
}

interface SeriesProvider {
  cancelOccurrence: (occurrenceId: string) => Promise<void>;
  createSeries: (
    sourceSeriesId: string,
    state: EventState,
    changes: EventChanges,
    recurrence: SeriesRecurrence,
  ) => Promise<string>;
  deleteSeries: (seriesId: string) => Promise<void>;
  listSourceEvents: (seriesId: string, window: StoredWindow) => Promise<SourceEvent[]>;
  readRecurrence: (reference: ProviderEventReference) => Promise<EventRecurrence>;
  readSeries: (seriesId: string) => Promise<ProviderSeries>;
  restoreOccurrence: (
    seriesId: string,
    slot: Date,
    state: EventState,
  ) => Promise<void>;
  updateOccurrence: (
    occurrenceId: string,
    changes: EventChanges,
    sourceOccurrenceId: string | null,
  ) => Promise<void>;
  updateSeries: (
    seriesId: string,
    state: EventState,
    changes: EventChanges,
    recurrence: SeriesRecurrence | null,
  ) => Promise<void>;
}

export type {
  EventChanges,
  EventMoment,
  EventRecurrence,
  EventSchedule,
  EventState,
  ProviderSeries,
  SeriesOccurrence,
  SeriesProvider,
  SeriesRecurrence,
  StoredWindow,
};
