import ICAL from "ical.js";
import { generateIcsCalendar } from "ts-ics";
import type { SourceEvent } from "@keeper.sh/calendar";
import { parseCalDAVSourceEvents } from "@keeper.sh/calendar/caldav";
import { buildVtimezone } from "@keeper.sh/calendar/ics";
import type { EventUpdateInput } from "@/types";
import {
  addDateProperty,
  readDateForm,
  readDateInstant,
  readFormTimeZone,
  replaceDateProperty,
} from "./ics-date-property";
import type { IcalComponent, IcsDateForm, SeriesZone } from "./ics-date-property";
import { SeriesEditError } from "./series-edit-error";
import { isRecurringSourceEvent } from "./series-instances";
import type { OccurrenceTimes, RecurringSourceEvent } from "./series-instances";
import type { RecurrenceRule } from "./shift-recurrence-rule";

interface SeriesOverride {
  component: IcalComponent;
  event: SourceEvent | null;
  slot: Date;
}

interface SeriesMaster {
  component: IcalComponent;
  event: RecurringSourceEvent;
  startForm: IcsDateForm;
}

interface SeriesDocument {
  calendar: IcalComponent;
  calendarTimeZone?: string;
  master: SeriesMaster | null;
  overrides: SeriesOverride[];
  uid: string;
  zone: SeriesZone;
}

interface DetailUpdate {
  property: string;
  value: string;
}

const RECURRENCE_PROPERTIES = ["rrule", "exrule", "rdate", "exdate"];
const STALE_LOCATION_PROPERTY = "x-apple-structured-location";

const listEventComponents = (calendar: IcalComponent, uid: string): IcalComponent[] =>
  calendar.getAllSubcomponents("vevent").filter(
    (component) => String(component.getFirstPropertyValue("uid")) === uid,
  );

const requireProperty = (component: IcalComponent, name: string) => {
  const property = component.getFirstProperty(name);
  if (!property) {
    throw new TypeError(`The event has no ${name.toUpperCase()}`);
  }
  return property;
};

const cloneComponent = (component: IcalComponent): IcalComponent =>
  ICAL.Component.fromString(component.toString());

const readSeriesMaster = (
  component: IcalComponent | undefined,
  event: RecurringSourceEvent | undefined,
  zone: SeriesZone,
): SeriesMaster | null => {
  if (!component || !event) {
    return null;
  }
  return { component, event, startForm: readDateForm(requireProperty(component, "dtstart"), zone) };
};

const readSeriesZone = (
  component: IcalComponent | undefined,
  timeZone: string | undefined,
): SeriesZone => {
  const identifier = component?.getFirstProperty("dtstart")?.getFirstParameter("tzid");
  return { ...(identifier && { identifier }), ...(timeZone && { timeZone }) };
};

const readSeriesDocument = (
  ics: string,
  uid: string,
  calendarTimeZone: string | undefined,
): SeriesDocument => {
  const calendar = ICAL.Component.fromString(ics);
  const events = parseCalDAVSourceEvents(ics, { calendarTimeZone })
    .filter((event) => event.uid === uid);
  const components = listEventComponents(calendar, uid);
  const masterEvent = events.find((event) => isRecurringSourceEvent(event));
  const masterComponent = components.find(
    (component) => component.hasProperty("rrule") && !component.hasProperty("recurrence-id"),
  );
  const zone = readSeriesZone(masterComponent, masterEvent?.startTimeZone ?? calendarTimeZone);
  const overrides = components
    .filter((component) => component.hasProperty("recurrence-id"))
    .map((component) => {
      const slot = readDateInstant(requireProperty(component, "recurrence-id"), zone);
      const event = events.find(
        (candidate) => candidate.recurrenceId?.getTime() === slot.getTime(),
      );
      return { component, event: event ?? null, slot };
    });

  return {
    calendar,
    ...(calendarTimeZone && { calendarTimeZone }),
    master: readSeriesMaster(masterComponent, masterEvent, zone),
    overrides,
    uid,
    zone,
  };
};

const rereadSeriesDocument = (document: SeriesDocument, uid = document.uid): SeriesDocument =>
  readSeriesDocument(document.calendar.toString(), uid, document.calendarTimeZone);

const requireMaster = (document: SeriesDocument): SeriesMaster => {
  if (!document.master) {
    throw new SeriesEditError(
      "Only single occurrences of this series are on the calendar, so only one occurrence can be changed at a time.",
    );
  }
  return document.master;
};

const readRecurrenceRule = (master: SeriesMaster): RecurrenceRule => {
  const rule = master.component.getFirstPropertyValue("rrule");
  if (rule instanceof ICAL.Recur) {
    return rule.clone();
  }
  throw new TypeError("The series has no readable RRULE");
};

const writeRecurrenceRule = (component: IcalComponent, rule: RecurrenceRule): void => {
  component.updatePropertyWithValue("rrule", rule);
};

const listExcludedSlots = (master: SeriesMaster): Date[] =>
  (master.event.exceptionDates ?? []).map(({ date }) => date);

const writeExcludedSlots = (component: IcalComponent, slots: Date[], form: IcsDateForm): void => {
  component.removeAllProperties("exdate");
  for (const slot of slots) {
    addDateProperty(component, "exdate", slot, form);
  }
};

const readEndForm = (component: IcalComponent, zone: SeriesZone): IcsDateForm => {
  const end = component.getFirstProperty("dtend") ?? requireProperty(component, "dtstart");
  return readDateForm(end, zone);
};

const writeEventEnd = (component: IcalComponent, endTime: Date, form: IcsDateForm): void => {
  component.removeAllProperties("duration");
  replaceDateProperty(component, "dtend", endTime, form);
};

const markRevised = (component: IcalComponent, now: Date, options: { isRescheduled: boolean }): void => {
  const revisedAt = ICAL.Time.fromJSDate(now, true);
  component.updatePropertyWithValue("dtstamp", revisedAt);
  if (component.hasProperty("last-modified")) {
    component.updatePropertyWithValue("last-modified", revisedAt);
  }
  if (options.isRescheduled) {
    const sequence = Number(component.getFirstPropertyValue("sequence") ?? 0);
    component.updatePropertyWithValue("sequence", sequence + 1);
  }
};

const createOverride = (
  document: SeriesDocument,
  master: SeriesMaster,
  occurrence: OccurrenceTimes,
): SeriesOverride => {
  const component = cloneComponent(master.component);
  for (const property of RECURRENCE_PROPERTIES) {
    component.removeAllProperties(property);
  }
  replaceDateProperty(component, "recurrence-id", occurrence.startTime, master.startForm);
  replaceDateProperty(component, "dtstart", occurrence.startTime, master.startForm);
  if (component.hasProperty("dtend")) {
    writeEventEnd(component, occurrence.endTime, readEndForm(master.component, document.zone));
  }
  document.calendar.addSubcomponent(component);
  const { exceptionDates: _exceptionDates, recurrenceRule: _recurrenceRule, ...event } = master.event;
  return {
    component,
    event: { ...event, ...occurrence, recurrenceId: occurrence.startTime },
    slot: occurrence.startTime,
  };
};

const readAvailabilityValue = (availability: "busy" | "free"): string => {
  if (availability === "free") {
    return "TRANSPARENT";
  }
  return "OPAQUE";
};

const listDetailUpdates = (updates: EventUpdateInput): DetailUpdate[] => {
  const details: DetailUpdate[] = [];
  if (typeof updates.title === "string") {
    details.push({ property: "summary", value: updates.title });
  }
  if (typeof updates.description === "string") {
    details.push({ property: "description", value: updates.description });
  }
  if (typeof updates.location === "string") {
    details.push({ property: "location", value: updates.location });
  }
  if (updates.availability) {
    details.push({ property: "transp", value: readAvailabilityValue(updates.availability) });
  }
  return details;
};

const readDetail = (component: IcalComponent, property: string): string =>
  String(component.getFirstPropertyValue(property) ?? "");

const writeDetail = (component: IcalComponent, { property, value }: DetailUpdate): void => {
  if (readDetail(component, property) === value) {
    return;
  }
  component.removeAllProperties(property);
  if (property === "location") {
    component.removeAllProperties(STALE_LOCATION_PROPERTY);
  }
  if (value) {
    component.addPropertyWithValue(property, value);
  }
};

const ensureTimeZoneDefinition = (
  calendar: IcalComponent,
  form: IcsDateForm,
  reference: Date,
): void => {
  if (form.kind !== "zoned") {
    return;
  }
  const isDefined = calendar.getAllSubcomponents("vtimezone").some(
    (component) => String(component.getFirstPropertyValue("tzid")) === form.identifier,
  );
  const timeZone = buildVtimezone(readFormTimeZone(form), reference);
  if (isDefined || !timeZone) {
    return;
  }
  const generated = ICAL.Component.fromString(generateIcsCalendar({
    events: [],
    prodId: "-//Keeper//Keeper Calendar//EN",
    timezones: [timeZone],
    version: "2.0",
  }));
  const definition = generated.getFirstSubcomponent("vtimezone");
  if (definition) {
    calendar.addSubcomponent(cloneComponent(definition));
  }
};

export {
  createOverride,
  ensureTimeZoneDefinition,
  listDetailUpdates,
  listEventComponents,
  listExcludedSlots,
  markRevised,
  readDetail,
  readEndForm,
  readRecurrenceRule,
  readSeriesDocument,
  requireMaster,
  rereadSeriesDocument,
  writeDetail,
  writeEventEnd,
  writeExcludedSlots,
  writeRecurrenceRule,
};
export type { DetailUpdate, SeriesDocument, SeriesMaster, SeriesOverride };
