import {
  googleApiErrorSchema,
  googleSeriesEventSchema,
  googleSeriesInstanceListSchema,
} from "@keeper.sh/data-schemas";
import type { GoogleSeriesEvent } from "@keeper.sh/data-schemas";
import { HTTP_STATUS } from "@keeper.sh/constants";
import type { RedisRateLimiter, SourceEvent } from "@keeper.sh/calendar";
import { parseEventDateTime, parseEventTime, parseGoogleEvents } from "@keeper.sh/calendar/google";
import type { ProviderEventReference } from "@/types";
import { hasChanges, listEventChanges } from "../recurrence/provider-series/event-state";
import { listFieldChanges, pickFields } from "../recurrence/provider-series/occurrence-fields";
import type { ProviderFields } from "../recurrence/provider-series/occurrence-fields";
import { isMissingEvent, SeriesRequestError } from "../recurrence/provider-series/series-request-error";
import type {
  EventChanges,
  EventMoment,
  EventRecurrence,
  EventState,
  ProviderSeries,
  SeriesOccurrence,
  SeriesProvider,
} from "../recurrence/provider-series/types";
import { SeriesEditError } from "../recurrence/series-edit-error";
import {
  buildHeaders,
  getCalendarId,
  GOOGLE_CALENDAR_API,
  requestGoogle,
} from "./google";

interface GoogleSeriesOptions {
  accessToken: string;
  externalCalendarId: string | null;
  rateLimiter?: RedisRateLimiter | null;
}

interface GoogleRequest {
  body?: ProviderFields;
  method: "DELETE" | "GET" | "PATCH" | "POST";
  parameters?: Record<string, string>;
  path: string;
}

const INSTANCES_PAGE_SIZE = "2500";
const CANCELLED_STATUS = "cancelled";
const GOOGLE_MEET_SOLUTION = "hangoutsMeet";
const UTC_ZONE = "UTC";
const SUPPORTED_RECURRENCE_LINE = /^(?:RRULE|EXDATE)[:;]/iu;
const OCCURRENCE_FIELDS = [
  "attendees",
  "attachments",
  "colorId",
  "extendedProperties",
  "guestsCanInviteOthers",
  "guestsCanModify",
  "guestsCanSeeOtherGuests",
  "reminders",
  "visibility",
] as const;
const COPIED_FIELDS = [
  ...OCCURRENCE_FIELDS,
  "anyoneCanAddSelf",
  "description",
  "eventType",
  "focusTimeProperties",
  "location",
  "outOfOfficeProperties",
  "source",
  "status",
  "summary",
  "transparency",
  "workingLocationProperties",
] as const;

const readErrorMessage = async (response: Response): Promise<string> => {
  const body: unknown = await response.json().catch(() => null);
  if (googleApiErrorSchema.allows(body)) {
    return body.error?.message ?? response.statusText;
  }
  return response.statusText;
};

const buildGoogleTime = ({ instant, timeZone }: EventMoment, isAllDay: boolean): ProviderFields => {
  if (isAllDay) {
    return { date: instant.toISOString().slice(0, 10) };
  }
  return { dateTime: instant.toISOString(), timeZone };
};

const replaceGoogleTime = (moment: EventMoment, isAllDay: boolean): ProviderFields => ({
  date: null,
  dateTime: null,
  ...buildGoogleTime(moment, isAllDay),
});

const readTransparency = (isFree: boolean): string => {
  if (isFree) {
    return "transparent";
  }
  return "opaque";
};

const buildGoogleChanges = (changes: EventChanges): ProviderFields => ({
  ...("description" in changes && { description: changes.description }),
  ...("location" in changes && { location: changes.location }),
  ...("title" in changes && { summary: changes.title }),
  ...(typeof changes.isFree === "boolean" && { transparency: readTransparency(changes.isFree) }),
  ...(changes.schedule && {
    end: replaceGoogleTime(changes.schedule.end, changes.schedule.isAllDay),
    start: replaceGoogleTime(changes.schedule.start, changes.schedule.isAllDay),
  }),
});

const readMoment = (time: GoogleSeriesEvent["start"], fallbackTimeZone: string): EventMoment => ({
  instant: parseEventDateTime(time ?? {}),
  timeZone: time?.timeZone ?? fallbackTimeZone,
});

const readGoogleState = (event: GoogleSeriesEvent, fallbackTimeZone = UTC_ZONE): EventState => ({
  description: event.description ?? "",
  end: readMoment(event.end, event.start?.timeZone ?? fallbackTimeZone),
  isAllDay: Boolean(event.start?.date),
  isFree: event.transparency === "transparent",
  location: event.location ?? "",
  start: readMoment(event.start, fallbackTimeZone),
  title: event.summary ?? "",
});

const buildCopiedConference = (event: GoogleSeriesEvent): ProviderFields => {
  const { conferenceData } = event;
  if (!conferenceData) {
    return {};
  }
  if (conferenceData.conferenceSolution?.key?.type === GOOGLE_MEET_SOLUTION) {
    return {
      conferenceData: {
        createRequest: {
          conferenceSolutionKey: { type: GOOGLE_MEET_SOLUTION },
          requestId: crypto.randomUUID(),
        },
      },
    };
  }
  return { conferenceData };
};

const isPlainInstance = (
  instance: GoogleSeriesEvent,
  occurrence: SeriesOccurrence,
  master: GoogleSeriesEvent,
  masterState: EventState,
): boolean => {
  const duration = masterState.end.instant.getTime() - masterState.start.instant.getTime();
  const patternState: EventState = {
    ...masterState,
    end: { ...masterState.end, instant: new Date(occurrence.slot.getTime() + duration) },
    start: { ...masterState.start, instant: occurrence.slot },
  };
  return !hasChanges(listEventChanges(patternState, occurrence.state))
    && Object.keys(listFieldChanges(instance, master, OCCURRENCE_FIELDS)).length === 0;
};

const eventPath = (eventId: string): string => `/${encodeURIComponent(eventId)}`;

const createGoogleSeriesProvider = (options: GoogleSeriesOptions): SeriesProvider => {
  const calendarPath = `calendars/${encodeURIComponent(getCalendarId(options.externalCalendarId))}/events`;
  const originalEvents = new Map<string, GoogleSeriesEvent>();
  const currentEvents = new Map<string, GoogleSeriesEvent>();

  const request = async ({ body, method, parameters, path }: GoogleRequest): Promise<unknown> => {
    const url = new URL(`${calendarPath}${path}`, GOOGLE_CALENDAR_API);
    for (const [name, value] of Object.entries(parameters ?? {})) {
      url.searchParams.set(name, value);
    }
    const response = await requestGoogle(url, {
      headers: buildHeaders(options.accessToken),
      method,
      ...(body && { body: JSON.stringify(body) }),
    }, options.rateLimiter);
    if (!response.ok) {
      throw new SeriesRequestError(await readErrorMessage(response), response.status);
    }
    if (response.status === HTTP_STATUS.NO_CONTENT) {
      return null;
    }
    return response.json();
  };

  const remember = (event: GoogleSeriesEvent): void => {
    if (!event.id) {
      return;
    }
    if (!originalEvents.has(event.id)) {
      originalEvents.set(event.id, event);
    }
    currentEvents.set(event.id, event);
  };

  const readEvent = async (eventId: string): Promise<GoogleSeriesEvent> =>
    googleSeriesEventSchema.assert(await request({ method: "GET", path: eventPath(eventId) }));

  const listInstances = async (
    seriesId: string,
    parameters: Record<string, string>,
  ): Promise<GoogleSeriesEvent[]> => {
    const instances: GoogleSeriesEvent[] = [];
    let pageToken = "";
    do {
      const page = googleSeriesInstanceListSchema.assert(await request({
        method: "GET",
        parameters: {
          maxResults: INSTANCES_PAGE_SIZE,
          ...parameters,
          ...(pageToken && { pageToken }),
        },
        path: `${eventPath(seriesId)}/instances`,
      }));
      instances.push(...page.items ?? []);
      pageToken = page.nextPageToken ?? "";
    } while (pageToken);
    return instances;
  };

  const patchEvent = async (eventId: string, body: ProviderFields): Promise<void> => {
    if (Object.keys(body).length > 0) {
      await request({ body, method: "PATCH", path: eventPath(eventId) });
    }
  };

  const deleteEvent = async (eventId: string): Promise<void> => {
    try {
      await request({ method: "DELETE", path: eventPath(eventId) });
    } catch (error) {
      if (!isMissingEvent(error)) {
        throw error;
      }
    }
  };

  const toOccurrence = (
    instance: GoogleSeriesEvent,
    slot: Date,
    timeZone: string,
  ): SeriesOccurrence => ({
    id: instance.id ?? "",
    slot,
    state: readGoogleState(instance, timeZone),
  });

  const readSeries = async (seriesId: string): Promise<ProviderSeries> => {
    const master = await readEvent(seriesId);
    const recurrenceLines = master.recurrence ?? [];
    if (!recurrenceLines.every((line) => SUPPORTED_RECURRENCE_LINE.test(line))) {
      throw new SeriesEditError(
        "This series has extra or excluded dates that Keeper.sh cannot rewrite. Change one occurrence at a time, or edit the series in Google Calendar.",
      );
    }
    remember(master);
    const state = readGoogleState(master);
    const occurrences = new Map<number, SeriesOccurrence>();
    const exceptions: SeriesOccurrence[] = [];
    const cancelledSlots: Date[] = [];
    for (const instance of await listInstances(seriesId, { showDeleted: "true" })) {
      const slot = parseEventTime(instance.originalStartTime);
      if (!slot || !instance.id) {
        continue;
      }
      if (instance.status === CANCELLED_STATUS) {
        cancelledSlots.push(slot);
        continue;
      }
      remember(instance);
      const occurrence = toOccurrence(instance, slot, state.start.timeZone);
      occurrences.set(slot.getTime(), occurrence);
      if (!isPlainInstance(instance, occurrence, master, state)) {
        exceptions.push(occurrence);
      }
    }
    return {
      cancelledSlots,
      exceptions,
      findOccurrence: (slot) => Promise.resolve(occurrences.get(slot.getTime()) ?? null),
      isOrganizedBySomeoneElse: Boolean(master.organizer) && master.organizer?.self !== true,
      recurrenceLines,
      state,
    };
  };

  const findReferencedEvent = async (
    reference: ProviderEventReference,
  ): Promise<GoogleSeriesEvent | null> => {
    if (!reference.sourceEventId) {
      const { items } = googleSeriesInstanceListSchema.assert(await request({
        method: "GET",
        parameters: { iCalUID: reference.sourceEventUid },
        path: "",
      }));
      return items?.at(0) ?? null;
    }
    try {
      return await readEvent(reference.sourceEventId);
    } catch (error) {
      if (isMissingEvent(error)) {
        return null;
      }
      throw error;
    }
  };

  const readRecurrence = async (reference: ProviderEventReference): Promise<EventRecurrence> => {
    const event = await findReferencedEvent(reference);
    if (event?.id && event.recurrence) {
      return { kind: "series", occurrenceId: null, seriesId: event.id, slot: null };
    }
    if (!event?.id || !event.recurringEventId) {
      return { kind: "single" };
    }
    if (!reference.sourceEventId) {
      return { kind: "series", occurrenceId: null, seriesId: event.recurringEventId, slot: null };
    }
    return {
      kind: "series",
      occurrenceId: event.id,
      seriesId: event.recurringEventId,
      slot: parseEventTime(event.originalStartTime),
    };
  };

  return {
    cancelOccurrence: deleteEvent,
    createSeries: async (sourceSeriesId, state, changes, recurrence) => {
      const source = originalEvents.get(sourceSeriesId) ?? await readEvent(sourceSeriesId);
      const created = googleSeriesEventSchema.assert(await request({
        body: {
          ...pickFields(source, COPIED_FIELDS),
          ...buildCopiedConference(source),
          ...buildGoogleChanges({ ...changes, schedule: globalThis.undefined }),
          end: buildGoogleTime(state.end, state.isAllDay),
          start: buildGoogleTime(state.start, state.isAllDay),
          recurrence: recurrence.lines,
        },
        method: "POST",
        parameters: { conferenceDataVersion: "1", supportsAttachments: "true" },
        path: "",
      }));
      if (!created.id) {
        throw new TypeError("Google created a series without an ID");
      }
      return created.id;
    },
    deleteSeries: deleteEvent,
    listSourceEvents: async (seriesId, { end, start }): Promise<SourceEvent[]> =>
      parseGoogleEvents(await listInstances(seriesId, {
        timeMax: end.toISOString(),
        timeMin: start.toISOString(),
      })),
    readRecurrence,
    readSeries,
    restoreOccurrence: async (seriesId, slot, state) => {
      const instances = await listInstances(seriesId, { showDeleted: "true" });
      const cancelled = instances.find((instance) =>
        parseEventTime(instance.originalStartTime)?.getTime() === slot.getTime());
      if (cancelled?.id) {
        await patchEvent(cancelled.id, {
          ...buildGoogleChanges({ ...state, schedule: state }),
          status: "confirmed",
        });
      }
    },
    updateOccurrence: (occurrenceId, changes, sourceOccurrenceId) => patchEvent(occurrenceId, {
      ...listFieldChanges(
        originalEvents.get(sourceOccurrenceId ?? ""),
        currentEvents.get(occurrenceId),
        OCCURRENCE_FIELDS,
      ),
      ...buildGoogleChanges(changes),
    }),
    updateSeries: (seriesId, _state, changes, recurrence) => patchEvent(seriesId, {
      ...buildGoogleChanges(changes),
      ...(recurrence && { recurrence: recurrence.lines }),
    }),
  };
};

export { createGoogleSeriesProvider };
