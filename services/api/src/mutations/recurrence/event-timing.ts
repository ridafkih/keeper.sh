import { MS_PER_DAY } from "@keeper.sh/constants";
import { canonicalizeTimeZone } from "@keeper.sh/calendar/ics";
import type { EventUpdateInput } from "@/types";
import { readFormTimeZone, toWallTime } from "./ics-date-property";
import type { IcsDateForm } from "./ics-date-property";
import { SeriesEditError } from "./series-edit-error";
import type { OccurrenceTimes } from "./series-instances";

interface EventTiming extends OccurrenceTimes {
  form: IcsDateForm;
}

const UTC_ZONE = "UTC";

const resolveRequestedForm = (updates: EventUpdateInput, current: IcsDateForm): IcsDateForm => {
  const isAllDay = updates.isAllDay ?? current.kind === "date";
  if (isAllDay) {
    return { kind: "date" };
  }
  const timeZone = canonicalizeTimeZone(updates.startTimeZone);
  if (timeZone && timeZone !== canonicalizeTimeZone(readFormTimeZone(current) ?? UTC_ZONE)) {
    return { identifier: timeZone, kind: "zoned", timeZone };
  }
  if (current.kind === "date") {
    return { kind: "utc" };
  }
  return current;
};

const isSameForm = (first: IcsDateForm, second: IcsDateForm): boolean => {
  if (first.kind === "zoned" && second.kind === "zoned") {
    return first.identifier === second.identifier;
  }
  return first.kind === second.kind;
};

const startOfWallDay = (instant: Date, form: IcsDateForm): Date => {
  const wallTime = toWallTime(instant, readFormTimeZone(form));
  return new Date(Date.UTC(
    wallTime.getUTCFullYear(),
    wallTime.getUTCMonth(),
    wallTime.getUTCDate(),
  ));
};

const resolveStartTime = (
  updates: EventUpdateInput,
  current: EventTiming,
  form: IcsDateForm,
): Date => {
  if (updates.startTime) {
    return new Date(updates.startTime);
  }
  if (form.kind === "date" && current.form.kind !== "date") {
    return startOfWallDay(current.startTime, current.form);
  }
  return current.startTime;
};

const resolveDuration = (current: EventTiming, form: IcsDateForm): number => {
  const duration = current.endTime.getTime() - current.startTime.getTime();
  if (form.kind !== "date") {
    return duration;
  }
  return Math.max(Math.ceil(duration / MS_PER_DAY), 1) * MS_PER_DAY;
};

const resolveEndTime = (
  updates: EventUpdateInput,
  current: EventTiming,
  startTime: Date,
  form: IcsDateForm,
): Date => {
  if (!updates.endTime) {
    return new Date(startTime.getTime() + resolveDuration(current, form));
  }
  const endTime = new Date(updates.endTime);
  if (endTime < startTime) {
    throw new SeriesEditError("The event would end before it starts.");
  }
  if (form.kind === "date" && endTime.getTime() === startTime.getTime()) {
    return new Date(startTime.getTime() + MS_PER_DAY);
  }
  return endTime;
};

const resolveEventTiming = (updates: EventUpdateInput, current: EventTiming): EventTiming => {
  const form = resolveRequestedForm(updates, current.form);
  if (current.form.kind === "date" && form.kind !== "date" && !(updates.startTime && updates.endTime)) {
    throw new SeriesEditError("Pass startTime and endTime to turn an all-day event into a timed one.");
  }
  const startTime = resolveStartTime(updates, current, form);
  return { endTime: resolveEndTime(updates, current, startTime, form), form, startTime };
};

const getDuration = ({ endTime, startTime }: OccurrenceTimes): number =>
  endTime.getTime() - startTime.getTime();

export { getDuration, isSameForm, resolveEventTiming, resolveRequestedForm };
export type { EventTiming };
