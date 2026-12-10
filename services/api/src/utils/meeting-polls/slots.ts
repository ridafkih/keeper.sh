import { mergeIntervals } from "@/utils/free-time";
import type { MsInterval } from "@/utils/free-time";

const MS_PER_MINUTE = 60_000;

interface ParticipantBusyTime {
  participantId: string;
  busy: MsInterval[];
}

interface RankedSlot extends MsInterval {
  busyParticipantIds: string[];
}

const clipToWindows = (intervals: MsInterval[], windows: MsInterval[]): MsInterval[] =>
  mergeIntervals(windows.flatMap((window) =>
    intervals
      .map((interval) => ({
        end: Math.min(interval.end, window.end),
        start: Math.max(interval.start, window.start),
      }))
      .filter((interval) => interval.end > interval.start)));

const collectBoundaries = (window: MsInterval, participants: ParticipantBusyTime[]): number[] => {
  const boundaries = new Set([window.start, window.end]);
  for (const { busy } of participants) {
    for (const interval of busy) {
      if (interval.start > window.start && interval.start < window.end) {
        boundaries.add(interval.start);
      }
      if (interval.end > window.start && interval.end < window.end) {
        boundaries.add(interval.end);
      }
    }
  }
  return [...boundaries].toSorted((left, right) => left - right);
};

const findBusyParticipantIds = (
  segment: MsInterval,
  participants: ParticipantBusyTime[],
): string[] => participants
  .filter(({ busy }) => busy.some((interval) =>
    interval.start < segment.end && interval.end > segment.start))
  .map(({ participantId }) => participantId)
  .toSorted();

const isSameGroup = (left: string[], right: string[]): boolean =>
  left.length === right.length && left.every((value, index) => value === right[index]);

const segmentWindow = (window: MsInterval, participants: ParticipantBusyTime[]): RankedSlot[] => {
  const boundaries = collectBoundaries(window, participants);
  const runs: RankedSlot[] = [];

  for (const [index, start] of boundaries.slice(0, -1).entries()) {
    const end = boundaries[index + 1] ?? start;
    const busyParticipantIds = findBusyParticipantIds({ end, start }, participants);
    const previous = runs.at(-1);
    if (previous && previous.end === start && isSameGroup(previous.busyParticipantIds, busyParticipantIds)) {
      previous.end = end;
      continue;
    }
    runs.push({ busyParticipantIds, end, start });
  }

  return runs;
};

const rankSlots = (
  windows: MsInterval[],
  participants: ParticipantBusyTime[],
  durationMinutes: number,
): RankedSlot[] => {
  if (participants.length === 0) {
    return [];
  }
  const minimumLength = durationMinutes * MS_PER_MINUTE;

  return windows
    .flatMap((window) => segmentWindow(window, participants))
    .filter((slot) => slot.end - slot.start >= minimumLength)
    .filter((slot) => slot.busyParticipantIds.length < participants.length)
    .toSorted((left, right) =>
      left.busyParticipantIds.length - right.busyParticipantIds.length
      || left.start - right.start);
};

export { clipToWindows, rankSlots };
export type { ParticipantBusyTime, RankedSlot };
