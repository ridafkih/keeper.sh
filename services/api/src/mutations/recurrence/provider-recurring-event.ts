import { MS_PER_DAY } from "@keeper.sh/constants";
import { eventStatesTable } from "@keeper.sh/database/schema";
import {
  buildEventStateInsertRow,
  insertEventStatesWithConflictResolution,
  withSourceIngestLock,
} from "@keeper.sh/calendar";
import type { RedisRateLimiter, SourceEvent } from "@keeper.sh/calendar";
import { and, eq, inArray, max, min } from "drizzle-orm";
import { ensureValidAccessToken } from "@/mutations/oauth-access-token";
import type { AccessTokenDependencies } from "@/mutations/oauth-access-token";
import { createGoogleSeriesProvider } from "@/mutations/providers/google-series";
import { createOutlookSeriesProvider } from "@/mutations/providers/outlook-series";
import type { ResolvedEventCredentials } from "@/mutations/resolve-credentials";
import type {
  EventActionResult,
  EventEditScope,
  EventUpdateInput,
  EventUpdateResult,
  KeeperDatabase,
} from "@/types";
import { deleteProviderSeries, updateProviderSeries } from "./provider-series/edit-provider-series";
import type { EditedSeries, SeriesScope } from "./provider-series/edit-provider-series";
import type { EventRecurrence, SeriesProvider, StoredWindow } from "./provider-series/types";
import { SCOPE_REQUIRED } from "./scope-required";

interface ProviderEventDependencies extends AccessTokenDependencies {
  googleRateLimiter?: RedisRateLimiter | null;
  onSourceEventChanged?: (userId: string) => Promise<void>;
}

interface OpenedProviderSeries {
  calendarId: string;
  kind: "series";
  provider: SeriesProvider;
  scope: SeriesScope;
  seriesId: string;
  slot: Date | null;
}

type OpenedProviderEvent =
  | { error: string; kind: "refused" }
  | { kind: "single" }
  | OpenedProviderSeries;

const STORED_WINDOW_MARGIN_MS = 7 * MS_PER_DAY;
const OCCURRENCE_REQUIRED =
  "This ID does not name one occurrence of the series. Use the ID of the occurrence from get_events, or pass the scope 'all'.";

const readErrorMessage = (error: unknown): string => {
  if (error instanceof Error) {
    return error.message;
  }
  return "The calendar provider refused the change.";
};

const createSeriesProvider = async (
  deps: ProviderEventDependencies,
  { credentials }: ResolvedEventCredentials,
  writtenDescription: string | undefined,
): Promise<SeriesProvider | null> => {
  const { accountId, externalCalendarId, oauth, provider } = credentials;
  if (!oauth || (provider !== "google" && provider !== "outlook")) {
    return null;
  }
  const accessToken = await ensureValidAccessToken(provider, oauth, accountId, deps);
  if (provider === "google") {
    return createGoogleSeriesProvider({
      accessToken,
      externalCalendarId,
      rateLimiter: deps.googleRateLimiter,
    });
  }
  return createOutlookSeriesProvider({ accessToken, externalCalendarId, writtenDescription });
};

const openProviderEvent = async (
  deps: ProviderEventDependencies,
  event: ResolvedEventCredentials,
  scope: EventEditScope | undefined,
  writtenDescription?: string,
): Promise<OpenedProviderEvent> => {
  const { credentials, sourceEventId, sourceEventUid } = event;
  if (!sourceEventUid) {
    return { kind: "single" };
  }
  const provider = await createSeriesProvider(deps, event, writtenDescription);
  if (!provider) {
    return { kind: "single" };
  }

  let recurrence: EventRecurrence = { kind: "single" };
  try {
    recurrence = await provider.readRecurrence({ sourceEventId, sourceEventUid });
  } catch (error) {
    return { error: readErrorMessage(error), kind: "refused" };
  }
  if (recurrence.kind === "single") {
    return recurrence;
  }
  if (!scope) {
    return { error: SCOPE_REQUIRED, kind: "refused" };
  }
  const { occurrenceId, seriesId, slot } = recurrence;
  if (scope !== "all" && (!occurrenceId || !slot)) {
    return { error: OCCURRENCE_REQUIRED, kind: "refused" };
  }
  if (scope === "this") {
    return { kind: "single" };
  }
  return { calendarId: credentials.calendarId, kind: "series", provider, scope, seriesId, slot };
};

const readStoredWindow = async (
  database: KeeperDatabase,
  calendarId: string,
): Promise<StoredWindow | null> => {
  const [window] = await database
    .select({ end: max(eventStatesTable.endTime), start: min(eventStatesTable.startTime) })
    .from(eventStatesTable)
    .where(eq(eventStatesTable.calendarId, calendarId));
  if (!window?.start || !window.end) {
    return null;
  }
  return {
    end: new Date(window.end.getTime() + STORED_WINDOW_MARGIN_MS),
    start: new Date(window.start.getTime() - STORED_WINDOW_MARGIN_MS),
  };
};

const replaceStoredOccurrences = (
  database: KeeperDatabase,
  calendarId: string,
  previous: SourceEvent[],
  next: SourceEvent[],
): Promise<void> => withSourceIngestLock(database, calendarId, async (lockedDatabase) => {
  const nextIds = new Set(next.map(({ sourceEventId }) => sourceEventId));
  const removedIds = previous.flatMap(({ sourceEventId }) => {
    if (!sourceEventId || nextIds.has(sourceEventId)) {
      return [];
    }
    return [sourceEventId];
  });
  if (removedIds.length > 0) {
    await lockedDatabase.delete(eventStatesTable).where(and(
      eq(eventStatesTable.calendarId, calendarId),
      inArray(eventStatesTable.sourceEventId, removedIds),
    ));
  }
  await insertEventStatesWithConflictResolution(
    lockedDatabase,
    next.map((event) => buildEventStateInsertRow(calendarId, event)),
  );
});

const listStoredOccurrences = async (
  { provider }: OpenedProviderSeries,
  seriesIds: string[],
  window: StoredWindow | null,
): Promise<SourceEvent[]> => {
  if (!window) {
    return [];
  }
  const events: SourceEvent[] = [];
  for (const seriesId of seriesIds) {
    events.push(...await provider.listSourceEvents(seriesId, window));
  }
  return events;
};

const findStoredId = async (
  database: KeeperDatabase,
  calendarId: string,
  sourceEventId: string,
): Promise<string | null> => {
  const [row] = await database
    .select({ id: eventStatesTable.id })
    .from(eventStatesTable)
    .where(and(
      eq(eventStatesTable.calendarId, calendarId),
      eq(eventStatesTable.sourceEventId, sourceEventId),
    ))
    .limit(1);
  return row?.id ?? null;
};

const editProviderSeries = async (
  deps: ProviderEventDependencies,
  userId: string,
  opened: OpenedProviderSeries,
  editSeries: () => Promise<EditedSeries>,
): Promise<EventUpdateResult> => {
  const { calendarId, seriesId } = opened;
  let edited: EditedSeries = { selectedStart: null, seriesIds: [] };
  let previous: SourceEvent[] = [];
  const window = await readStoredWindow(deps.database, calendarId);
  try {
    previous = await listStoredOccurrences(opened, [seriesId], window);
    edited = await editSeries();
  } catch (error) {
    return { success: false, error: readErrorMessage(error) };
  }

  const { selectedStart, seriesIds } = edited;
  const next = await listStoredOccurrences(opened, seriesIds, window).catch(() => null);
  if (!next) {
    return { success: true };
  }
  await replaceStoredOccurrences(deps.database, calendarId, previous, next);
  await deps.onSourceEventChanged?.(userId);
  const selected = next.findLast(({ startTime }) => startTime.getTime() === selectedStart?.getTime());
  if (!selected?.sourceEventId) {
    return { success: true };
  }
  const eventId = await findStoredId(deps.database, calendarId, selected.sourceEventId);
  return { success: true, ...(eventId && { eventId }) };
};

const updateProviderRecurringEvent = (
  deps: ProviderEventDependencies,
  userId: string,
  opened: OpenedProviderSeries,
  updates: EventUpdateInput,
): Promise<EventUpdateResult> => editProviderSeries(
  deps,
  userId,
  opened,
  () => updateProviderSeries(opened.provider, opened, updates),
);

const deleteProviderRecurringEvent = (
  deps: ProviderEventDependencies,
  userId: string,
  opened: OpenedProviderSeries,
): Promise<EventActionResult> => editProviderSeries(
  deps,
  userId,
  opened,
  () => deleteProviderSeries(opened.provider, opened),
);

export { deleteProviderRecurringEvent, openProviderEvent, updateProviderRecurringEvent };
