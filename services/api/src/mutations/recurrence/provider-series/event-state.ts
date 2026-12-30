import type { EventChanges, EventMoment, EventSchedule, EventState } from "./types";

const HTML_ENTITIES: Record<string, string> = {
  "&amp;": "&",
  "&gt;": ">",
  "&lt;": "<",
  "&nbsp;": " ",
  "&quot;": "\"",
};

const readPlainText = (value: string): string => value
  .replaceAll(/<(?<tag>style|head)[^>]*>[\s\S]*?<\/\k<tag>>/giu, "")
  .replaceAll(/<[^>]+>/gu, " ")
  .replaceAll(/&(?:amp|gt|lt|nbsp|quot);/gu, (entity) => HTML_ENTITIES[entity] ?? entity)
  .replaceAll(/\s+/gu, " ")
  .trim();

const isSameMoment = (first: EventMoment, second: EventMoment): boolean =>
  first.instant.getTime() === second.instant.getTime();

const isSameSchedule = (first: EventSchedule, second: EventSchedule): boolean =>
  first.isAllDay === second.isAllDay
  && isSameMoment(first.start, second.start)
  && isSameMoment(first.end, second.end);

const isSameSeriesSchedule = (first: EventSchedule, second: EventSchedule): boolean =>
  isSameSchedule(first, second)
  && (first.isAllDay || first.start.timeZone === second.start.timeZone);

const listEventChanges = (
  current: EventState,
  next: EventState,
  isUnchangedSchedule: (first: EventSchedule, second: EventSchedule) => boolean = isSameSchedule,
): EventChanges => ({
  ...(readPlainText(current.description) !== readPlainText(next.description)
    && { description: next.description }),
  ...(current.isFree !== next.isFree && { isFree: next.isFree }),
  ...(current.location !== next.location && { location: next.location }),
  ...(current.title !== next.title && { title: next.title }),
  ...(!isUnchangedSchedule(current, next) && {
    schedule: { end: next.end, isAllDay: next.isAllDay, start: next.start },
  }),
});

const hasChanges = (changes: EventChanges): boolean => Object.keys(changes).length > 0;

export { hasChanges, isSameSeriesSchedule, listEventChanges };
