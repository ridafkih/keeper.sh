import { parseCalDAVSourceEvents } from "@keeper.sh/calendar/caldav";
import { editCalDAVSeries, generateUid } from "@/mutations/providers/caldav";
import type { SavedSeries, SeriesWriteResult } from "@/mutations/providers/caldav";
import { CALDAV_PROVIDERS } from "@/mutations/providers/caldav-providers";
import type { ResolvedEventCredentials } from "@/mutations/resolve-credentials";
import type {
  EventActionResult,
  EventEditScope,
  EventUpdateInput,
  EventUpdateResult,
  KeeperDatabase,
} from "@/types";
import { planSeriesDeletion, planSeriesUpdate } from "./plan-series-edit";
import type { SeriesEditPlan, SeriesEditTarget } from "./plan-series-edit";
import { findStoredOccurrenceId, replaceStoredSeries } from "./stored-series";
import type { StoredSeriesEvents } from "./stored-series";

interface RecurringEventDependencies {
  database: KeeperDatabase;
  encryptionKey?: string;
  onSourceEventChanged?: (userId: string) => Promise<void>;
}

interface RecurringEvent extends ResolvedEventCredentials {
  sourceEventUid: string;
}

const PROVIDER_NOT_SUPPORTED =
  "Recurring events can only be modified on CalDAV calendars (Fastmail, iCloud and other CalDAV servers) for now. Change this one in its own calendar app.";
const SCOPE_REQUIRED =
  "This event repeats, so nothing was changed. Retry with a scope: 'this' for only this occurrence, 'this_and_following' for this and every later occurrence, or 'all' for the whole series, past occurrences included.";

const isRecurringSyncedEvent = (event: ResolvedEventCredentials): boolean =>
  event.eventSource === "synced" && (event.isRecurring || event.occurrenceStart !== null);

const editSeries = (
  deps: RecurringEventDependencies,
  event: RecurringEvent,
  scope: EventEditScope | undefined,
  planEdit: (target: SeriesEditTarget, scope: EventEditScope) => SeriesEditPlan,
): Promise<SeriesWriteResult> => {
  const { credentials } = event;
  if (
    !CALDAV_PROVIDERS.has(credentials.provider)
    || !credentials.caldav
    || !credentials.calendarUrl
    || !deps.encryptionKey
  ) {
    return Promise.resolve({ success: false, error: PROVIDER_NOT_SUPPORTED });
  }
  if (!scope) {
    return Promise.resolve({ success: false, error: SCOPE_REQUIRED });
  }

  return editCalDAVSeries(
    {
      authMethod: credentials.caldav.authMethod,
      calendarUrl: credentials.calendarUrl,
      encryptedPassword: credentials.caldav.encryptedPassword,
      encryptionKey: deps.encryptionKey,
      serverUrl: credentials.caldav.serverUrl,
      username: credentials.caldav.username,
    },
    event.sourceEventUid,
    (ics) => planEdit({
      accountEmail: credentials.email,
      ...(event.startTimeZone && { calendarTimeZone: event.startTimeZone }),
      ics,
      now: new Date(),
      occurrenceStart: event.occurrenceStart,
      uid: event.sourceEventUid,
    }, scope),
  );
};

const readSavedEvents = (
  { ics, uid }: SavedSeries,
  calendarTimeZone: string | null,
): StoredSeriesEvents => {
  if (!ics) {
    return { events: [], uid };
  }
  const events = parseCalDAVSourceEvents(ics, { ...(calendarTimeZone && { calendarTimeZone }) })
    .filter((event) => event.uid === uid);
  return { events, uid };
};

const updateRecurringEvent = async (
  deps: RecurringEventDependencies,
  userId: string,
  event: RecurringEvent,
  updates: EventUpdateInput,
  scope: EventEditScope | undefined,
): Promise<EventUpdateResult> => {
  const result = await editSeries(deps, event, scope, (target, editScope) => planSeriesUpdate({
    ...target,
    continuationUid: generateUid(),
    scope: editScope,
    updates,
  }));
  if (!result.success) {
    return result;
  }

  const { calendarId } = event.credentials;
  await replaceStoredSeries(
    deps.database,
    calendarId,
    result.savedSeries.map((series) => readSavedEvents(series, event.startTimeZone)),
  );
  await deps.onSourceEventChanged?.(userId);
  if (!result.selected) {
    return { success: true };
  }
  const updatedEventId = await findStoredOccurrenceId(deps.database, calendarId, result.selected);
  return { success: true, ...(updatedEventId && { eventId: updatedEventId }) };
};

const deleteRecurringEvent = async (
  deps: RecurringEventDependencies,
  userId: string,
  event: RecurringEvent,
  scope: EventEditScope | undefined,
): Promise<EventActionResult> => {
  const result = await editSeries(
    deps,
    event,
    scope,
    (target, editScope) => planSeriesDeletion({ ...target, scope: editScope }),
  );
  if (!result.success) {
    return result;
  }

  await replaceStoredSeries(
    deps.database,
    event.credentials.calendarId,
    result.savedSeries.map((series) => readSavedEvents(series, event.startTimeZone)),
  );
  await deps.onSourceEventChanged?.(userId);
  return { success: true };
};

export { deleteRecurringEvent, isRecurringSyncedEvent, updateRecurringEvent };
