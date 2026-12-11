import type { MaterializedSyncableEvent } from "../../../core/types";
import { resolveIsAllDayEvent } from "../../../core/events/all-day";
import { withMeetingLinkLine } from "../../../core/events/meeting-link";
import {
  isInvertedTimeRange,
  resolvePointInTimeRange,
  resolveWholeDayTimeRange,
} from "../../../core/events/time-range";

// Graph needs all-day events on whole days and refuses inverted ranges, but accepts zero-duration ones as-is.
const normalizeOutlookTimeRange = (event: MaterializedSyncableEvent): MaterializedSyncableEvent => {
  if (resolveIsAllDayEvent(event)) {
    return { ...event, ...resolveWholeDayTimeRange(event) };
  }

  if (isInvertedTimeRange(event)) {
    return { ...event, ...resolvePointInTimeRange(event) };
  }

  return event;
};

const normalizeOutlookEvent = (event: MaterializedSyncableEvent): MaterializedSyncableEvent =>
  withMeetingLinkLine(normalizeOutlookTimeRange(event));

export { normalizeOutlookEvent };
