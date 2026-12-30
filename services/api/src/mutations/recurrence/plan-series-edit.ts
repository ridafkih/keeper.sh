import { MS_PER_DAY } from "@keeper.sh/constants";
import type { EventEditScope, EventUpdateInput } from "@/types";
import { getDuration, isSameForm, resolveEventTiming } from "./event-timing";
import type { EventTiming } from "./event-timing";
import {
  readDateForm,
  readFormTimeZone,
  replaceDateProperty,
  toInstant,
  toUntilTime,
  toWallTime,
} from "./ics-date-property";
import type { IcalComponent, IcsDateForm } from "./ics-date-property";
import {
  createOverride,
  ensureTimeZoneDefinition,
  listDetailUpdates,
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
} from "./series-document";
import type { DetailUpdate, SeriesDocument, SeriesMaster, SeriesOverride } from "./series-document";
import { SeriesEditError } from "./series-edit-error";
import { findSeriesOccurrence, hasSlotOtherThan, listSeriesSlots } from "./series-instances";
import type { OccurrenceTimes } from "./series-instances";
import { shiftRecurrenceRule } from "./shift-recurrence-rule";

interface SeriesEditTarget {
  accountEmail: string | null;
  calendarTimeZone?: string;
  ics: string;
  now: Date;
  occurrenceStart: Date | null;
  uid: string;
}

interface SeriesUpdateRequest extends SeriesEditTarget {
  continuationUid: string;
  scope: EventEditScope;
  updates: EventUpdateInput;
}

interface SeriesDeletionRequest extends SeriesEditTarget {
  scope: EventEditScope;
}

interface SeriesObject {
  ics: string;
  uid: string;
}

interface SeriesOccurrenceReference {
  slot: Date;
  uid: string;
}

interface SeriesSavePlan {
  continuation: SeriesObject | null;
  ics: string;
  kind: "save";
  selected: SeriesOccurrenceReference | null;
}

type SeriesEditPlan = { kind: "delete" } | SeriesSavePlan;

const MS_PER_SECOND = 1000;
const SHIFT_SEARCH_SLACK_MS = 62 * MS_PER_DAY;
const OCCURRENCE_NOT_FOUND = "That occurrence is no longer on the calendar. Fetch the events again and retry.";

const openSeries = (target: SeriesEditTarget): SeriesDocument =>
  readSeriesDocument(target.ics, target.uid, target.calendarTimeZone);

const isSameInstant = (first: Date, second: Date): boolean => first.getTime() === second.getTime();

const findOverride = (document: SeriesDocument, slot: Date): SeriesOverride | undefined =>
  document.overrides.find((override) => isSameInstant(override.slot, slot));

const requireOccurrence = (document: SeriesDocument, slot: Date): OccurrenceTimes => {
  const override = findOverride(document, slot);
  if (override?.event) {
    return override.event;
  }
  if (!document.master) {
    throw new SeriesEditError(OCCURRENCE_NOT_FOUND);
  }
  const isExcluded = listExcludedSlots(document.master).some((excluded) => isSameInstant(excluded, slot));
  const occurrence = findSeriesOccurrence(document.master.event, slot);
  if (isExcluded || !occurrence) {
    throw new SeriesEditError(OCCURRENCE_NOT_FOUND);
  }
  return occurrence;
};

const requireOccurrenceStart = (occurrenceStart: Date | null): Date => {
  if (!occurrenceStart) {
    throw new SeriesEditError(
      "This ID names the whole series. Use the ID of the occurrence from get_events, or pass the scope 'all'.",
    );
  }
  return occurrenceStart;
};

const removeOverrides = (
  document: SeriesDocument,
  isRemoved: (override: SeriesOverride) => boolean,
): void => {
  for (const override of document.overrides) {
    if (isRemoved(override)) {
      document.calendar.removeSubcomponent(override.component);
    }
  }
  document.overrides = document.overrides.filter((override) => !isRemoved(override));
};

const writeTiming = (
  component: IcalComponent,
  timing: EventTiming,
  current: EventTiming,
  endForm: IcsDateForm,
): void => {
  const isFormChanged = !isSameForm(timing.form, current.form);
  if (isFormChanged || !isSameInstant(timing.startTime, current.startTime)) {
    replaceDateProperty(component, "dtstart", timing.startTime, timing.form);
  }
  if (component.hasProperty("duration") && !isFormChanged && getDuration(timing) === getDuration(current)) {
    return;
  }
  if (isFormChanged) {
    writeEventEnd(component, timing.endTime, timing.form);
    return;
  }
  if (!isSameInstant(timing.endTime, current.endTime)) {
    writeEventEnd(component, timing.endTime, endForm);
  }
};

const isSameTiming = (first: EventTiming, second: EventTiming): boolean =>
  isSameInstant(first.startTime, second.startTime)
  && isSameInstant(first.endTime, second.endTime)
  && isSameForm(first.form, second.form);

const readOverrideTiming = (
  document: SeriesDocument,
  override: SeriesOverride,
  occurrence: OccurrenceTimes,
): EventTiming => {
  const start = override.component.getFirstProperty("dtstart");
  if (!start) {
    throw new TypeError("The changed occurrence has no DTSTART");
  }
  return {
    endTime: occurrence.endTime,
    form: readDateForm(start, document.zone),
    startTime: occurrence.startTime,
  };
};

const updateOccurrence = (request: SeriesUpdateRequest, slot: Date): SeriesSavePlan => {
  const document = openSeries(request);
  const occurrence = requireOccurrence(document, slot);
  const override = findOverride(document, slot)
    ?? createOverride(document, requireMaster(document), occurrence);
  const current = readOverrideTiming(document, override, occurrence);
  const timing = resolveEventTiming(request.updates, current);

  for (const detail of listDetailUpdates(request.updates)) {
    writeDetail(override.component, detail);
  }
  writeTiming(override.component, timing, current, readEndForm(override.component, document.zone));
  ensureTimeZoneDefinition(document.calendar, timing.form, timing.startTime);
  markRevised(override.component, request.now, { isRescheduled: !isSameTiming(timing, current) });

  return {
    continuation: null,
    ics: document.calendar.toString(),
    kind: "save",
    selected: { slot, uid: document.uid },
  };
};

interface SeriesTimings {
  current: EventTiming;
  next: EventTiming;
}

const resolveSeriesTimings = (
  document: SeriesDocument,
  master: SeriesMaster,
  updates: EventUpdateInput,
  slot: Date,
): SeriesTimings => {
  const patternOccurrence = findSeriesOccurrence(master.event, slot);
  if (!patternOccurrence) {
    throw new SeriesEditError(OCCURRENCE_NOT_FOUND);
  }
  const current: EventTiming = { ...patternOccurrence, form: master.startForm };
  if (!updates.endTime || updates.startTime) {
    return { current, next: resolveEventTiming(updates, current) };
  }
  const shown = requireOccurrence(document, slot);
  const next = resolveEventTiming(updates, { ...shown, form: master.startForm });
  const { startTime: _startTime, endTime: _endTime, ...otherUpdates } = updates;
  const { form, startTime } = resolveEventTiming(otherUpdates, current);
  return {
    current,
    next: { endTime: new Date(startTime.getTime() + getDuration(next)), form, startTime },
  };
};

type SlotMap = (slot: Date) => Date | null;

const readLatestSlot = (document: SeriesDocument, master: SeriesMaster, slot: Date): Date =>
  new Date(Math.max(
    slot.getTime(),
    master.event.recurrenceRule.until?.date.getTime() ?? 0,
    ...document.overrides.map((override) => override.slot.getTime()),
    ...listExcludedSlots(master).map((excluded) => excluded.getTime()),
  ));

const buildSlotMap = (previousSlots: Date[], nextSlots: Date[]): SlotMap => {
  const nextByPrevious = new Map(
    previousSlots.map((previous, index) => [previous.getTime(), nextSlots[index] ?? null]),
  );
  return (slot) => nextByPrevious.get(slot.getTime()) ?? null;
};

const rescheduleMaster = (
  document: SeriesDocument,
  master: SeriesMaster,
  { current, next }: SeriesTimings,
): SlotMap => {
  const previousSlots = listSeriesSlots(
    master.event,
    readLatestSlot(document, master, current.startTime),
  );
  const [firstSlot] = previousSlots;
  if (!firstSlot) {
    throw new SeriesEditError(OCCURRENCE_NOT_FOUND);
  }

  const previousZone = readFormTimeZone(current.form);
  const nextZone = readFormTimeZone(next.form);
  const rule = readRecurrenceRule(master);
  const isBounded = rule.until !== null;
  rule.until = null;
  const firstStart = toInstant(shiftRecurrenceRule(rule, {
    firstStart: toWallTime(firstSlot, previousZone),
    isAllDay: next.form.kind === "date",
    selectedStart: toWallTime(current.startTime, previousZone),
    targetStart: toWallTime(next.startTime, nextZone),
  }), nextZone);

  const { component } = master;
  const endForm = readEndForm(component, document.zone);
  const firstTiming = {
    endTime: new Date(firstStart.getTime() + getDuration(next)),
    form: next.form,
    startTime: firstStart,
  };
  writeTiming(component, firstTiming, {
    endTime: master.event.endTime,
    form: master.startForm,
    startTime: master.event.startTime,
  }, endForm);
  writeRecurrenceRule(component, rule);
  component.removeAllProperties("exdate");
  ensureTimeZoneDefinition(document.calendar, next.form, firstStart);

  const rescheduled = requireMaster(rereadSeriesDocument(document));
  const lastPreviousSlot = previousSlots.at(-1) ?? firstSlot;
  const nextSlots = listSeriesSlots(rescheduled.event, new Date(
    lastPreviousSlot.getTime()
    + (firstStart.getTime() - firstSlot.getTime())
    + SHIFT_SEARCH_SLACK_MS,
  )).slice(0, previousSlots.length);
  const mapSlot = buildSlotMap(previousSlots, nextSlots);
  const lastNextSlot = nextSlots.at(-1);
  if (
    !lastNextSlot
    || nextSlots.length !== previousSlots.length
    || mapSlot(current.startTime)?.getTime() !== next.startTime.getTime()
  ) {
    throw new SeriesEditError("The series cannot be moved to that time without losing occurrences.");
  }

  if (isBounded) {
    rule.until = toUntilTime(lastNextSlot, next.form);
    writeRecurrenceRule(component, rule);
  }
  writeExcludedSlots(
    component,
    listExcludedSlots(master).flatMap((slot) => mapSlot(slot) ?? []),
    next.form,
  );
  return mapSlot;
};

const resolveOverrideTiming = (
  document: SeriesDocument,
  override: SeriesOverride & { event: OccurrenceTimes },
  timings: SeriesTimings,
  nextSlot: Date,
): SeriesTimings => {
  const current = readOverrideTiming(document, override, override.event);
  if (!isSameInstant(current.startTime, override.slot)) {
    return { current, next: current };
  }
  let duration = getDuration(current);
  if (duration === getDuration(timings.current)) {
    duration = getDuration(timings.next);
  }
  return {
    current,
    next: {
      endTime: new Date(nextSlot.getTime() + duration),
      form: timings.next.form,
      startTime: nextSlot,
    },
  };
};

const rescheduleOverride = (
  document: SeriesDocument,
  override: SeriesOverride,
  timings: SeriesTimings,
  mapSlot: SlotMap,
  now: Date,
): void => {
  const { component, event, slot } = override;
  const nextSlot = mapSlot(slot);
  if (!nextSlot) {
    return;
  }
  replaceDateProperty(component, "recurrence-id", nextSlot, timings.next.form);
  if (event && !isSameInstant(slot, timings.current.startTime)) {
    const { current, next } = resolveOverrideTiming(
      document,
      { ...override, event },
      timings,
      nextSlot,
    );
    writeTiming(component, next, current, readEndForm(component, document.zone));
  }
  markRevised(component, now, { isRescheduled: true });
};

const updateOverrideDetails = (
  override: SeriesOverride,
  details: DetailUpdate[],
  previousDetails: Map<string, string>,
  options: { isSelected: boolean; now: Date },
): void => {
  const followed = details.filter(({ property }) =>
    options.isSelected
    || readDetail(override.component, property) === previousDetails.get(property));
  for (const detail of followed) {
    writeDetail(override.component, detail);
  }
  if (followed.length > 0) {
    markRevised(override.component, options.now, { isRescheduled: false });
  }
};

const rescheduleSeries = (
  document: SeriesDocument,
  master: SeriesMaster,
  timings: SeriesTimings,
  now: Date,
): Date => {
  const mapSlot = rescheduleMaster(document, master, timings);
  for (const override of document.overrides) {
    rescheduleOverride(document, override, timings, mapSlot, now);
  }
  return timings.next.startTime;
};

const updateSelectedOverrideTiming = (
  document: SeriesDocument,
  slot: Date,
  updates: EventUpdateInput,
): void => {
  const override = findOverride(document, slot);
  if (!override?.event) {
    return;
  }
  const { component } = override;
  const current = readOverrideTiming(document, override, override.event);
  writeTiming(
    component,
    resolveEventTiming(updates, current),
    current,
    readEndForm(component, document.zone),
  );
};

const updateWholeSeries = (
  document: SeriesDocument,
  request: SeriesUpdateRequest,
  requestedSlot: Date | null,
): SeriesSavePlan => {
  const master = requireMaster(document);
  const slot = requestedSlot ?? listSeriesSlots(master.event, master.event.startTime).at(0);
  if (!slot) {
    throw new SeriesEditError(OCCURRENCE_NOT_FOUND);
  }
  if (requestedSlot) {
    requireOccurrence(document, slot);
  }
  const timings = resolveSeriesTimings(document, master, request.updates, slot);
  const details = listDetailUpdates(request.updates);
  const previousDetails = new Map(
    details.map(({ property }) => [property, readDetail(master.component, property)]),
  );

  for (const detail of details) {
    writeDetail(master.component, detail);
  }
  for (const override of document.overrides) {
    updateOverrideDetails(override, details, previousDetails, {
      isSelected: isSameInstant(override.slot, slot),
      now: request.now,
    });
  }

  updateSelectedOverrideTiming(document, slot, request.updates);

  let selectedSlot = slot;
  const isRescheduled = !isSameTiming(timings.current, timings.next);
  if (isRescheduled) {
    selectedSlot = rescheduleSeries(document, master, timings, request.now);
  }
  markRevised(master.component, request.now, { isRescheduled });

  return {
    continuation: null,
    ics: document.calendar.toString(),
    kind: "save",
    selected: { slot: selectedSlot, uid: document.uid },
  };
};

const hasShownOccurrenceBefore = (
  document: SeriesDocument,
  master: SeriesMaster,
  slot: Date,
): boolean => {
  const hiddenSlots = new Set(listExcludedSlots(master).map((excluded) => excluded.getTime()));
  return document.overrides.some((override) => override.event && override.slot < slot)
    || listSeriesSlots(master.event, new Date(slot.getTime() - 1))
      .some((earlier) => !hiddenSlots.has(earlier.getTime()));
};

const endSeriesBefore = (
  document: SeriesDocument,
  master: SeriesMaster,
  slot: Date,
  now: Date,
): string => {
  const rule = readRecurrenceRule(master);
  let lastMoment = new Date(slot.getTime() - MS_PER_SECOND);
  if (master.startForm.kind === "date") {
    lastMoment = new Date(slot.getTime() - MS_PER_DAY);
  }
  rule.count = null;
  rule.until = toUntilTime(lastMoment, master.startForm);
  writeRecurrenceRule(master.component, rule);
  removeOverrides(document, (override) => override.slot >= slot);
  markRevised(master.component, now, { isRescheduled: true });
  return document.calendar.toString();
};

const startSeriesAt = (
  document: SeriesDocument,
  master: SeriesMaster,
  slot: Date,
  uid: string,
): SeriesDocument => {
  const { calendar } = document;
  const occurrence = findSeriesOccurrence(master.event, slot);
  if (!occurrence) {
    throw new SeriesEditError(OCCURRENCE_NOT_FOUND);
  }
  const rule = readRecurrenceRule(master);
  if (rule.count !== null) {
    rule.count -= listSeriesSlots(master.event, new Date(slot.getTime() - 1)).length;
  }
  writeRecurrenceRule(master.component, rule);
  writeExcludedSlots(
    master.component,
    listExcludedSlots(master).filter((excluded) => excluded > slot),
    master.startForm,
  );
  writeTiming(
    master.component,
    { ...occurrence, form: master.startForm },
    {
      endTime: master.event.endTime,
      form: master.startForm,
      startTime: master.event.startTime,
    },
    readEndForm(master.component, document.zone),
  );
  removeOverrides(document, (override) => override.slot < slot);
  const kept = new Set([master.component, ...document.overrides.map(({ component }) => component)]);
  for (const component of calendar.getAllSubcomponents("vevent")) {
    if (kept.has(component)) {
      component.updatePropertyWithValue("uid", uid);
    } else {
      calendar.removeSubcomponent(component);
    }
  }
  return rereadSeriesDocument(document, uid);
};

const readEmail = (value: unknown): string => String(value).replace(/^mailto:/iu, "").toLowerCase();

const isInvitationFromSomeoneElse = (
  component: IcalComponent,
  accountEmail: string | null,
): boolean => {
  const organizer = component.getFirstPropertyValue("organizer");
  if (!organizer || !accountEmail) {
    return false;
  }
  const account = accountEmail.toLowerCase();
  return readEmail(organizer) !== account
    && component.getAllProperties("attendee").some(
      (attendee) => readEmail(attendee.getFirstValue()) === account,
    );
};

const updateFollowing = (request: SeriesUpdateRequest, slot: Date): SeriesSavePlan => {
  const document = openSeries(request);
  const master = requireMaster(document);
  requireOccurrence(document, slot);
  if (!hasShownOccurrenceBefore(document, master, slot)) {
    return updateWholeSeries(document, request, slot);
  }
  if (isInvitationFromSomeoneElse(master.component, request.accountEmail)) {
    throw new SeriesEditError(
      "Someone else organizes this series, so it cannot be split. Only the organizer can change the following occurrences.",
    );
  }

  const source = openSeries(request);
  const followingSeries = startSeriesAt(source, requireMaster(source), slot, request.continuationUid);
  const following = updateWholeSeries(followingSeries, request, slot);
  return {
    continuation: { ics: following.ics, uid: request.continuationUid },
    ics: endSeriesBefore(document, master, slot, request.now),
    kind: "save",
    selected: following.selected,
  };
};

const planSeriesUpdate = (request: SeriesUpdateRequest): SeriesSavePlan => {
  switch (request.scope) {
    case "this": {
      return updateOccurrence(request, requireOccurrenceStart(request.occurrenceStart));
    }
    case "this_and_following": {
      return updateFollowing(request, requireOccurrenceStart(request.occurrenceStart));
    }
    default: {
      return updateWholeSeries(openSeries(request), request, request.occurrenceStart);
    }
  }
};

const saveAfterDeletion = (ics: string): SeriesSavePlan => ({
  continuation: null,
  ics,
  kind: "save",
  selected: null,
});

const hasOccurrenceAfterDeletion = (
  document: SeriesDocument,
  master: SeriesMaster,
  slot: Date,
): boolean => {
  if (document.overrides.some((override) => override.event)) {
    return true;
  }
  return hasSlotOtherThan(master.event, new Set(
    [slot, ...listExcludedSlots(master)].map((hidden) => hidden.getTime()),
  ));
};

const deleteOccurrence = (request: SeriesDeletionRequest, slot: Date): SeriesEditPlan => {
  const document = openSeries(request);
  requireOccurrence(document, slot);
  removeOverrides(document, (override) => isSameInstant(override.slot, slot));
  const { master } = document;
  if (!master) {
    if (document.overrides.length === 0) {
      return { kind: "delete" };
    }
    return saveAfterDeletion(document.calendar.toString());
  }
  if (!hasOccurrenceAfterDeletion(document, master, slot)) {
    return { kind: "delete" };
  }
  writeExcludedSlots(master.component, [...listExcludedSlots(master), slot], master.startForm);
  markRevised(master.component, request.now, { isRescheduled: true });
  return saveAfterDeletion(document.calendar.toString());
};

const deleteFollowing = (request: SeriesDeletionRequest, slot: Date): SeriesEditPlan => {
  const document = openSeries(request);
  const master = requireMaster(document);
  requireOccurrence(document, slot);
  if (!hasShownOccurrenceBefore(document, master, slot)) {
    return { kind: "delete" };
  }
  return saveAfterDeletion(endSeriesBefore(document, master, slot, request.now));
};

const planSeriesDeletion = (request: SeriesDeletionRequest): SeriesEditPlan => {
  switch (request.scope) {
    case "this": {
      return deleteOccurrence(request, requireOccurrenceStart(request.occurrenceStart));
    }
    case "this_and_following": {
      return deleteFollowing(request, requireOccurrenceStart(request.occurrenceStart));
    }
    default: {
      requireMaster(openSeries(request));
      return { kind: "delete" };
    }
  }
};

export { planSeriesDeletion, planSeriesUpdate };
export type { SeriesEditPlan, SeriesEditTarget, SeriesOccurrenceReference, SeriesSavePlan };
