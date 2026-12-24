import { convertIcsCalendar, generateIcsCalendar, generateIcsEvent } from "ts-ics";
import type { IcsCalendar, IcsEvent, IcsTimezone } from "ts-ics";
import ICAL from "ical.js";
import { KEEPER_USER_EVENT_SUFFIX } from "@keeper.sh/constants";
import { decryptPassword } from "@keeper.sh/database";
import { createSafeFetch } from "@keeper.sh/calendar/safe-fetch";
import { materializeRecurrenceEvents } from "@keeper.sh/calendar";
import type { SyncableEvent } from "@keeper.sh/calendar";
import { assertSuccessfulResponse } from "@keeper.sh/calendar/caldav";
import { createDigestAwareFetch, resolveAuthMethod } from "@keeper.sh/calendar/digest-fetch";
import { buildVtimezone, buildZonedIcsDate, parseIcsEvents } from "@keeper.sh/calendar/ics";
import { createDAVClient, DAVNamespaceShort } from "tsdav";
import { safeFetchOptions } from "@/utils/safe-fetch-options";
import type { EventInput, EventUpdateInput, EventActionResult, RsvpStatus } from "@/types";
import { resolveRepresentableIsoRange } from "./representable-range";

interface CalDAVCredentials {
  serverUrl: string;
  calendarUrl: string;
  username: string;
  encryptedPassword: string;
  encryptionKey: string;
  authMethod: string;
}

const getClient = (credentials: CalDAVCredentials) => {
  const password = decryptPassword(credentials.encryptedPassword, credentials.encryptionKey);
  const safeFetch = createSafeFetch(safeFetchOptions);
  const knownAuthMethod = resolveAuthMethod(credentials.authMethod);
  const { fetch: digestAwareFetch } = createDigestAwareFetch({
    credentials: { username: credentials.username, password },
    baseFetch: safeFetch,
    knownAuthMethod,
  });
  return createDAVClient({
    authMethod: "Custom",
    authFunction: () => Promise.resolve({}),
    credentials: { username: credentials.username, password },
    defaultAccountType: "caldav",
    fetch: digestAwareFetch,
    serverUrl: credentials.serverUrl,
  });
};

const generateUid = (): string => `${crypto.randomUUID()}${KEEPER_USER_EVENT_SUFFIX}`;

const ensureTrailingSlash = (url: string): string => {
  if (url.endsWith("/")) {
    return url;
  }
  return `${url}/`;
};

const resolveIsAllDay = (input: { isAllDay?: boolean }): boolean => {
  if (input.isAllDay === true) {
    return true;
  }
  return false;
};

const buildIcsEvent = (uid: string, input: EventInput): IcsEvent => {
  const isAllDay = resolveIsAllDay(input);
  const { endTime, startTime } = resolveRepresentableIsoRange({
    endTime: input.endTime,
    isAllDay,
    startTime: input.startTime,
  });

  const event: IcsEvent = {
    uid,
    summary: input.title,
    description: input.description,
    location: input.location,
    start: buildZonedIcsDate(new Date(startTime), input.startTimeZone, isAllDay),
    end: buildZonedIcsDate(new Date(endTime), input.startTimeZone, isAllDay),
    stamp: { date: new Date() },
  };

  if (input.availability === "free") {
    event.timeTransparent = "TRANSPARENT";
  }

  return event;
};

const resolveEventTimezones = (events: IcsEvent[]): IcsTimezone[] => {
  const timezones = new Map<string, IcsTimezone>();
  for (const { start } of events) {
    const zone = start?.local?.timezone;
    if (zone && !timezones.has(zone)) {
      const timezone = buildVtimezone(zone, start.date);
      if (timezone) {
        timezones.set(zone, timezone);
      }
    }
  }
  return [...timezones.values()];
};

const buildIcsCalendar = (events: IcsEvent[]): IcsCalendar => {
  const timezones = resolveEventTimezones(events);
  return {
    events,
    prodId: "-//Keeper//Keeper Calendar//EN",
    version: "2.0",
    ...(timezones.length > 0 && { timezones }),
  };
};

interface CalDAVEventResult {
  sourceEventUid: string;
}

const extractErrorMessage = (error: unknown, fallback: string): string => {
  if (error instanceof Error) {
    return error.message;
  }
  return fallback;
};

const createCalDAVEvent = async (
  credentials: CalDAVCredentials,
  input: EventInput,
): Promise<EventActionResult & Partial<CalDAVEventResult>> => {
  try {
    const client = await getClient(credentials);
    const uid = generateUid();
    const event = buildIcsEvent(uid, input);
    const icsString = generateIcsCalendar(buildIcsCalendar([event]));

    const response = await client.createCalendarObject({
      calendar: { url: ensureTrailingSlash(credentials.calendarUrl) },
      filename: `${uid}.ics`,
      iCalString: icsString,
    });
    await assertSuccessfulResponse(response, "create");

    return { success: true, sourceEventUid: uid };
  } catch (error) {
    return { success: false, error: extractErrorMessage(error, "CalDAV create failed.") };
  }
};

const buildUidFilter = (sourceEventUid: string) => [
  {
    "comp-filter": {
      _attributes: { name: "VCALENDAR" },
      "comp-filter": {
        _attributes: { name: "VEVENT" },
        "prop-filter": {
          _attributes: { name: "UID" },
          "text-match": {
            _attributes: { collation: "i;octet" },
            _text: sourceEventUid,
          },
        },
      },
    },
  },
];

// eslint-disable-next-line no-undefined -- convertIcsCalendar requires undefined as first arg for no schema
const parseIcsString = (icsString: string): IcsCalendar => convertIcsCalendar(undefined, icsString);

type DAVClient = Awaited<ReturnType<typeof createDAVClient>>;
type DAVResponseRow = Awaited<ReturnType<DAVClient["calendarQuery"]>>[number];

interface CalendarObject {
  url: string;
  data: string;
  etag?: string;
}

const CALENDAR_OBJECT_PROPS = {
  [`${DAVNamespaceShort.CALDAV}:calendar-data`]: {},
  [`${DAVNamespaceShort.DAV}:getetag`]: {},
};

const readCalendarData = (calendarData: unknown): string | null => {
  if (typeof calendarData === "string") {
    return calendarData;
  }
  if (typeof calendarData === "object" && calendarData !== null && "_cdata" in calendarData) {
    const { _cdata: data } = calendarData;
    if (typeof data === "string") {
      return data;
    }
  }
  return null;
};

const holdsEventUid = (data: string, sourceEventUid: string): boolean => {
  try {
    return (parseIcsString(data).events ?? []).some((event) => event.uid === sourceEventUid);
  } catch {
    return false;
  }
};

const toCalendarObject = (
  row: DAVResponseRow,
  collectionUrl: string,
  sourceEventUid: string,
): CalendarObject | null => {
  const data = readCalendarData(row.props?.calendarData);
  if (!row.href || data === null || !holdsEventUid(data, sourceEventUid)) {
    return null;
  }
  const etag = row.props?.getetag;
  return {
    data,
    url: new URL(row.href, collectionUrl).href,
    ...(typeof etag === "string" && { etag }),
  };
};

const findCalendarObject = (
  rows: DAVResponseRow[],
  collectionUrl: string,
  sourceEventUid: string,
): CalendarObject | null => {
  for (const row of rows) {
    const object = toCalendarObject(row, collectionUrl, sourceEventUid);
    if (object) {
      return object;
    }
  }
  return null;
};

const fetchCalendarObjectAtKeeperUrl = async (
  client: DAVClient,
  collectionUrl: string,
  sourceEventUid: string,
): Promise<CalendarObject | null> => {
  const objectUrl = new URL(`${sourceEventUid}.ics`, collectionUrl);
  try {
    const rows = await client.calendarMultiGet({
      depth: "1",
      objectUrls: [objectUrl.pathname],
      props: CALENDAR_OBJECT_PROPS,
      url: collectionUrl,
    });
    return findCalendarObject(rows, collectionUrl, sourceEventUid);
  } catch {
    return null;
  }
};

const queryCalendarObjectByUid = async (
  client: DAVClient,
  collectionUrl: string,
  sourceEventUid: string,
): Promise<CalendarObject | null> => {
  const rows = await client.calendarQuery({
    depth: "1",
    filters: buildUidFilter(sourceEventUid),
    props: CALENDAR_OBJECT_PROPS,
    url: collectionUrl,
  });
  return findCalendarObject(rows, collectionUrl, sourceEventUid);
};

const fetchCalendarObject = async (
  client: DAVClient,
  calendarUrl: string,
  sourceEventUid: string,
): Promise<CalendarObject | null> => {
  const collectionUrl = ensureTrailingSlash(calendarUrl);
  const keeperObject = await fetchCalendarObjectAtKeeperUrl(client, collectionUrl, sourceEventUid);
  if (keeperObject) {
    return keeperObject;
  }
  return queryCalendarObjectByUid(client, collectionUrl, sourceEventUid);
};

const resolveEventIsAllDay = (updates: EventUpdateInput, event: IcsEvent): boolean => {
  if (updates.isAllDay === true || updates.isAllDay === false) {
    return updates.isAllDay;
  }
  return event.start?.type === "DATE";
};

const resolveTransparency = (availability: string): "TRANSPARENT" | "OPAQUE" => {
  if (availability === "free") {
    return "TRANSPARENT";
  }
  return "OPAQUE";
};

const applyUpdatesToEvent = (event: IcsEvent, updates: EventUpdateInput): IcsEvent => {
  const updated = { ...event };

  // Preserve the event's existing timezone unless the update overrides it.
  const timezone = updates.startTimeZone ?? event.start?.local?.timezone;

  if ("title" in updates && typeof updates.title === "string") {
    updated.summary = updates.title;
  }
  if ("description" in updates) {
    updated.description = updates.description;
  }
  if ("location" in updates) {
    updated.location = updates.location;
  }
  const isAllDay = resolveEventIsAllDay(updates, event);
  if (typeof updates.startTime === "string" && typeof updates.endTime === "string") {
    const range = resolveRepresentableIsoRange({
      endTime: updates.endTime,
      isAllDay,
      startTime: updates.startTime,
    });
    updated.start = buildZonedIcsDate(new Date(range.startTime), timezone, isAllDay);
    updated.end = buildZonedIcsDate(new Date(range.endTime), timezone, isAllDay);
  } else if (typeof updates.startTime === "string") {
    updated.start = buildZonedIcsDate(new Date(updates.startTime), timezone, isAllDay);
  } else if (typeof updates.endTime === "string") {
    updated.end = buildZonedIcsDate(new Date(updates.endTime), timezone, isAllDay);
  }
  if ("availability" in updates && typeof updates.availability === "string") {
    updated.timeTransparent = resolveTransparency(updates.availability);
  }

  updated.stamp = { date: new Date() };

  return updated;
};

const updateCalDAVEvent = async (
  credentials: CalDAVCredentials,
  sourceEventUid: string,
  updates: EventUpdateInput,
): Promise<EventActionResult> => {
  try {
    const client = await getClient(credentials);
    const existing = await fetchCalendarObject(client, credentials.calendarUrl, sourceEventUid);

    if (!existing) {
      return { success: false, error: "Event not found on CalDAV server." };
    }

    const calendar = parseIcsString(existing.data);
    const [event] = calendar.events ?? [];

    if (!event) {
      return { success: false, error: "Could not parse event from CalDAV server." };
    }

    const updatedEvent = applyUpdatesToEvent(event, updates);
    const updatedCalendar = buildIcsCalendar([updatedEvent]);
    const icsString = generateIcsCalendar(updatedCalendar);

    const response = await client.updateCalendarObject({
      calendarObject: {
        url: existing.url,
        data: icsString,
        etag: existing.etag,
      },
    });
    await assertSuccessfulResponse(response, "update");

    return { success: true };
  } catch (error) {
    return { success: false, error: extractErrorMessage(error, "CalDAV update failed.") };
  }
};

const deleteCalDAVEvent = async (
  credentials: CalDAVCredentials,
  sourceEventUid: string,
): Promise<EventActionResult> => {
  try {
    const client = await getClient(credentials);
    const existing = await fetchCalendarObject(client, credentials.calendarUrl, sourceEventUid);

    if (!existing) {
      return { success: false, error: "Event not found on CalDAV server." };
    }

    const response = await client.deleteCalendarObject({
      calendarObject: { url: existing.url, etag: existing.etag },
    });
    await assertSuccessfulResponse(response, "delete");

    return { success: true };
  } catch (error) {
    return { success: false, error: extractErrorMessage(error, "CalDAV delete failed.") };
  }
};

const PARTSTAT_MAP: Record<RsvpStatus, "ACCEPTED" | "DECLINED" | "TENTATIVE"> = {
  accepted: "ACCEPTED",
  declined: "DECLINED",
  tentative: "TENTATIVE",
};

const updateRsvpAttendee = (
  event: IcsEvent,
  partstat: "ACCEPTED" | "DECLINED" | "TENTATIVE",
  userEmail: string,
): IcsEvent => {
  const normalizedEmail = userEmail.toLowerCase();
  const attendees = event.attendees ?? [];
  let foundAttendee = false;
  const updatedAttendees = attendees.map((attendee) => {
    if (attendee.email.toLowerCase() === normalizedEmail) {
      foundAttendee = true;
      return { ...attendee, partstat };
    }
    return attendee;
  });
  if (!foundAttendee) {
    updatedAttendees.push({ email: userEmail, partstat });
  }
  return { ...event, attendees: updatedAttendees, stamp: { date: new Date() } };
};

type IcalComponent = ReturnType<typeof ICAL.Component.fromString>;

const findIcalEventComponent = (
  calendar: IcalComponent,
  selectedEvent: IcsEvent,
): IcalComponent | undefined => calendar.getAllSubcomponents("vevent").find((component) => {
  const event = new ICAL.Event(component);
  if (event.uid !== selectedEvent.uid) {
    return false;
  }
  if (!selectedEvent.recurrenceId) {
    return !event.isRecurrenceException();
  }
  if (!event.isRecurrenceException()) {
    return false;
  }
  const selectedRecurrence = selectedEvent.recurrenceId.value;
  if (event.recurrenceId.isDate || selectedRecurrence.type === "DATE") {
    return event.recurrenceId.isDate
      && selectedRecurrence.type === "DATE"
      && event.recurrenceId.year === selectedRecurrence.date.getUTCFullYear()
      && event.recurrenceId.month === selectedRecurrence.date.getUTCMonth() + 1
      && event.recurrenceId.day === selectedRecurrence.date.getUTCDate();
  }
  return event.recurrenceId.toUnixTime() * 1000 === selectedRecurrence.date.getTime();
});

const updateIcalRsvpAttendee = (
  event: IcalComponent,
  partstat: "ACCEPTED" | "DECLINED" | "TENTATIVE",
  userEmail: string,
): void => {
  const normalizedEmail = userEmail.toLowerCase();
  const attendee = event.getAllProperties("attendee").find((candidate) => {
    const value = candidate.getFirstValue();
    return String(value).replace(/^mailto:/iu, "").toLowerCase() === normalizedEmail;
  });
  if (attendee) {
    attendee.setParameter("partstat", partstat);
  } else {
    const addedAttendee = event.addPropertyWithValue("attendee", `mailto:${userEmail}`);
    addedAttendee.setParameter("partstat", partstat);
  }
  event.updatePropertyWithValue("dtstamp", ICAL.Time.fromJSDate(new Date(), true));
};

const createRsvpOccurrenceOverride = (
  calendar: IcsCalendar,
  master: IcsEvent,
  occurrenceStart: Date,
  partstat: "ACCEPTED" | "DECLINED" | "TENTATIVE",
  userEmail: string,
): IcsEvent | null => {
  const parsedMaster = parseIcsEvents(calendar, { includeKeeperEvents: true }).find(
    (event) => event.uid === master.uid && event.recurrenceRule && !event.recurrenceId,
  );
  if (!parsedMaster?.recurrenceRule) {
    return null;
  }
  const materializationInput: SyncableEvent = {
    availability: parsedMaster.availability,
    calendarId: "caldav-rsvp",
    calendarName: "CalDAV RSVP",
    calendarUrl: null,
    description: parsedMaster.description,
    endTime: parsedMaster.endTime,
    exceptionDates: parsedMaster.exceptionDates?.map((date) => date.date),
    id: "caldav-rsvp-master",
    isAllDay: parsedMaster.isAllDay,
    location: parsedMaster.location,
    recurrenceDuration: parsedMaster.recurrenceDuration,
    recurrenceRule: parsedMaster.recurrenceRule,
    sourceEventUid: parsedMaster.uid,
    startTime: parsedMaster.startTime,
    startTimeZone: parsedMaster.startTimeZone,
    summary: parsedMaster.title ?? "",
  };
  const [occurrence] = materializeRecurrenceEvents([materializationInput], {
    start: occurrenceStart,
    end: new Date(occurrenceStart.getTime() + 1),
  });
  if (!occurrence || occurrence.startTime.getTime() !== occurrenceStart.getTime()) {
    return null;
  }
  const {
    duration: _duration,
    end: _end,
    exceptionDates: _exceptionDates,
    recurrenceId: _recurrenceId,
    recurrenceRule: _recurrenceRule,
    ...eventBase
  } = master;
  const isAllDay = parsedMaster.isAllDay ?? false;
  return updateRsvpAttendee({
    ...eventBase,
    end: buildZonedIcsDate(occurrence.endTime, parsedMaster.startTimeZone, isAllDay),
    recurrenceId: {
      value: buildZonedIcsDate(occurrenceStart, parsedMaster.startTimeZone, isAllDay),
    },
    start: buildZonedIcsDate(occurrence.startTime, parsedMaster.startTimeZone, isAllDay),
  }, partstat, userEmail);
};

const rsvpCalDAVEvent = async (
  credentials: CalDAVCredentials,
  sourceEventUid: string,
  occurrenceStart: Date | null,
  status: RsvpStatus,
  userEmail: string,
): Promise<EventActionResult> => {
  try {
    const client = await getClient(credentials);
    const existing = await fetchCalendarObject(client, credentials.calendarUrl, sourceEventUid);

    if (!existing) {
      return { success: false, error: "Event not found on CalDAV server." };
    }

    const calendar = parseIcsString(existing.data);
    const icalCalendar = ICAL.Component.fromString(existing.data);
    const events = calendar.events ?? [];
    const master = events.find(
      (event) => event.uid === sourceEventUid && !event.recurrenceId,
    );
    const existingOverride = occurrenceStart && events.find(
      (event) => event.uid === sourceEventUid
        && event.recurrenceId?.value.date.getTime() === occurrenceStart.getTime(),
    );
    const event = existingOverride ?? master;
    if (!event) {
      return { success: false, error: "Could not parse event from CalDAV server." };
    }
    const icalEvent = findIcalEventComponent(icalCalendar, event);
    if (!icalEvent) {
      return { success: false, error: "Could not parse event from CalDAV server." };
    }

    const partstat = PARTSTAT_MAP[status];
    if (occurrenceStart && !existingOverride) {
      const generatedOverride = createRsvpOccurrenceOverride(
        calendar,
        event,
        occurrenceStart,
        partstat,
        userEmail,
      );
      if (!generatedOverride) {
        return { success: false, error: "Recurring occurrence not found on CalDAV server." };
      }
      icalCalendar.addSubcomponent(ICAL.Component.fromString(generateIcsEvent(generatedOverride)));
    } else {
      updateIcalRsvpAttendee(icalEvent, partstat, userEmail);
    }
    const icsString = icalCalendar.toString();

    const response = await client.updateCalendarObject({
      calendarObject: {
        url: existing.url,
        data: icsString,
        etag: existing.etag,
      },
    });
    await assertSuccessfulResponse(response, "update");

    return { success: true };
  } catch (error) {
    return { success: false, error: extractErrorMessage(error, "CalDAV RSVP failed.") };
  }
};

const getPendingCalDAVInvites = async (
  credentials: CalDAVCredentials,
  from: string,
  to: string,
  userEmail: string,
): Promise<{
  sourceEventUid: string;
  title: string | null;
  description: string | null;
  location: string | null;
  startTime: string;
  endTime: string;
  isAllDay: boolean;
  organizer: string | null;
}[]> => {
  try {
    const client = await getClient(credentials);
    const objects = await client.fetchCalendarObjects({
      calendar: { url: credentials.calendarUrl },
      timeRange: { start: from, end: to },
    });

    const pendingEvents: {
      sourceEventUid: string;
      title: string | null;
      description: string | null;
      location: string | null;
      startTime: string;
      endTime: string;
      isAllDay: boolean;
      organizer: string | null;
    }[] = [];

    const normalizedEmail = userEmail.toLowerCase();

    for (const object of objects) {
      if (!object.data) {
        continue;
      }

      const calendar = parseIcsString(object.data);
      const [event] = calendar.events ?? [];

      if (!event) {
        continue;
      }

      const attendees = event.attendees ?? [];
      const userAttendee = attendees.find(
        (attendee) => attendee.email.toLowerCase() === normalizedEmail,
      );

      if (!userAttendee) {
        continue;
      }

      if (userAttendee.partstat !== "NEEDS-ACTION") {
        continue;
      }

      const isAllDay = event.start?.type === "DATE";
      const organizerEmail = event.organizer?.email ?? null;
      const endTime = event.end?.date?.toISOString() ?? event.start.date.toISOString();

      pendingEvents.push({
        sourceEventUid: event.uid,
        title: event.summary ?? null,
        description: event.description ?? null,
        location: event.location ?? null,
        startTime: event.start.date.toISOString(),
        endTime,
        isAllDay,
        organizer: organizerEmail,
      });
    }

    return pendingEvents;
  } catch {
    return [];
  }
};

export { createCalDAVEvent, updateCalDAVEvent, deleteCalDAVEvent, rsvpCalDAVEvent, getPendingCalDAVInvites };
