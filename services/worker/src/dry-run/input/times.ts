import type { SyncWindow } from "@keeper.sh/calendar";
import type { EventTime, Instant, TimeWindow } from "@keeper.sh/sync-protocol";

interface TimeSpan {
  readonly startTime: Date;
  readonly endTime: Date;
}

const earliestCanonicalTime = Date.parse("0000-01-01T00:00:00.000Z");
const latestCanonicalTime = Date.parse("9999-12-31T23:59:59.999Z");

const isCanonicalDate = (date: Date): boolean =>
  date.getTime() >= earliestCanonicalTime && date.getTime() <= latestCanonicalTime;

const isCanonicalSpan = (span: TimeSpan): boolean =>
  isCanonicalDate(span.startTime) && isCanonicalDate(span.endTime);

const isCanonicalWindow = (window: SyncWindow): boolean =>
  isCanonicalDate(window.timeMin) && isCanonicalDate(window.timeMax);

const instantOf = (date: Date): Instant => ({ kind: "instant", value: date.toISOString() });

const timedSpanOf = (span: TimeSpan): Extract<EventTime, { kind: "timed" }> => ({
  kind: "timed",
  start: instantOf(span.startTime),
  end: instantOf(span.endTime),
  zone: null,
});

const timeWindowOf = (window: SyncWindow): TimeWindow => ({
  start: instantOf(window.timeMin),
  end: instantOf(window.timeMax),
});

const wholeSecondOf = (date: Date): number => Math.trunc(date.getTime() / 1000);

const earlierOf = (left: Date, right: Date): Date => {
  if (left <= right) {
    return left;
  }
  return right;
};

const laterOf = (left: Date, right: Date): Date => {
  if (left >= right) {
    return left;
  }
  return right;
};

export {
  earlierOf,
  instantOf,
  isCanonicalDate,
  isCanonicalSpan,
  isCanonicalWindow,
  laterOf,
  timedSpanOf,
  timeWindowOf,
  wholeSecondOf,
};
export type { TimeSpan };
