import { hasChanges, listEventChanges } from "./event-state";
import { SeriesEditError } from "../series-edit-error";
import { listPatternSlots } from "./series-calendar";
import type { DesiredOccurrence, DesiredSeries } from "./series-calendar";
import type { EventState, ProviderSeries, SeriesOccurrence, SeriesProvider } from "./types";

interface WrittenSeries {
  ics: string;
  next: DesiredSeries;
  uid: string;
}

const toSlotSet = (slots: Date[]): Set<number> => new Set(slots.map((slot) => slot.getTime()));

const buildPatternState = (master: EventState, slot: Date): EventState => ({
  ...master,
  end: {
    ...master.end,
    instant: new Date(slot.getTime() + master.end.instant.getTime() - master.start.instant.getTime()),
  },
  start: { ...master.start, instant: slot },
});

const carryOccurrence = async (
  provider: SeriesProvider,
  current: ProviderSeries,
  { slot, sourceId, state }: DesiredOccurrence,
): Promise<void> => {
  const occurrence = await current.findOccurrence(slot);
  if (!occurrence) {
    throw new SeriesEditError(`The occurrence of ${slot.toISOString()} is missing from the series.`);
  }
  await provider.updateOccurrence(occurrence.id, listEventChanges(occurrence.state, state), sourceId);
};

const excludeOccurrences = async (
  provider: SeriesProvider,
  current: ProviderSeries,
  excludedSlots: Date[],
): Promise<void> => {
  const cancelled = toSlotSet(current.cancelledSlots);
  for (const slot of excludedSlots) {
    if (cancelled.has(slot.getTime())) {
      continue;
    }
    const occurrence = await current.findOccurrence(slot);
    if (occurrence) {
      await provider.cancelOccurrence(occurrence.id);
    }
  }
};

const discardException = async (
  provider: SeriesProvider,
  exception: SeriesOccurrence,
  master: EventState,
  patternSlots: ReadonlySet<number>,
): Promise<void> => {
  if (!patternSlots.has(exception.slot.getTime())) {
    await provider.cancelOccurrence(exception.id);
    return;
  }
  const changes = listEventChanges(exception.state, buildPatternState(master, exception.slot));
  if (hasChanges(changes)) {
    await provider.updateOccurrence(exception.id, changes, null);
  }
};

const discardStaleOccurrences = async (
  provider: SeriesProvider,
  seriesId: string,
  current: ProviderSeries,
  { ics, next, uid }: WrittenSeries,
): Promise<void> => {
  const kept = toSlotSet([
    ...next.occurrences.map(({ slot }) => slot),
    ...next.recurrence.excludedSlots,
  ]);
  const staleExceptions = current.exceptions.filter(({ slot }) => !kept.has(slot.getTime()));
  const staleCancellations = current.cancelledSlots.filter((slot) => !kept.has(slot.getTime()));
  const latest = Math.max(
    0,
    ...staleExceptions.map(({ slot }) => slot.getTime()),
    ...staleCancellations.map((slot) => slot.getTime()),
  );
  const patternSlots = toSlotSet(listPatternSlots(ics, uid, new Date(latest)));
  for (const exception of staleExceptions) {
    await discardException(provider, exception, next.state, patternSlots);
  }
  for (const slot of staleCancellations) {
    if (patternSlots.has(slot.getTime())) {
      await provider.restoreOccurrence(seriesId, slot, buildPatternState(next.state, slot));
    }
  }
};

const reconcileOccurrences = async (
  provider: SeriesProvider,
  seriesId: string,
  written: WrittenSeries,
): Promise<void> => {
  const current = await provider.readSeries(seriesId);
  await discardStaleOccurrences(provider, seriesId, current, written);
  await excludeOccurrences(provider, current, written.next.recurrence.excludedSlots);
  for (const occurrence of written.next.occurrences) {
    await carryOccurrence(provider, current, occurrence);
  }
};

export { reconcileOccurrences };
