import ICAL from "ical.js";
import { instantToWallTime, wallTimeToInstant } from "@keeper.sh/calendar";

interface SeriesPattern {
  isAllDay: boolean;
  rule: string;
  start: Date;
  timeZone: string;
}

const EXPANSION_LIMIT = 400;
const SLOT_HORIZON = Date.parse("2029-01-01T00:00:00Z");

const readLastMoment = (until: string | undefined): number => {
  if (!until) {
    return SLOT_HORIZON;
  }
  if (until.includes("T")) {
    return Date.parse(until);
  }
  return Date.parse(`${until}T23:59:59Z`);
};

const expandSeries = ({ isAllDay, rule, start, timeZone }: SeriesPattern): Date[] => {
  const readWall = (instant: Date): Date => {
    if (isAllDay) {
      return instant;
    }
    return instantToWallTime(instant, timeZone);
  };
  const readInstant = (wallTime: Date): Date => {
    if (isAllDay) {
      return wallTime;
    }
    return wallTimeToInstant(wallTime, timeZone);
  };
  const recurrence = ICAL.Recur.fromString(rule);
  const last = readLastMoment(recurrence.until?.toString());
  recurrence.until = null;
  const iterator = recurrence.iterator(ICAL.Time.fromJSDate(readWall(start), true));
  const slots: Date[] = [];
  while (slots.length < EXPANSION_LIMIT) {
    const next = iterator.next();
    if (!next) {
      break;
    }
    const slot = readInstant(next.toJSDate());
    if (slot.getTime() > SLOT_HORIZON || slot.getTime() > last) {
      break;
    }
    slots.push(slot);
  }
  return slots;
};

export { expandSeries };
