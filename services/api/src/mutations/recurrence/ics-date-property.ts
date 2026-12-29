import ICAL from "ical.js";
import { instantToWallTime, resolveTimeZone, wallTimeToInstant } from "@keeper.sh/calendar";

type IcalComponent = ReturnType<typeof ICAL.Component.fromString>;
type IcalProperty = InstanceType<typeof ICAL.Property>;
type IcalTime = InstanceType<typeof ICAL.Time>;

type IcsDateForm =
  | { kind: "date" }
  | { kind: "utc" }
  | { kind: "floating"; timeZone?: string }
  | { kind: "zoned"; identifier: string; timeZone?: string };

interface SeriesZone {
  identifier?: string;
  timeZone?: string;
}

const readTimeValue = (property: IcalProperty): IcalTime => {
  const value = property.getFirstValue();
  if (value instanceof ICAL.Time) {
    return value;
  }
  throw new TypeError(`${property.name.toUpperCase()} is not a date`);
};

const readDateForm = (property: IcalProperty, zone: SeriesZone): IcsDateForm => {
  if (readTimeValue(property).isDate) {
    return { kind: "date" };
  }
  const identifier = property.getFirstParameter("tzid");
  if (identifier && identifier === zone.identifier) {
    return { identifier, kind: "zoned", timeZone: zone.timeZone };
  }
  if (identifier) {
    return { identifier, kind: "zoned", timeZone: resolveTimeZone(identifier) };
  }
  if (property.toICALString().endsWith("Z")) {
    return { kind: "utc" };
  }
  return { kind: "floating", timeZone: zone.timeZone };
};

const readFormTimeZone = (form: IcsDateForm): string | undefined => {
  if (form.kind === "zoned" || form.kind === "floating") {
    return form.timeZone;
  }
  return globalThis.undefined;
};

const toWallTime = (instant: Date, timeZone: string | undefined): Date => {
  if (!timeZone) {
    return instant;
  }
  return instantToWallTime(instant, timeZone);
};

const toInstant = (wallTime: Date, timeZone: string | undefined): Date => {
  if (!timeZone) {
    return wallTime;
  }
  return wallTimeToInstant(wallTime, timeZone);
};

const readDateInstant = (property: IcalProperty, zone: SeriesZone): Date => {
  const time = readTimeValue(property);
  const wallTime = new Date(Date.UTC(
    time.year,
    time.month - 1,
    time.day,
    time.hour,
    time.minute,
    time.second,
  ));
  return toInstant(wallTime, readFormTimeZone(readDateForm(property, zone)));
};

const isRepresentableIn = (instant: Date, form: IcsDateForm): boolean => {
  const timeZone = readFormTimeZone(form);
  return toInstant(toWallTime(instant, timeZone), timeZone).getTime() === instant.getTime();
};

const toIcalTime = (instant: Date, form: IcsDateForm): IcalTime => {
  const wallTime = toWallTime(instant, readFormTimeZone(form));
  const calendarDate = {
    day: wallTime.getUTCDate(),
    month: wallTime.getUTCMonth() + 1,
    year: wallTime.getUTCFullYear(),
  };
  if (form.kind === "date") {
    return new ICAL.Time({ ...calendarDate, isDate: true }, ICAL.Timezone.localTimezone);
  }
  let zone = ICAL.Timezone.localTimezone;
  if (form.kind === "utc") {
    zone = ICAL.Timezone.utcTimezone;
  }
  return new ICAL.Time({
    ...calendarDate,
    hour: wallTime.getUTCHours(),
    isDate: false,
    minute: wallTime.getUTCMinutes(),
    second: wallTime.getUTCSeconds(),
  }, zone);
};

const resolveWritableForm = (instant: Date, form: IcsDateForm): IcsDateForm => {
  if (isRepresentableIn(instant, form)) {
    return form;
  }
  return { kind: "utc" };
};

const addDateProperty = (
  component: IcalComponent,
  name: string,
  instant: Date,
  requestedForm: IcsDateForm,
): void => {
  const form = resolveWritableForm(instant, requestedForm);
  const property = new ICAL.Property(name, component);
  if (form.kind === "date") {
    property.resetType("date");
  }
  if (form.kind === "zoned") {
    property.setParameter("tzid", form.identifier);
  }
  property.setValue(toIcalTime(instant, form));
  component.addProperty(property);
};

const replaceDateProperty = (
  component: IcalComponent,
  name: string,
  instant: Date,
  form: IcsDateForm,
): void => {
  component.removeAllProperties(name);
  addDateProperty(component, name, instant, form);
};

const toUntilTime = (instant: Date, startForm: IcsDateForm): IcalTime => {
  if (startForm.kind === "zoned") {
    return toIcalTime(instant, { kind: "utc" });
  }
  return toIcalTime(instant, startForm);
};

export {
  addDateProperty,
  readDateForm,
  readDateInstant,
  readFormTimeZone,
  replaceDateProperty,
  toInstant,
  toUntilTime,
  toWallTime,
};
export type { IcalComponent, IcsDateForm, SeriesZone };
