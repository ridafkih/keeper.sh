import type { SpanAttributes } from "@keeper.sh/otelemetry/tracing";
import type { IdentifierHasher } from "./identifier-hasher";
import { createUidSetDigest, sampleUidHashes } from "./uid-set-digest";

type OwnEventDetectionMethod = "uid_suffix" | "uid_suffix_or_category";

interface ReadEvent {
  uid: string;
  isOccurrence?: boolean;
  isSeriesMaster?: boolean;
}

interface CalendarReadSummary {
  events: ReadEvent[];
  hashIdentifier: IdentifierHasher;
  ownDetected: number;
  ownMethod: OwnEventDetectionMethod;
}

interface RecurrenceCounts {
  instancesExpanded: number;
  recurringMasters: number;
}

/*
 * Providers differ in how they hand over a series: CalDAV and ICS send the master
 * with its rule and overrides, Google and Outlook send every occurrence under the
 * one iCalUID. Grouping by uid counts both shapes the same way.
 */
const countRecurrence = (eventsByUid: Map<string, ReadEvent[]>): RecurrenceCounts => {
  let instancesExpanded = 0;
  let recurringMasters = 0;
  for (const events of eventsByUid.values()) {
    if (events.some((event) => event.isSeriesMaster)) {
      recurringMasters += 1;
      instancesExpanded += events.filter((event) => event.isOccurrence).length;
      continue;
    }
    if (events.length > 1) {
      recurringMasters += 1;
      instancesExpanded += events.length;
    }
  }
  return { instancesExpanded, recurringMasters };
};

const groupByUid = (events: ReadEvent[]): Map<string, ReadEvent[]> => {
  const eventsByUid = new Map<string, ReadEvent[]>();
  for (const event of events) {
    const group = eventsByUid.get(event.uid);
    if (group) {
      group.push(event);
    } else {
      eventsByUid.set(event.uid, [event]);
    }
  }
  return eventsByUid;
};

const describeCalendarRead = (summary: CalendarReadSummary): SpanAttributes => {
  const eventsByUid = groupByUid(summary.events);
  const hashedUids = [...eventsByUid.keys()].map((uid) => summary.hashIdentifier(uid));
  const { instancesExpanded, recurringMasters } = countRecurrence(eventsByUid);
  return {
    "keeper.read.events": summary.events.length,
    "keeper.read.own_detected": summary.ownDetected,
    "keeper.read.own_method": summary.ownMethod,
    "keeper.read.recurring_masters": recurringMasters,
    "keeper.read.instances_expanded": instancesExpanded,
    "keeper.read.unique_uids": hashedUids.length,
    "keeper.read.uid_hash_sample": sampleUidHashes(hashedUids),
    ...(hashedUids.length > 0 && { "keeper.read.uid_set_digest": createUidSetDigest(hashedUids) }),
  };
};

export { describeCalendarRead };
export type { CalendarReadSummary, OwnEventDetectionMethod, ReadEvent };
