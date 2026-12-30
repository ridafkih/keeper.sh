import type { EventEditScope, EventUpdateInput } from "@/types";
import { planSeriesDeletion, planSeriesUpdate } from "../plan-series-edit";
import type { SeriesEditPlan, SeriesSavePlan } from "../plan-series-edit";
import { SeriesEditError } from "../series-edit-error";
import { hasChanges, isSameSeriesSchedule, listEventChanges } from "./event-state";
import { reconcileOccurrences } from "./reconcile-occurrences";
import { buildSeriesCalendar, readDesiredSeries, SERIES_ACCOUNT_EMAIL } from "./series-calendar";
import type { DesiredSeries } from "./series-calendar";
import { isRefusedRequest } from "./series-request-error";
import type { EventState, ProviderSeries, SeriesProvider, SeriesRecurrence } from "./types";

type SeriesScope = Exclude<EventEditScope, "this">;

interface SeriesEditTarget {
  scope: SeriesScope;
  seriesId: string;
  slot: Date | null;
}

interface EditedSeries {
  selectedStart: Date | null;
  seriesIds: string[];
}

interface OpenedSeries {
  desired: DesiredSeries;
  ics: string;
  series: ProviderSeries;
}

const SERIES_UID = "series@keeper.invalid";
const CONTINUATION_UID = "continuation@keeper.invalid";
const ORGANIZED_BY_SOMEONE_ELSE =
  "Someone else organizes this series, so it cannot be split. Only the organizer can change the following occurrences.";

const openSeries = async (provider: SeriesProvider, seriesId: string): Promise<OpenedSeries> => {
  const series = await provider.readSeries(seriesId);
  const ics = buildSeriesCalendar(SERIES_UID, series);
  return { desired: readDesiredSeries(ics, SERIES_UID), ics, series };
};

const resolveChangedRecurrence = (
  current: DesiredSeries,
  next: DesiredSeries,
): SeriesRecurrence | null => {
  if (
    current.recurrence.rule === next.recurrence.rule
    && isSameSeriesSchedule(current.state, next.state)
  ) {
    return null;
  }
  return next.recurrence;
};

const writeSeries = async (
  provider: SeriesProvider,
  seriesId: string,
  current: DesiredSeries,
  next: DesiredSeries,
): Promise<void> => {
  const changes = listEventChanges(current.state, next.state, isSameSeriesSchedule);
  const recurrence = resolveChangedRecurrence(current, next);
  if (hasChanges(changes) || recurrence) {
    await provider.updateSeries(seriesId, next.state, changes, recurrence);
  }
};

const hasOccurrenceChanges = ({ series }: OpenedSeries): boolean =>
  series.exceptions.length > 0 || series.cancelledSlots.length > 0;

const reconcileWrittenSeries = async (
  provider: SeriesProvider,
  seriesId: string,
  plan: { ics: string; next: DesiredSeries; uid: string },
): Promise<void> => {
  try {
    await reconcileOccurrences(provider, seriesId, plan);
  } catch (error) {
    let reason = "";
    if (error instanceof Error) {
      reason = ` ${error.message}`;
    }
    throw new SeriesEditError(
      `The series was changed, but some occurrences that differed from it could not be carried over. Check the series before retrying.${reason}`,
    );
  }
};

const isSeriesUnchanged = async (
  provider: SeriesProvider,
  seriesId: string,
  ics: string,
): Promise<boolean> => buildSeriesCalendar(SERIES_UID, await provider.readSeries(seriesId)) === ics;

const createContinuation = async (
  provider: SeriesProvider,
  sourceSeriesId: string,
  current: DesiredSeries,
  plan: { ics: string; next: DesiredSeries; uid: string },
): Promise<string> => {
  const { recurrence, state } = plan.next;
  const seriesId = await provider.createSeries(
    sourceSeriesId,
    state,
    listEventChanges(current.state, state),
    recurrence,
  );
  try {
    if (plan.next.occurrences.length > 0 || recurrence.excludedSlots.length > 0) {
      await reconcileOccurrences(provider, seriesId, plan);
    }
  } catch (error) {
    await provider.deleteSeries(seriesId);
    throw error;
  }
  return seriesId;
};

const savePlan = async (
  provider: SeriesProvider,
  seriesId: string,
  opened: OpenedSeries,
  plan: SeriesSavePlan,
): Promise<string[]> => {
  const next = readDesiredSeries(plan.ics, SERIES_UID);
  const seriesIds = [seriesId];
  if (plan.continuation) {
    const { ics, uid } = plan.continuation;
    seriesIds.push(await createContinuation(
      provider,
      seriesId,
      opened.desired,
      { ics, next: readDesiredSeries(ics, uid), uid },
    ));
  }

  try {
    await writeSeries(provider, seriesId, opened.desired, next);
  } catch (error) {
    const continuationId = seriesIds.at(1);
    if (
      continuationId
      && (isRefusedRequest(error) || await isSeriesUnchanged(provider, seriesId, opened.ics))
    ) {
      await provider.deleteSeries(continuationId);
    }
    throw error;
  }

  if (hasOccurrenceChanges(opened)) {
    await reconcileWrittenSeries(provider, seriesId, { ics: plan.ics, next, uid: SERIES_UID });
  }
  return seriesIds;
};

const readSelectedState = (plan: SeriesSavePlan): EventState | null => {
  const { continuation, selected } = plan;
  if (!selected) {
    return null;
  }
  const next = readDesiredSeries(continuation?.ics ?? plan.ics, selected.uid);
  return next.occurrences.find(({ slot }) => slot.getTime() === selected.slot.getTime())?.state ?? null;
};

const updateProviderSeries = async (
  provider: SeriesProvider,
  { scope, seriesId, slot }: SeriesEditTarget,
  updates: EventUpdateInput,
): Promise<EditedSeries> => {
  const opened = await openSeries(provider, seriesId);
  const plan = planSeriesUpdate({
    accountEmail: SERIES_ACCOUNT_EMAIL,
    continuationUid: CONTINUATION_UID,
    ics: opened.ics,
    now: new Date(),
    occurrenceStart: slot,
    scope,
    uid: SERIES_UID,
    updates,
  });
  const seriesIds = await savePlan(provider, seriesId, opened, plan);
  return {
    selectedStart: readSelectedState(plan)?.start.instant ?? plan.selected?.slot ?? null,
    seriesIds,
  };
};

const planDeletion = (opened: OpenedSeries, slot: Date | null): SeriesEditPlan => {
  const plan = planSeriesDeletion({
    accountEmail: SERIES_ACCOUNT_EMAIL,
    ics: opened.ics,
    now: new Date(),
    occurrenceStart: slot,
    scope: "this_and_following",
    uid: SERIES_UID,
  });
  if (plan.kind === "save" && opened.series.isOrganizedBySomeoneElse) {
    throw new SeriesEditError(ORGANIZED_BY_SOMEONE_ELSE);
  }
  return plan;
};

const deleteProviderSeries = async (
  provider: SeriesProvider,
  { scope, seriesId, slot }: SeriesEditTarget,
): Promise<EditedSeries> => {
  if (scope === "all") {
    await provider.deleteSeries(seriesId);
    return { selectedStart: null, seriesIds: [] };
  }
  const opened = await openSeries(provider, seriesId);
  const plan = planDeletion(opened, slot);
  if (plan.kind === "delete") {
    await provider.deleteSeries(seriesId);
    return { selectedStart: null, seriesIds: [] };
  }
  return { selectedStart: null, seriesIds: await savePlan(provider, seriesId, opened, plan) };
};

export { deleteProviderSeries, updateProviderSeries };
export type { EditedSeries, SeriesScope };
