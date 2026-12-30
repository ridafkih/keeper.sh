import ICAL from "ical.js";
import { canonicalizeTimeZone } from "@keeper.sh/calendar/ics";
import type { EventUpdateInput } from "@/types";
import { resolveRequestedForm } from "../recurrence/event-timing";
import { readDateForm, replaceDateProperty } from "../recurrence/ics-date-property";
import type { IcalComponent, IcsDateForm } from "../recurrence/ics-date-property";
import {
  ensureTimeZoneDefinition,
  listDetailUpdates,
  listEventComponents,
  markRevised,
  writeDetail,
  writeEventEnd,
} from "../recurrence/series-document";
import { resolveRepresentableIsoRange } from "./representable-range";

const readWritableForm = (component: IcalComponent, name: string): IcsDateForm => {
  const property = component.getFirstProperty(name);
  if (!property) {
    return { kind: "utc" };
  }
  const identifier = property.getFirstParameter("tzid");
  if (!identifier) {
    const form = readDateForm(property, {});
    if (form.kind === "date") {
      return form;
    }
    return { kind: "utc" };
  }
  const timeZone = canonicalizeTimeZone(identifier);
  if (!timeZone) {
    return { kind: "utc" };
  }
  return { identifier, kind: "zoned", timeZone };
};

const resolveEndForm = (
  component: IcalComponent,
  updates: EventUpdateInput,
  startForm: IcsDateForm,
): IcsDateForm => {
  if (!component.hasProperty("dtend")) {
    return startForm;
  }
  const endForm = resolveRequestedForm(updates, readWritableForm(component, "dtend"));
  if (endForm.kind === "date" || startForm.kind === "date") {
    return startForm;
  }
  return endForm;
};

const writeRequestedTimes = (
  calendar: IcalComponent,
  component: IcalComponent,
  updates: EventUpdateInput,
): boolean => {
  const startForm = resolveRequestedForm(updates, readWritableForm(component, "dtstart"));
  const endForm = resolveEndForm(component, updates, startForm);
  let { endTime, startTime } = updates;
  if (startTime && endTime) {
    ({ endTime, startTime } = resolveRepresentableIsoRange({
      endTime,
      isAllDay: startForm.kind === "date",
      startTime,
    }));
  }
  if (startTime) {
    const start = new Date(startTime);
    replaceDateProperty(component, "dtstart", start, startForm);
    ensureTimeZoneDefinition(calendar, startForm, start);
  }
  if (endTime) {
    const end = new Date(endTime);
    writeEventEnd(component, end, endForm);
    ensureTimeZoneDefinition(calendar, endForm, end);
  }
  return Boolean(startTime || endTime);
};

const patchCalendarObject = (
  ics: string,
  uid: string,
  updates: EventUpdateInput,
  now: Date,
): string | null => {
  const calendar = ICAL.Component.fromString(ics);
  const [component] = listEventComponents(calendar, uid);
  if (!component) {
    return null;
  }
  for (const detail of listDetailUpdates(updates)) {
    writeDetail(component, detail);
  }
  const isRescheduled = writeRequestedTimes(calendar, component, updates);
  markRevised(component, now, { isRescheduled });
  return calendar.toString();
};

export { patchCalendarObject };
