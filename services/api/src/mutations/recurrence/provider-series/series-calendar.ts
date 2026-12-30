import ICAL from "ical.js";
import { canonicalizeTimeZone } from "@keeper.sh/calendar/ics";
import {
  addDateProperty,
  readDateForm,
  readDateInstant,
  readFormTimeZone,
} from "../ics-date-property";
import type { IcalComponent, IcsDateForm, SeriesZone } from "../ics-date-property";
import {
  ensureTimeZoneDefinition,
  listExcludedSlots,
  readDetail,
  readSeriesDocument,
  requireMaster,
} from "../series-document";
import { listSeriesSlots } from "../series-instances";
import type { EventMoment, EventState, ProviderSeries, SeriesOccurrence, SeriesRecurrence } from "./types";

interface DesiredOccurrence {
  slot: Date;
  sourceId: string | null;
  state: EventState;
}

interface DesiredSeries {
  occurrences: DesiredOccurrence[];
  recurrence: SeriesRecurrence;
  state: EventState;
}

const UTC_ZONE = "UTC";
const SOURCE_ID_PROPERTY = "x-keeper-source-id";
const SERIES_ACCOUNT_EMAIL = "account@keeper.invalid";
const OTHER_ORGANIZER_EMAIL = "organizer@keeper.invalid";

const toDateForm = ({ timeZone }: EventMoment, isAllDay: boolean): IcsDateForm => {
  if (isAllDay) {
    return { kind: "date" };
  }
  if (canonicalizeTimeZone(timeZone) === UTC_ZONE) {
    return { kind: "utc" };
  }
  return { identifier: timeZone, kind: "zoned", timeZone };
};

const readTransparency = (isFree: boolean): string => {
  if (isFree) {
    return "TRANSPARENT";
  }
  return "OPAQUE";
};

const addText = (component: IcalComponent, property: string, value: string): void => {
  if (value) {
    component.addPropertyWithValue(property, value.replaceAll("\r\n", "\n"));
  }
};

const createEventComponent = (
  calendar: IcalComponent,
  uid: string,
  state: EventState,
): IcalComponent => {
  const component = new ICAL.Component("vevent");
  component.addPropertyWithValue("uid", uid);
  component.addPropertyWithValue("dtstamp", ICAL.Time.fromJSDate(new Date(0), true));
  addDateProperty(component, "dtstart", state.start.instant, toDateForm(state.start, state.isAllDay));
  addDateProperty(component, "dtend", state.end.instant, toDateForm(state.end, state.isAllDay));
  addText(component, "summary", state.title);
  addText(component, "description", state.description);
  addText(component, "location", state.location);
  component.addPropertyWithValue("transp", readTransparency(state.isFree));
  calendar.addSubcomponent(component);
  for (const moment of [state.start, state.end]) {
    ensureTimeZoneDefinition(calendar, toDateForm(moment, state.isAllDay), moment.instant);
  }
  return component;
};

const addException = (
  calendar: IcalComponent,
  uid: string,
  series: ProviderSeries,
  { id, slot, state }: SeriesOccurrence,
): void => {
  const component = createEventComponent(calendar, uid, state);
  addDateProperty(
    component,
    "recurrence-id",
    slot,
    toDateForm(series.state.start, series.state.isAllDay),
  );
  component.addPropertyWithValue(SOURCE_ID_PROPERTY, id);
};

const buildSeriesCalendar = (uid: string, series: ProviderSeries): string => {
  const calendar = new ICAL.Component("vcalendar");
  calendar.addPropertyWithValue("version", "2.0");
  calendar.addPropertyWithValue("prodid", "-//Keeper//Keeper Calendar//EN");
  const master = createEventComponent(calendar, uid, series.state);
  for (const line of series.recurrenceLines) {
    master.addProperty(ICAL.Property.fromString(line));
  }
  const startForm = toDateForm(series.state.start, series.state.isAllDay);
  for (const slot of series.cancelledSlots) {
    addDateProperty(master, "exdate", slot, startForm);
  }
  if (series.isOrganizedBySomeoneElse) {
    master.addPropertyWithValue("organizer", `mailto:${OTHER_ORGANIZER_EMAIL}`);
    master.addPropertyWithValue("attendee", `mailto:${SERIES_ACCOUNT_EMAIL}`);
  }
  for (const exception of series.exceptions) {
    addException(calendar, uid, series, exception);
  }
  return calendar.toString();
};

const readMoment = (component: IcalComponent, name: string, zone: SeriesZone): EventMoment => {
  const property = component.getFirstProperty(name);
  if (!property) {
    throw new TypeError(`The planned event has no ${name.toUpperCase()}`);
  }
  return {
    instant: readDateInstant(property, zone),
    timeZone: readFormTimeZone(readDateForm(property, zone)) ?? UTC_ZONE,
  };
};

const readState = (component: IcalComponent, zone: SeriesZone): EventState => {
  const start = component.getFirstProperty("dtstart");
  return {
    description: readDetail(component, "description"),
    end: readMoment(component, "dtend", zone),
    isAllDay: Boolean(start && readDateForm(start, zone).kind === "date"),
    isFree: readDetail(component, "transp") === "TRANSPARENT",
    location: readDetail(component, "location"),
    start: readMoment(component, "dtstart", zone),
    title: readDetail(component, "summary"),
  };
};

const readSourceId = (component: IcalComponent): string | null => {
  const id = component.getFirstPropertyValue(SOURCE_ID_PROPERTY);
  if (id === null) {
    return null;
  }
  return String(id);
};

const readDesiredSeries = (ics: string, uid: string): DesiredSeries => {
  const document = readSeriesDocument(ics, uid, globalThis.undefined);
  const master = requireMaster(document);
  const { component, event } = master;
  const rule = component.getFirstProperty("rrule")?.toICALString() ?? "";
  const { until } = event.recurrenceRule;
  let slotsThroughEnd: Date[] = [];
  if (until) {
    slotsThroughEnd = listSeriesSlots(event, until.date);
  }
  return {
    occurrences: document.overrides.map((override) => ({
      slot: override.slot,
      sourceId: readSourceId(override.component),
      state: readState(override.component, document.zone),
    })),
    recurrence: {
      excludedSlots: listExcludedSlots(master),
      lines: [rule, ...component.getAllProperties("exdate").map((property) => property.toICALString())],
      rule,
      slotsThroughEnd,
    },
    state: readState(component, document.zone),
  };
};

const listPatternSlots = (ics: string, uid: string, through: Date): Date[] =>
  listSeriesSlots(requireMaster(readSeriesDocument(ics, uid, globalThis.undefined)).event, through);

export { buildSeriesCalendar, listPatternSlots, readDesiredSeries, SERIES_ACCOUNT_EMAIL };
export type { DesiredOccurrence, DesiredSeries };
