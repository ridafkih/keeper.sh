import type { EventMapping, MaterializedSyncableEvent, RemoteEvent } from "@keeper.sh/calendar";
import type {
  Availability,
  EventTime,
  ObservedPrecondition,
  RemoteEvent as KitEvent,
  RemoteEventId,
  SingleOccurrenceContent,
} from "@keeper.sh/sync-protocol";
import type { RetirableMirror } from "@keeper.sh/sync-reconcile";
import { mirrorFingerprintOf, sourceFingerprintOf } from "@keeper.sh/sync-reconcile";
import type { MirrorRow, StoredSourceEvent } from "@keeper.sh/sync-shadow";
import { availabilityHeldBy } from "./availability";
import type { CopyComparison } from "./copy-state";
import { unclaimedCopyFingerprintOf } from "./copy-state";
import type { RunScope } from "./run-scope";
import { calendarKeyOf, eventUidOf } from "./run-scope";
import { timedSpanOf } from "./times";

const installation = { kind: "installationId", value: "keeper.sh" } as const;
const unversioned = { kind: "remoteVersion", value: "unversioned" } as const;
const neverRecorded = "never-recorded";
const mappingRevision = 0;
const eventRevision = 1;

const unversionedPrecondition: ObservedPrecondition = {
  kind: "matchesVersion",
  version: unversioned,
};

const eventIdOf = (value: string): RemoteEventId => ({ kind: "remoteEventId", value });

const textFreeContent = (
  time: EventTime,
  availability: Availability,
): SingleOccurrenceContent => ({
  title: "",
  description: null,
  location: null,
  availability,
  visibility: "default",
  recurrence: null,
  time,
});

const storedSourceEventOf = (
  scope: RunScope,
  event: MaterializedSyncableEvent,
  contentHash: string,
): StoredSourceEvent => {
  const time = timedSpanOf(event);
  const uid = { kind: "eventUid", value: eventUidOf(event) } as const;
  return {
    sourceCalendar: calendarKeyOf(scope, event.calendarId),
    id: eventIdOf(event.id),
    deleteHandle: { kind: "deleteHandle", value: event.id },
    uid,
    revision: eventRevision,
    version: unversioned,
    fingerprint: { kind: "fingerprint", value: contentHash },
    provenance: { kind: "foreign" },
    canonical: {
      identity: { kind: "slot", uid, start: time.start, end: time.end },
      content: textFreeContent(time, availabilityHeldBy(event, scope.family)),
      cancellations: [],
    },
    time,
    recurring: false,
  };
};

const retirableMirrorOf = (mapping: EventMapping): RetirableMirror => ({
  destination: {
    id: eventIdOf(mapping.id),
    deleteHandle: { kind: "deleteHandle", value: mapping.deleteIdentifier },
  },
  uid: { kind: "eventUid", value: mapping.destinationEventUid },
  sourceId: eventIdOf(mapping.syncEventId),
  time: timedSpanOf(mapping),
  recurring: false,
  precondition: unversionedPrecondition,
});

interface MirrorRowRequest {
  readonly mapping: EventMapping;
  readonly sourceCalendarId: string;
  readonly uid: string;
  readonly expectedCopy: string;
}

const mirrorRowOf = (scope: RunScope, request: MirrorRowRequest): MirrorRow => {
  const { expectedCopy, mapping, sourceCalendarId, uid } = request;
  const time = timedSpanOf(mapping);
  const mirror = retirableMirrorOf(mapping);
  return {
    sourceCalendar: calendarKeyOf(scope, sourceCalendarId),
    sourceIdentity: {
      kind: "slot",
      uid: { kind: "eventUid", value: uid },
      start: time.start,
      end: time.end,
    },
    sourceRemoteId: mirror.sourceId,
    sourceFingerprint: sourceFingerprintOf({
      kind: "fingerprint",
      value: mapping.syncEventHash ?? neverRecorded,
    }),
    sourceRevision: mappingRevision,
    mirroredTime: time,
    mirroredRecurring: false,
    destination: mirror.destination,
    destinationUid: mirror.uid,
    destinationCalendar: calendarKeyOf(scope, scope.context.destination.calendarId),
    mirrorFingerprint: mirrorFingerprintOf({ kind: "fingerprint", value: expectedCopy }),
    precondition: mirror.precondition,
  };
};

interface DestinationCopyRequest {
  readonly id: string;
  readonly remote: RemoteEvent;
  readonly fingerprint: string;
  readonly time: EventTime;
  readonly availability: Availability;
}

const destinationCopyOf = (scope: RunScope, request: DestinationCopyRequest): KitEvent => {
  const facts = {
    id: eventIdOf(request.id),
    deleteHandle: { kind: "deleteHandle", value: request.remote.deleteId },
    uid: { kind: "eventUid", value: request.remote.uid },
    calendar: calendarKeyOf(scope, scope.context.destination.calendarId),
    revision: eventRevision,
    version: unversioned,
    content: textFreeContent(request.time, request.availability),
    fingerprint: { kind: "fingerprint", value: request.fingerprint },
  } as const;
  if (request.remote.isKeeperEvent) {
    return { ...facts, provenance: { kind: "ours", installation } };
  }
  return { ...facts, provenance: { kind: "foreign" } };
};

interface ClaimedCopyRequest {
  readonly mapping: EventMapping;
  readonly event: MaterializedSyncableEvent | null;
  readonly remote: RemoteEvent;
  readonly comparison: CopyComparison;
}

const claimedCopyTimeOf = (request: ClaimedCopyRequest): EventTime => {
  if (request.comparison.drifted.includes("time")) {
    return timedSpanOf(request.remote);
  }
  return timedSpanOf(request.mapping);
};

const claimedCopyAvailabilityOf = (scope: RunScope, request: ClaimedCopyRequest): Availability => {
  if (request.event && !request.comparison.drifted.includes("availability")) {
    return availabilityHeldBy(request.event, scope.family);
  }
  return request.remote.editableAvailability ?? "busy";
};

const claimedCopyOf = (scope: RunScope, request: ClaimedCopyRequest): KitEvent =>
  destinationCopyOf(scope, {
    id: request.mapping.id,
    remote: request.remote,
    fingerprint: request.comparison.observed ?? request.comparison.expected,
    time: claimedCopyTimeOf(request),
    availability: claimedCopyAvailabilityOf(scope, request),
  });

const unclaimedCopyOf = (scope: RunScope, id: string, remote: RemoteEvent): KitEvent =>
  destinationCopyOf(scope, {
    id,
    remote,
    fingerprint: unclaimedCopyFingerprintOf(remote),
    time: timedSpanOf(remote),
    availability: remote.editableAvailability ?? "busy",
  });

export {
  claimedCopyOf,
  installation,
  mirrorRowOf,
  retirableMirrorOf,
  storedSourceEventOf,
  unclaimedCopyOf,
};
