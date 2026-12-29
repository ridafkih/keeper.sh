import { generateIcsCalendar } from "ts-ics";
import {
  applyCalendarTimeZoneToFloatingEventDates,
  buildVtimezone,
  buildZonedIcsDate,
  normalizeTimezone,
  parseIcsCalendar,
  parseIcsEventsWithDiagnostics,
} from "../../../ics";
import type {
  GenerateNonStandardValues,
  IcsCalendar,
  IcsEvent,
  IcsExceptionDates,
  IcsRecurrenceRule,
  IcsTimezone,
  Line,
} from "ts-ics";
import type { MaterializedSyncableEvent, SyncableEvent } from "../../../core/types";
import { isKeeperEvent } from "../../../core/events/identity";
import {
  CONFERENCE_STAND_IN,
  restoreConferenceProperties,
} from "../../../ics/utils/conference-property";
import { resolveIsAllDayEvent } from "../../../core/events/all-day";
import {
  assertNoUnsupportedRecurrenceDates,
  resolveRecurrenceTimeZones,
} from "../../../ics/utils/validate-recurrence-input";
import { readDeclaredTimeZoneOffsets } from "../../../ics/utils/resolve-timezone-identifier";
import type { UnsupportedRecurrenceEvent } from "../../../ics/utils/validate-recurrence-input";

const normalizeIcsText = (value: string | undefined): string | undefined =>
  value?.replaceAll(/\r\n?/g, "\n");

/*
 * A TZID-qualified DTSTART is only interpretable against a VTIMEZONE. Omitting
 * it leaves every reader guessing the offset, and Keeper reads its own writes
 * back: the guess lands on the wrong side of a DST transition, the event looks
 * changed, and the destination is replaced on every run forever.
 */
const resolveEventTimezones = (
  event: MaterializedSyncableEvent,
  isAllDay: boolean,
): IcsTimezone[] => {
  if (isAllDay) {
    return [];
  }
  const timezone = buildVtimezone(event.startTimeZone, event.startTime);
  if (!timezone) {
    return [];
  }
  return [timezone];
};

type MirroredAvailability = "busy" | "free";

const toMirroredAvailability = (
  availability: MaterializedSyncableEvent["availability"],
): MirroredAvailability => {
  if (availability === "free") {
    return "free";
  }
  return "busy";
};

const TIME_TRANSPARENCY: Record<MirroredAvailability, NonNullable<IcsEvent["timeTransparent"]>> = {
  busy: "OPAQUE",
  free: "TRANSPARENT",
};

interface WrittenNonStandardValues {
  conference?: string;
}

/** The join link as a property a client can act on without reading the description. */
const generateConferenceLine = (link: string | undefined): Line | undefined => {
  if (!link) {
    return;
  }
  return { options: { FEATURE: "VIDEO", VALUE: "URI" }, value: link };
};

const WRITTEN_NON_STANDARD_VALUES: GenerateNonStandardValues<WrittenNonStandardValues> = {
  conference: { generate: generateConferenceLine, name: CONFERENCE_STAND_IN },
};

const eventToICalString = (event: MaterializedSyncableEvent, uid: string): string => {
  const isAllDay = resolveIsAllDayEvent(event);
  const timezones = resolveEventTimezones(event, isAllDay);
  const icsEvent: IcsEvent<WrittenNonStandardValues> = {
    description: normalizeIcsText(event.description),
    end: buildZonedIcsDate(event.endTime, event.startTimeZone, isAllDay),
    location: normalizeIcsText(event.location),
    stamp: { date: new Date() },
    start: buildZonedIcsDate(event.startTime, event.startTimeZone, isAllDay),
    summary: event.summary.replaceAll(/\r\n?/g, "\n"),
    timeTransparent: TIME_TRANSPARENCY[toMirroredAvailability(event.availability)],
    ...(event.isPrivate && { class: "PRIVATE" }),
    ...(event.meetingLink && { nonStandard: { conference: event.meetingLink } }),
    uid,
  };

  const calendar: IcsCalendar<WrittenNonStandardValues> = {
    events: [icsEvent],
    prodId: "-//Keeper//Keeper Calendar//EN",
    version: "2.0",
    ...(timezones.length > 0 && { timezones }),
  };

  return restoreConferenceProperties(
    generateIcsCalendar(calendar, { nonStandard: WRITTEN_NON_STANDARD_VALUES }),
  );
};

interface ParsedCalendarEvent {
  availability?: SyncableEvent["availability"];
  deleteId: string;
  endTime: Date;
  isKeeperEvent: boolean;
  isAllDay?: boolean;
  startTime: Date;
  uid: string;
  title?: string;
  description?: string;
  location?: string;
  meetingLink?: string;
  startTimeZone?: string;
  recurrenceRule?: IcsRecurrenceRule;
  recurrenceDuration?: SyncableEvent["recurrenceDuration"];
  exceptionDates?: IcsExceptionDates;
  recurrenceId?: Date;
}

interface ParseICalCalendarsOptions {
  rejectUnsupportedRecurrenceDates?: boolean;
  calendarTimeZone?: string;
}

interface ParsedCalendarResources {
  events: ParsedCalendarEvent[];
  /** VEVENTs in a readable resource that `skippedResourceCount` cannot see. */
  unrepresentableEventCount: number;
  skippedResourceCount: number;
  skippedResourceReasons: string[];
  /** UIDs still legible in resources that could not be parsed. */
  unreadableEventUids: string[];
  /** Unparsable resources with no legible UID to stand in for them. */
  unidentifiedResourceCount: number;
  /**
   * Withheld from ingestion, yet kept in `events` so a snapshot diff does not
   * read them as deleted.
   */
  unsupportedEvents: UnsupportedRecurrenceEvent[];
}

class CalDAVUnreadableResourceError extends Error {
  readonly skippedResourceCount: number;
  readonly skippedResourceReasons: string[];

  constructor(resources: Pick<
    ParsedCalendarResources,
    "skippedResourceCount" | "skippedResourceReasons"
  >) {
    super(
      `${resources.skippedResourceCount} CalDAV resource(s) could not be read: ${resources.skippedResourceReasons.join("; ")}`,
    );
    this.name = "CalDAVUnreadableResourceError";
    this.skippedResourceCount = resources.skippedResourceCount;
    this.skippedResourceReasons = resources.skippedResourceReasons;
  }
}

/*
 * For callers with no wide event to report a partial read on: returning the
 * series quietly would sync it at a stale time.
 */
const assertAllEventsSupported = (
  resources: Pick<ParsedCalendarResources, "unsupportedEvents">,
): void => {
  if (resources.unsupportedEvents.length === 0) {
    return;
  }
  throw new RangeError(
    resources.unsupportedEvents.map(({ reason }) => reason).join("; "),
  );
};

/*
 * Skipping is only safe where a missing event means "stale", never where it
 * means "absent". The destination reconciler re-creates any Keeper event it
 * cannot see remotely, so an unreadable Keeper resource would be duplicated on
 * every run instead of repaired.
 */
const assertAllResourcesRead = (resources: ParsedCalendarResources): void => {
  if (resources.skippedResourceCount > 0) {
    throw new CalDAVUnreadableResourceError(resources);
  }
};

/*
 * A source pull diffs its stored events against what it read, so an unreadable
 * resource is only safe to step past when its UID is known: those events are
 * held as they were, and everything readable next to them still syncs.
 */
const assertUnreadableResourcesIdentified = (resources: ParsedCalendarResources): void => {
  if (resources.unidentifiedResourceCount > 0) {
    throw new CalDAVUnreadableResourceError(resources);
  }
};

const parseCalendarResource = (
  icsString: string,
  options: ParseICalCalendarsOptions,
): IcsCalendar => {
  if (options.rejectUnsupportedRecurrenceDates !== false) {
    assertNoUnsupportedRecurrenceDates(icsString);
  }
  const initialCalendar = parseIcsCalendar({ icsString });
  const normalizedIcs = applyCalendarTimeZoneToFloatingEventDates(
    icsString,
    normalizeTimezone(initialCalendar.nonStandard?.wrTimezone) ?? options.calendarTimeZone,
  );
  if (normalizedIcs === icsString) {
    return initialCalendar;
  }
  return parseIcsCalendar({ icsString: normalizedIcs });
};

const FOLDED_LINE_BREAK = /\r?\n[ \t]/gu;
const UID_PROPERTY = /^UID(?:;[^:\r\n]*)?:(?<uid>[^\r\n]*)$/gimu;

const readCalendarObjectUids = (icsString: string): string[] =>
  [...icsString.replaceAll(FOLDED_LINE_BREAK, "").matchAll(UID_PROPERTY)]
    .map((match) => match.groups?.["uid"]?.trim() ?? "")
    .filter((uid) => uid.length > 0);

const toResourceFailure = (error: unknown): Error => {
  if (error instanceof Error) {
    return error;
  }
  return new Error(String(error));
};

const parseICalCalendarsToRemoteEvents = (
  icsStrings: string[],
  options: ParseICalCalendarsOptions = {},
): ParsedCalendarResources => {
  const calendars: IcsCalendar[] = [];
  const readableIcsStrings: string[] = [];
  const failures: Error[] = [];
  const unreadableUidLists: string[][] = [];
  for (const icsString of icsStrings) {
    try {
      calendars.push(parseCalendarResource(icsString, options));
      readableIcsStrings.push(icsString);
    } catch (error) {
      failures.push(toResourceFailure(error));
      unreadableUidLists.push(readCalendarObjectUids(icsString));
    }
  }
  const skippedResourceReasons = failures.map(({ message }) => message);
  const unreadableEventUids = [...new Set(unreadableUidLists.flat())];
  const unidentifiedResourceCount = unreadableUidLists.filter((uids) => uids.length === 0).length;
  const [firstCalendar] = calendars;
  if (!firstCalendar) {
    /*
     * An empty result is authoritative downstream: ingestion would read it as
     * "the collection has no events" and delete the stored state. Only report
     * that when the collection really was empty, never when every resource in
     * it failed to parse.
     */
    if (failures.length > 0) {
      throw new CalDAVUnreadableResourceError({
        skippedResourceCount: failures.length,
        skippedResourceReasons,
      });
    }
    return {
      events: [],
      skippedResourceCount: 0,
      skippedResourceReasons,
      unidentifiedResourceCount: 0,
      unreadableEventUids: [],
      unrepresentableEventCount: 0,
      unsupportedEvents: [],
    };
  }
  const calendar = {
    ...firstCalendar,
    events: calendars.flatMap((entry) => entry.events ?? []),
  };
  const parsed = parseIcsEventsWithDiagnostics(calendar, { includeKeeperEvents: true });
  const recurrenceTimeZones = resolveRecurrenceTimeZones(
    parsed.events,
    new Map(readableIcsStrings.flatMap((icsString) => [...readDeclaredTimeZoneOffsets(icsString)])),
  );
  const unsupportedUids = new Set(recurrenceTimeZones.unsupportedUids);
  const unsupportedEvents = [
    ...parsed.unsupportedEvents,
    ...parsed.events
      .filter((event) => unsupportedUids.has(event.uid))
      .map((event) => ({
        reason: `Unsupported calendar timezone: ${event.startTimeZone ?? ""}`,
        uid: event.uid,
      })),
  ];
  const events = recurrenceTimeZones.events.map((event) => ({
    availability: event.availability ?? "busy",
    deleteId: event.uid,
    description: event.description,
    endTime: event.endTime,
    exceptionDates: event.exceptionDates,
    recurrenceId: event.recurrenceId,
    isKeeperEvent: isKeeperEvent(event.uid),
    isAllDay: event.isAllDay,
    location: event.location,
    meetingLink: event.meetingLink,
    recurrenceDuration: event.recurrenceDuration,
    recurrenceRule: event.recurrenceRule,
    startTime: event.startTime,
    startTimeZone: event.startTimeZone,
    title: event.title,
    uid: event.uid,
  }));
  return {
    events,
    skippedResourceCount: skippedResourceReasons.length,
    skippedResourceReasons,
    unidentifiedResourceCount,
    unreadableEventUids,
    unrepresentableEventCount: parsed.unrepresentableCount,
    unsupportedEvents,
  };
};

const parseICalToRemoteEvents = (
  icsString: string,
  options: ParseICalCalendarsOptions = {},
): ParsedCalendarEvent[] => {
  const resources = parseICalCalendarsToRemoteEvents([icsString], options);
  assertAllEventsSupported(resources);
  return resources.events;
};

const parseICalToRemoteEvent = (icsString: string): ParsedCalendarEvent | null => {
  const [event] = parseICalToRemoteEvents(icsString);
  return event ?? null;
};

export {
  assertAllEventsSupported,
  assertAllResourcesRead,
  assertUnreadableResourcesIdentified,
  CalDAVUnreadableResourceError,
  eventToICalString,
  parseICalCalendarsToRemoteEvents,
  parseICalToRemoteEvent,
  parseICalToRemoteEvents,
  readCalendarObjectUids,
  toMirroredAvailability,
};
export type { ParsedCalendarEvent, ParseICalCalendarsOptions, ParsedCalendarResources };
