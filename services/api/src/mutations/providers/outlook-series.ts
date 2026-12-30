import { microsoftApiErrorSchema, outlookSeriesEventSchema, outlookSeriesInstanceListSchema } from "@keeper.sh/data-schemas";
import type { OutlookSeriesEvent } from "@keeper.sh/data-schemas";
import { HTTP_STATUS, MS_PER_DAY } from "@keeper.sh/constants";
import { instantToWallTime, wallTimeToInstant } from "@keeper.sh/calendar";
import type { SourceEvent } from "@keeper.sh/calendar";
import { canonicalizeTimeZone, findWindowsTimeZoneName, hasSameClock } from "@keeper.sh/calendar/ics";
import {
  fetchSeriesMasterInstances,
  MICROSOFT_GRAPH_API,
  parseEventTime,
  parseOutlookEvents,
} from "@keeper.sh/calendar/outlook";
import type { ProviderEventReference } from "@/types";
import { listFieldChanges, pickFields } from "../recurrence/provider-series/occurrence-fields";
import type { ProviderFields } from "../recurrence/provider-series/occurrence-fields";
import { buildSeriesCalendar, listPatternSlots } from "../recurrence/provider-series/series-calendar";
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
import { isSameBodyText } from "./outlook-body-text";
import { buildOutlookRecurrence, buildRecurrenceRule, formatLocalDate } from "./outlook-recurrence";

interface OutlookSeriesOptions {
  accessToken: string;
  externalCalendarId: string | null;
  writtenDescription?: string;
}

interface OutlookRequest {
  body?: ProviderFields;
  method: "DELETE" | "GET" | "PATCH" | "POST";
  url: URL;
}

interface SeriesSource {
  event: OutlookSeriesEvent;
  timeZone: string;
}

const OCCURRENCE_FIELDS = [
  "attendees",
  "categories",
  "importance",
  "isReminderOn",
  "reminderMinutesBeforeStart",
  "sensitivity",
  "showAs",
] as const;
const COPIED_FIELDS = [
  ...OCCURRENCE_FIELDS,
  "allowNewTimeProposals",
  "body",
  "hideAttendees",
  "location",
  "responseRequested",
  "subject",
] as const;
const EVENT_FIELDS = [
  ...COPIED_FIELDS,
  "id",
  "iCalUId",
  "start",
  "end",
  "isAllDay",
  "isOrganizer",
  "occurrenceId",
  "originalStart",
  "originalStartTimeZone",
  "recurrence",
  "seriesMasterId",
  "type",
];
const SERIES_MASTER_TYPE = "seriesMaster";
const PATTERN_UID = "pattern@keeper.invalid";
const UTC_ZONE = "UTC";
const OCCURRENCE_DATE = /(?<date>\d{4}-\d{2}-\d{2})$/u;
const OCCURRENCE_SEARCH_DAYS = 2;

const readErrorMessage = async (response: Response): Promise<string> => {
  const body: unknown = await response.json().catch(() => null);
  if (microsoftApiErrorSchema.allows(body)) {
    return body.error?.message ?? response.statusText;
  }
  return response.statusText;
};

const readOutlookEvent = (value: unknown): OutlookSeriesEvent => {
  const { attendees, ...event } = outlookSeriesEventSchema.assert(value);
  return {
    ...event,
    ...(attendees && {
      attendees: attendees.map(({ emailAddress, type }) => ({ emailAddress, type })),
    }),
  };
};

const readInstant = (time: OutlookSeriesEvent["start"], isAllDay: boolean): Date => {
  const instant = parseEventTime(time, isAllDay);
  if (!instant) {
    throw new TypeError("Outlook returned an event without a time");
  }
  return instant;
};

const readOutlookState = (event: OutlookSeriesEvent, timeZone: string): EventState => {
  const isAllDay = event.isAllDay ?? false;
  return {
    description: event.body?.content ?? "",
    end: { instant: readInstant(event.end, isAllDay), timeZone },
    isAllDay,
    isFree: event.showAs === "free",
    location: event.location?.displayName ?? "",
    start: { instant: readInstant(event.start, isAllDay), timeZone },
    title: event.subject ?? "",
  };
};

const readSeriesTimeZone = (event: OutlookSeriesEvent): string => {
  const timeZone = canonicalizeTimeZone(event.originalStartTimeZone)
    ?? canonicalizeTimeZone(event.recurrence?.range.recurrenceTimeZone);
  if (!timeZone) {
    throw new SeriesEditError(
      "This series uses a custom time zone Keeper.sh cannot read. Change one occurrence at a time, or edit the series in Outlook.",
    );
  }
  return timeZone;
};

const readOccurrenceDate = (occurrenceId: string | null | undefined): string | null =>
  OCCURRENCE_DATE.exec(occurrenceId ?? "")?.groups?.date ?? null;

const readSlot = (event: OutlookSeriesEvent, isAllDay: boolean): Date | null => {
  const date = readOccurrenceDate(event.occurrenceId);
  if (isAllDay && date) {
    return new Date(`${date}T00:00:00Z`);
  }
  if (!event.originalStart) {
    return null;
  }
  const slot = new Date(event.originalStart);
  if (Number.isNaN(slot.getTime())) {
    return null;
  }
  if (isAllDay) {
    const timeZone = canonicalizeTimeZone(event.originalStartTimeZone) ?? UTC_ZONE;
    if (slot.getTime() % MS_PER_DAY !== 0) {
      return new Date(`${formatLocalDate(slot, false, timeZone)}T00:00:00Z`);
    }
  }
  return slot;
};

const resolveTimeZoneName = (
  { instant, timeZone }: EventMoment,
  isAllDay: boolean,
  source: SeriesSource,
): string => {
  if (isAllDay || hasSameClock(timeZone, source.timeZone, instant)) {
    return source.event.originalStartTimeZone ?? source.timeZone;
  }
  return findWindowsTimeZoneName(timeZone, instant) ?? timeZone;
};

const buildOutlookTime = (
  moment: EventMoment,
  isAllDay: boolean,
  source: SeriesSource,
): ProviderFields => {
  const { instant, timeZone } = moment;
  const timeZoneName = resolveTimeZoneName(moment, isAllDay, source);
  if (isAllDay) {
    return { dateTime: `${instant.toISOString().slice(0, 10)}T00:00:00`, timeZone: timeZoneName };
  }
  const wallTime = instantToWallTime(instant, timeZone);
  if (wallTimeToInstant(wallTime, timeZone).getTime() !== instant.getTime()) {
    return { dateTime: instant.toISOString().slice(0, 19), timeZone: UTC_ZONE };
  }
  return { dateTime: wallTime.toISOString().slice(0, 19), timeZone: timeZoneName };
};

const readShowAs = (isFree: boolean): string => {
  if (isFree) {
    return "free";
  }
  return "busy";
};

const createOutlookSeriesProvider = (options: OutlookSeriesOptions): SeriesProvider => {
  const originalEvents = new Map<string, OutlookSeriesEvent>();
  const currentEvents = new Map<string, OutlookSeriesEvent>();
  const seriesSources = new Map<string, SeriesSource>();

  const request = async ({ body, method, url }: OutlookRequest): Promise<unknown> => {
    const response = await fetch(url, {
      headers: {
        Authorization: `Bearer ${options.accessToken}`,
        "Content-Type": "application/json",
      },
      method,
      ...(body && { body: JSON.stringify(body) }),
    });
    if (!response.ok) {
      throw new SeriesRequestError(await readErrorMessage(response), response.status);
    }
    if (response.status === HTTP_STATUS.NO_CONTENT) {
      return null;
    }
    return response.json();
  };

  const buildEventUrl = (eventId: string, suffix = ""): URL =>
    new URL(`${MICROSOFT_GRAPH_API}/me/events/${encodeURIComponent(eventId)}${suffix}`);

  const buildCollectionUrl = (): URL => {
    if (!options.externalCalendarId) {
      return new URL(`${MICROSOFT_GRAPH_API}/me/calendar/events`);
    }
    return new URL(
      `${MICROSOFT_GRAPH_API}/me/calendars/${encodeURIComponent(options.externalCalendarId)}/events`,
    );
  };

  const remember = (event: OutlookSeriesEvent): void => {
    if (!event.id) {
      return;
    }
    if (!originalEvents.has(event.id)) {
      originalEvents.set(event.id, event);
    }
    currentEvents.set(event.id, event);
  };

  const readEvent = async (eventId: string): Promise<OutlookSeriesEvent> => {
    const url = buildEventUrl(eventId);
    url.searchParams.set("$select", EVENT_FIELDS.join(","));
    return readOutlookEvent(await request({ method: "GET", url }));
  };

  const readMaster = async (seriesId: string): Promise<OutlookSeriesEvent> => {
    const url = buildEventUrl(seriesId);
    url.searchParams.set(
      "$select",
      [...EVENT_FIELDS, "cancelledOccurrences", "exceptionOccurrences"].join(","),
    );
    url.searchParams.set("$expand", "exceptionOccurrences");
    return readOutlookEvent(await request({ method: "GET", url }));
  };

  const buildBody = (description: string): ProviderFields => {
    if (description === options.writtenDescription || !description) {
      return { content: description, contentType: "text" };
    }
    return { content: description, contentType: "html" };
  };

  const buildOutlookChanges = (changes: EventChanges, source: SeriesSource): ProviderFields => ({
    ...(typeof changes.description === "string" && { body: buildBody(changes.description) }),
    ...("location" in changes && { location: { displayName: changes.location } }),
    ...("title" in changes && { subject: changes.title }),
    ...(typeof changes.isFree === "boolean" && { showAs: readShowAs(changes.isFree) }),
    ...(changes.schedule && {
      end: buildOutlookTime(changes.schedule.end, changes.schedule.isAllDay, source),
      isAllDay: changes.schedule.isAllDay,
      start: buildOutlookTime(changes.schedule.start, changes.schedule.isAllDay, source),
    }),
  });

  const patchEvent = async (eventId: string, body: ProviderFields): Promise<void> => {
    if (Object.keys(body).length > 0) {
      await request({ body, method: "PATCH", url: buildEventUrl(eventId) });
    }
  };

  const deleteEvent = async (eventId: string): Promise<void> => {
    try {
      await request({ method: "DELETE", url: buildEventUrl(eventId) });
    } catch (error) {
      if (!isMissingEvent(error)) {
        throw error;
      }
    }
  };

  const toOccurrence = (
    event: OutlookSeriesEvent,
    seriesState: EventState,
    timeZone: string,
  ): SeriesOccurrence | null => {
    const slot = readSlot(event, seriesState.isAllDay);
    if (!event.id || !slot) {
      return null;
    }
    remember(event);
    return { id: event.id, slot, state: readOutlookState(event, timeZone) };
  };

  const listInstances = async (seriesId: string, start: Date, end: Date): Promise<OutlookSeriesEvent[]> => {
    const url = buildEventUrl(seriesId, "/instances");
    url.searchParams.set("startDateTime", start.toISOString());
    url.searchParams.set("endDateTime", end.toISOString());
    url.searchParams.set("$select", EVENT_FIELDS.join(","));
    const instances: OutlookSeriesEvent[] = [];
    let nextUrl = url.href;
    while (nextUrl) {
      const page = outlookSeriesInstanceListSchema.assert(
        await request({ method: "GET", url: new URL(nextUrl) }),
      );
      instances.push(...(page.value ?? []).map((event) => readOutlookEvent(event)));
      nextUrl = page["@odata.nextLink"] ?? "";
    }
    return instances;
  };

  const readExceptions = async (
    master: OutlookSeriesEvent,
    state: EventState,
    timeZone: string,
  ): Promise<SeriesOccurrence[]> => {
    const exceptions: SeriesOccurrence[] = [];
    for (const { id } of master.exceptionOccurrences ?? []) {
      if (!id) {
        continue;
      }
      const occurrence = toOccurrence(await readEvent(id), state, timeZone);
      if (!occurrence) {
        throw new SeriesEditError("Outlook did not say which occurrence a changed event belongs to.");
      }
      exceptions.push(occurrence);
    }
    return exceptions;
  };

  const resolveCancelledSlots = async (
    dates: string[],
    series: ProviderSeries,
  ): Promise<Date[]> => {
    const latest = dates.toSorted().at(-1);
    if (!latest) {
      return [];
    }
    const slots = listPatternSlots(
      buildSeriesCalendar(PATTERN_UID, { ...series, exceptions: [] }),
      PATTERN_UID,
      new Date(Date.parse(`${latest}T00:00:00Z`) + OCCURRENCE_SEARCH_DAYS * MS_PER_DAY),
    );
    const { isAllDay, start } = series.state;
    const cancelledSlots: Date[] = [];
    for (const date of dates) {
      const localMatch = slots.find((slot) => formatLocalDate(slot, isAllDay, start.timeZone) === date);
      const utcMatch = slots.find((slot) => slot.toISOString().startsWith(date));
      if (localMatch && localMatch !== utcMatch && await series.findOccurrence(localMatch)) {
        if (utcMatch) {
          cancelledSlots.push(utcMatch);
        }
        continue;
      }
      const slot = localMatch ?? utcMatch;
      if (slot) {
        cancelledSlots.push(slot);
      }
    }
    return cancelledSlots;
  };

  const readSeries = async (seriesId: string): Promise<ProviderSeries> => {
    const master = await readMaster(seriesId);
    if (!master.recurrence) {
      throw new SeriesEditError("The series no longer repeats. Fetch the events again and retry.");
    }
    remember(master);
    const timeZone = readSeriesTimeZone(master);
    seriesSources.set(seriesId, { event: master, timeZone });
    const state = readOutlookState(master, timeZone);
    const exceptions = await readExceptions(master, state, timeZone);

    const series: ProviderSeries = {
      cancelledSlots: [],
      exceptions,
      findOccurrence: async (slot) => {
        const exception = exceptions.find((candidate) => candidate.slot.getTime() === slot.getTime());
        if (exception) {
          return exception;
        }
        const instances = await listInstances(
          seriesId,
          new Date(slot.getTime() - OCCURRENCE_SEARCH_DAYS * MS_PER_DAY),
          new Date(slot.getTime() + OCCURRENCE_SEARCH_DAYS * MS_PER_DAY),
        );
        return instances
          .map((instance) => toOccurrence(instance, state, timeZone))
          .find((occurrence) => occurrence?.slot.getTime() === slot.getTime()) ?? null;
      },
      isOrganizedBySomeoneElse: master.isOrganizer === false,
      recurrenceLines: [`RRULE:${buildRecurrenceRule(master.recurrence, state.isAllDay, timeZone)}`],
      state,
    };
    const cancelledDates = (master.cancelledOccurrences ?? [])
      .flatMap((occurrenceId) => readOccurrenceDate(occurrenceId) ?? []);
    return { ...series, cancelledSlots: await resolveCancelledSlots(cancelledDates, series) };
  };

  const requireSource = (seriesId: string): SeriesSource => {
    const source = seriesSources.get(seriesId);
    if (!source) {
      throw new TypeError("The Outlook series has not been read");
    }
    return source;
  };

  const findSource = (occurrenceId: string): SeriesSource =>
    requireSource(currentEvents.get(occurrenceId)?.seriesMasterId ?? "");

  const omitSameBody = (occurrenceId: string, changes: EventChanges): EventChanges => {
    const { description, ...otherChanges } = changes;
    const content = currentEvents.get(occurrenceId)?.body?.content ?? "";
    if (typeof description === "string" && isSameBodyText(content, description)) {
      return otherChanges;
    }
    return changes;
  };

  const buildRecurrence = (
    source: SeriesSource,
    state: EventState,
    recurrence: Parameters<SeriesProvider["createSeries"]>[3],
  ): ProviderFields => {
    if (!source.event.recurrence) {
      throw new TypeError("The Outlook series has no recurrence");
    }
    const { timeZone } = buildOutlookTime(state.start, state.isAllDay, source);
    return {
      recurrence: buildOutlookRecurrence(
        source.event.recurrence,
        state,
        recurrence,
        String(timeZone),
      ),
    };
  };

  const findEventByUid = async (sourceEventUid: string): Promise<OutlookSeriesEvent | null> => {
    const url = new URL(`${MICROSOFT_GRAPH_API}/me/events`);
    url.searchParams.set("$filter", `iCalUId eq '${sourceEventUid.replaceAll("'", "''")}'`);
    url.searchParams.set("$top", "1");
    const { value } = outlookSeriesInstanceListSchema.assert(await request({ method: "GET", url }));
    return value?.at(0) ?? null;
  };

  const findReferencedEvent = async (
    reference: ProviderEventReference,
  ): Promise<OutlookSeriesEvent | null> => {
    if (!reference.sourceEventId) {
      return findEventByUid(reference.sourceEventUid);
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
    if (event?.id && (event.recurrence || event.type === SERIES_MASTER_TYPE)) {
      return { kind: "series", occurrenceId: null, seriesId: event.id, slot: null };
    }
    if (!event?.id || !event.seriesMasterId) {
      return { kind: "single" };
    }
    return {
      kind: "series",
      occurrenceId: event.id,
      seriesId: event.seriesMasterId,
      slot: readSlot(event, event.isAllDay ?? false),
    };
  };

  return {
    cancelOccurrence: deleteEvent,
    createSeries: async (sourceSeriesId, state, changes, recurrence) => {
      const source = requireSource(sourceSeriesId);
      const created = outlookSeriesEventSchema.assert(await request({
        body: {
          ...pickFields(source.event, COPIED_FIELDS),
          ...buildOutlookChanges({ ...changes, schedule: state }, source),
          ...buildRecurrence(source, state, recurrence),
        },
        method: "POST",
        url: buildCollectionUrl(),
      }));
      if (!created.id) {
        throw new TypeError("Outlook created a series without an ID");
      }
      return created.id;
    },
    deleteSeries: deleteEvent,
    listSourceEvents: async (seriesId, { end, start }): Promise<SourceEvent[]> => {
      if (!options.externalCalendarId) {
        return [];
      }
      return parseOutlookEvents(await fetchSeriesMasterInstances(
        options.accessToken,
        options.externalCalendarId,
        seriesId,
        start,
        end,
      ));
    },
    readRecurrence,
    readSeries,
    restoreOccurrence: () => {
      throw new SeriesEditError("Outlook cannot bring back an occurrence that was deleted.");
    },
    updateOccurrence: (occurrenceId, changes, sourceOccurrenceId) => patchEvent(occurrenceId, {
      ...listFieldChanges(
        originalEvents.get(sourceOccurrenceId ?? ""),
        currentEvents.get(occurrenceId),
        OCCURRENCE_FIELDS,
      ),
      ...buildOutlookChanges(omitSameBody(occurrenceId, changes), findSource(occurrenceId)),
    }),
    updateSeries: (seriesId, state, changes, recurrence) => {
      const source = requireSource(seriesId);
      return patchEvent(seriesId, {
        ...buildOutlookChanges(changes, source),
        ...(recurrence && buildRecurrence(source, state, recurrence)),
      });
    },
  };
};

export { createOutlookSeriesProvider };
