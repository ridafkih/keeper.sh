import type { EventMapping } from "../events/mappings";
import type {
  EventAvailability,
  MaterializedSyncableEvent,
  RemoteEvent,
  SyncOperation,
} from "../types";
import {
  createEditableEventContentHash,
  createEditableEventContentSnapshot,
  createSyncEventContentHash,
} from "../events/content-hash";
import { overlapsTimeWindow } from "../events/time-range";
import type { SyncWindow } from "./sync-range";

interface ReconciliationScope {
  authoritativeMappingIds?: ReadonlySet<string>;
  authoritativeWindow: SyncWindow | null;
  authoritativeSourceWindows?: ReadonlyMap<string, SyncWindow>;
  configuredSourceCalendarIds?: ReadonlySet<string>;
  requestedWindow: SyncWindow;
  withheldSourceEventStateIds?: ReadonlySet<string>;
}

type StaleReason =
  | "all_day"
  | "availability"
  | "content"
  | "description"
  | "location"
  | "occurrence_reassigned"
  | "remote_missing"
  | "source_changed"
  | "summary"
  | "time";

type StaleReasonTally = Partial<Record<StaleReason, number>>;

type StaleReasonsBySource = Map<string | null, StaleReasonTally>;

interface StaleMappingResult {
  staleReasonCounts: StaleReasonCounts;
  staleReasonsBySource: StaleReasonsBySource;
  staleMappingIds: string[];
  staleMappedEventIds: Set<string>;
  staleRemoteMappings: EventMapping[];
}

interface ComputeSyncOperationsResult {
  mappingUpdates: MappingUpdate[];
  operations: SyncOperation[];
  staleReasonCounts: StaleReasonCounts;
  staleReasonsBySource: StaleReasonsBySource;
  staleMappingIds: string[];
}

interface StaleReasonCounts {
  localHashChanged: number;
  occurrenceReassigned: number;
  remoteAvailabilityChanged: number;
  remoteContentChanged: number;
  remoteContentAllDayChanged: number;
  remoteContentDescriptionChanged: number;
  remoteContentDescriptionLocalLengthTotal: number;
  remoteContentDescriptionRemoteLengthTotal: number;
  remoteContentLocationChanged: number;
  remoteContentLocationLocalLengthTotal: number;
  remoteContentLocationRemoteLengthTotal: number;
  remoteContentSummaryChanged: number;
  remoteContentSummaryLocalLengthTotal: number;
  remoteContentSummaryRemoteLengthTotal: number;
  remoteMissing: number;
  remoteTimeChanged: number;
}

interface RemoteContentValueLengths {
  local: number;
  remote: number;
}

interface RemoteContentFieldChanges {
  allDay: boolean;
  description: boolean;
  lengths: Partial<Record<"description" | "location" | "summary", RemoteContentValueLengths>>;
  location: boolean;
  summary: boolean;
}

interface RemoteStateChanges {
  availability: boolean;
  content: boolean;
  contentFields: RemoteContentFieldChanges | null;
  time: boolean;
}

interface MappingUpdate {
  deleteIdentifier: string;
  endTime: Date;
  id: string;
  startTime: Date;
  syncEventHash: string;
  syncEventId: string;
}

interface OccurrenceReassignment {
  event: MaterializedSyncableEvent;
  mapping: EventMapping;
}

const createStaleReasonCounts = (): StaleReasonCounts => ({
  localHashChanged: 0,
  occurrenceReassigned: 0,
  remoteAvailabilityChanged: 0,
  remoteContentChanged: 0,
  remoteContentAllDayChanged: 0,
  remoteContentDescriptionChanged: 0,
  remoteContentDescriptionLocalLengthTotal: 0,
  remoteContentDescriptionRemoteLengthTotal: 0,
  remoteContentLocationChanged: 0,
  remoteContentLocationLocalLengthTotal: 0,
  remoteContentLocationRemoteLengthTotal: 0,
  remoteContentSummaryChanged: 0,
  remoteContentSummaryLocalLengthTotal: 0,
  remoteContentSummaryRemoteLengthTotal: 0,
  remoteMissing: 0,
  remoteTimeChanged: 0,
});

const getMappingSyncEventId = (mapping: EventMapping): string => mapping.syncEventId;

const getSourceAuthoritativeWindow = (
  scope: ReconciliationScope,
  sourceCalendarId: string | null,
): SyncWindow | null => {
  if (sourceCalendarId === null) {
    return scope.requestedWindow;
  }
  if (!scope.authoritativeSourceWindows || !scope.configuredSourceCalendarIds) {
    return scope.authoritativeWindow;
  }
  if (!scope.configuredSourceCalendarIds.has(sourceCalendarId)) {
    return scope.requestedWindow;
  }
  return scope.authoritativeSourceWindows.get(sourceCalendarId) ?? null;
};

const isInsideSourceAuthoritativeWindow = (
  value: Pick<EventMapping, "startTime" | "endTime">,
  sourceCalendarId: string | null,
  scope: ReconciliationScope,
): boolean => {
  const sourceWindow = getSourceAuthoritativeWindow(scope, sourceCalendarId);
  return sourceWindow !== null && overlapsTimeWindow(
    value,
    sourceWindow.timeMin,
    sourceWindow.timeMax,
  );
};

const compareMappingSlots = (first: EventMapping, second: EventMapping): number =>
  first.startTime.getTime() - second.startTime.getTime()
  || first.endTime.getTime() - second.endTime.getTime()
  || first.id.localeCompare(second.id);

const compareEventSlots = (
  first: MaterializedSyncableEvent,
  second: MaterializedSyncableEvent,
): number => first.startTime.getTime() - second.startTime.getTime()
  || first.endTime.getTime() - second.endTime.getTime()
  || first.id.localeCompare(second.id);

const getSerializedSlotKey = (startTime: Date, endTime: Date): string =>
  `${Math.trunc(startTime.getTime() / 1000)}\u0000${Math.trunc(endTime.getTime() / 1000)}`;

const pairReidentifiedMaterializedOccurrences = (
  localEvents: MaterializedSyncableEvent[],
  reassignableMappings: EventMapping[],
  allMappings: EventMapping[],
): OccurrenceReassignment[] => {
  const localEventIds = new Set(localEvents.map((event) => event.id));
  const mappedEventIds = new Set(allMappings.map((mapping) => getMappingSyncEventId(mapping)));
  const newEventsByOwner = new Map<string, MaterializedSyncableEvent[]>();
  const missingMappingsByOwner = new Map<string, EventMapping[]>();

  for (const event of localEvents) {
    if (!event.eventStateId || mappedEventIds.has(event.id)) {
      continue;
    }
    const events = newEventsByOwner.get(event.eventStateId) ?? [];
    events.push(event);
    newEventsByOwner.set(event.eventStateId, events);
  }

  for (const mapping of reassignableMappings) {
    if (localEventIds.has(getMappingSyncEventId(mapping))) {
      continue;
    }
    if (!mapping.eventStateId) {
      continue;
    }
    const mappings = missingMappingsByOwner.get(mapping.eventStateId) ?? [];
    mappings.push(mapping);
    missingMappingsByOwner.set(mapping.eventStateId, mappings);
  }

  const reassignments: OccurrenceReassignment[] = [];
  for (const [ownerId, events] of newEventsByOwner) {
    const mappings = missingMappingsByOwner.get(ownerId);
    if (!mappings) {
      continue;
    }
    const orderedEvents = events.toSorted(compareEventSlots);
    const orderedMappings = mappings.toSorted(compareMappingSlots);
    const mappingsBySlot = new Map<string, EventMapping[]>();
    for (const mapping of orderedMappings) {
      const slotKey = getSerializedSlotKey(mapping.startTime, mapping.endTime);
      const slotMappings = mappingsBySlot.get(slotKey) ?? [];
      slotMappings.push(mapping);
      mappingsBySlot.set(slotKey, slotMappings);
    }

    const pairedEventIds = new Set<string>();
    const pairedMappingIds = new Set<string>();
    for (const event of orderedEvents) {
      const slotMappings = mappingsBySlot.get(getSerializedSlotKey(
        event.startTime,
        event.endTime,
      ));
      const mapping = slotMappings?.shift();
      if (!mapping) {
        continue;
      }
      reassignments.push({ event, mapping });
      pairedEventIds.add(event.id);
      pairedMappingIds.add(mapping.id);
    }

    const remainingEvents = orderedEvents.filter((event) => !pairedEventIds.has(event.id));
    const remainingMappings = orderedMappings.filter(
      (mapping) => !pairedMappingIds.has(mapping.id),
    );
    const pairCount = Math.min(remainingEvents.length, remainingMappings.length);
    for (let index = 0; index < pairCount; index++) {
      const event = remainingEvents[index];
      const mapping = remainingMappings[index];
      if (event && mapping) {
        reassignments.push({ event, mapping });
      }
    }
  }

  return reassignments;
};

const isSameSerializedSecond = (first: Date, second: Date): boolean =>
  Math.trunc(first.getTime() / 1000) === Math.trunc(second.getTime() / 1000);

const getRemoteIdentity = (uid: string, deleteId: string): string =>
  `${uid}\u0000${deleteId}`;

const matchRemoteEventsToMappings = (
  mappings: EventMapping[],
  remoteEvents: RemoteEvent[],
): Map<string, RemoteEvent> => {
  const remoteEventsByIdentity = new Map(
    remoteEvents.map((event) => [getRemoteIdentity(event.uid, event.deleteId), event]),
  );
  const remoteEventsByUid = new Map<string, RemoteEvent[]>();
  for (const remoteEvent of remoteEvents) {
    const matchingUidEvents = remoteEventsByUid.get(remoteEvent.uid) ?? [];
    matchingUidEvents.push(remoteEvent);
    remoteEventsByUid.set(remoteEvent.uid, matchingUidEvents);
  }

  const matches = new Map<string, RemoteEvent>();
  for (const mapping of mappings) {
    const exactMatch = remoteEventsByIdentity.get(getRemoteIdentity(
      mapping.destinationEventUid,
      mapping.deleteIdentifier,
    ));
    if (exactMatch) {
      matches.set(mapping.id, exactMatch);
      continue;
    }

    if (mapping.deleteIdentifier !== mapping.destinationEventUid) {
      continue;
    }
    const legacyUidMatches = remoteEventsByUid.get(mapping.destinationEventUid) ?? [];
    if (legacyUidMatches.length === 1 && legacyUidMatches[0]) {
      matches.set(mapping.id, legacyUidMatches[0]);
    }
  }

  return matches;
};

const divergedContentLengths = (
  field: "description" | "location" | "summary",
  local: string,
  remote: string,
): RemoteContentFieldChanges["lengths"] => {
  if (local === remote) {
    return {};
  }
  return { [field]: { local: local.length, remote: remote.length } };
};

const resolveWrittenAvailability = (
  localEvent: MaterializedSyncableEvent,
  remoteEvent: RemoteEvent,
): EventAvailability => {
  const localAvailability = localEvent.availability ?? "busy";
  const supportedAvailabilities = remoteEvent.supportedAvailabilities ?? [];
  if (supportedAvailabilities.includes(localAvailability)) {
    return localAvailability;
  }
  return "busy";
};

const getRemoteStateChanges = (
  mapping: EventMapping,
  localEvent: MaterializedSyncableEvent,
  remoteEvent: RemoteEvent,
): RemoteStateChanges => {
  const expectedRemoteContentHash = mapping.remoteContentHash
    ?? createEditableEventContentHash(localEvent);
  const remoteContentChanged = typeof remoteEvent.editableContentHash === "string"
    && remoteEvent.editableContentHash !== expectedRemoteContentHash;
  let contentFields: RemoteContentFieldChanges | null = null;
  if (remoteContentChanged && remoteEvent.editableContent) {
    const localContent = createEditableEventContentSnapshot(localEvent);
    const remoteContent = remoteEvent.editableContent;
    contentFields = {
      allDay: remoteContent.isAllDay !== localContent.isAllDay,
      description: remoteContent.description !== localContent.description,
      lengths: {
        ...divergedContentLengths("description", localContent.description, remoteContent.description),
        ...divergedContentLengths("location", localContent.location, remoteContent.location),
        ...divergedContentLengths("summary", localContent.summary, remoteContent.summary),
      },
      location: remoteContent.location !== localContent.location,
      summary: remoteContent.summary !== localContent.summary,
    };
  }
  const expectedRemoteAvailability = mapping.remoteAvailability
    ?? resolveWrittenAvailability(localEvent, remoteEvent);
  const remoteAvailabilityChanged = typeof remoteEvent.editableAvailability === "string"
    && remoteEvent.editableAvailability !== expectedRemoteAvailability;
  const remoteTimeChanged = !isSameSerializedSecond(
    remoteEvent.startTime,
    mapping.remoteStartTime ?? mapping.startTime,
  )
    || !isSameSerializedSecond(remoteEvent.endTime, mapping.remoteEndTime ?? mapping.endTime);

  return {
    availability: remoteAvailabilityChanged,
    content: remoteContentChanged,
    contentFields,
    time: remoteTimeChanged,
  };
};

const hasRemoteStateChanged = (
  mapping: EventMapping,
  localEvent: MaterializedSyncableEvent,
  remoteEvent: RemoteEvent,
): boolean => {
  const changes = getRemoteStateChanges(mapping, localEvent, remoteEvent);
  return changes.availability || changes.content || changes.time;
};

const recordRemoteContentLengths = (
  staleReasonCounts: StaleReasonCounts,
  contentFields: RemoteContentFieldChanges | null,
): void => {
  const lengths = contentFields?.lengths ?? {};
  const empty = { local: 0, remote: 0 };
  const description = lengths.description ?? empty;
  const location = lengths.location ?? empty;
  const summary = lengths.summary ?? empty;

  staleReasonCounts.remoteContentDescriptionLocalLengthTotal += description.local;
  staleReasonCounts.remoteContentDescriptionRemoteLengthTotal += description.remote;
  staleReasonCounts.remoteContentLocationLocalLengthTotal += location.local;
  staleReasonCounts.remoteContentLocationRemoteLengthTotal += location.remote;
  staleReasonCounts.remoteContentSummaryLocalLengthTotal += summary.local;
  staleReasonCounts.remoteContentSummaryRemoteLengthTotal += summary.remote;
};

const recordStaleReasons = (
  staleReasonCounts: StaleReasonCounts,
  localHashChanged: boolean,
  remoteChanges: RemoteStateChanges,
): void => {
  if (localHashChanged) {
    staleReasonCounts.localHashChanged += 1;
  }
  if (remoteChanges.availability) {
    staleReasonCounts.remoteAvailabilityChanged += 1;
  }
  if (remoteChanges.content) {
    staleReasonCounts.remoteContentChanged += 1;
  }
  if (remoteChanges.contentFields?.allDay) {
    staleReasonCounts.remoteContentAllDayChanged += 1;
  }
  if (remoteChanges.contentFields?.description) {
    staleReasonCounts.remoteContentDescriptionChanged += 1;
  }
  if (remoteChanges.contentFields?.location) {
    staleReasonCounts.remoteContentLocationChanged += 1;
  }
  if (remoteChanges.contentFields?.summary) {
    staleReasonCounts.remoteContentSummaryChanged += 1;
  }
  recordRemoteContentLengths(staleReasonCounts, remoteChanges.contentFields);
  if (remoteChanges.time) {
    staleReasonCounts.remoteTimeChanged += 1;
  }
};

const tallyStaleReasons = (
  staleReasonsBySource: StaleReasonsBySource,
  sourceCalendarId: string | null,
  reasons: StaleReason[],
): void => {
  const tally = staleReasonsBySource.get(sourceCalendarId) ?? {};
  for (const reason of reasons) {
    tally[reason] = (tally[reason] ?? 0) + 1;
  }
  staleReasonsBySource.set(sourceCalendarId, tally);
};

const withReassignedOccurrences = (
  staleReasonsBySource: StaleReasonsBySource,
  reassignments: OccurrenceReassignment[],
): StaleReasonsBySource => {
  for (const { mapping } of reassignments) {
    tallyStaleReasons(staleReasonsBySource, mapping.sourceCalendarId, ["occurrence_reassigned"]);
  }
  return staleReasonsBySource;
};

const listStaleReasons = (localHashChanged: boolean, remoteChanges: RemoteStateChanges): StaleReason[] => {
  const flags: [StaleReason, boolean][] = [
    ["source_changed", localHashChanged],
    ["availability", remoteChanges.availability],
    ["content", remoteChanges.content],
    ["all_day", remoteChanges.contentFields?.allDay ?? false],
    ["description", remoteChanges.contentFields?.description ?? false],
    ["location", remoteChanges.contentFields?.location ?? false],
    ["summary", remoteChanges.contentFields?.summary ?? false],
    ["time", remoteChanges.time],
  ];
  return flags.filter(([, changed]) => changed).map(([reason]) => reason);
};

const identifyStaleMappings = (
  mappings: EventMapping[],
  localEventIds: Set<string>,
  remoteEventsByMappingId: Map<string, RemoteEvent>,
  localEventsById: Map<string, MaterializedSyncableEvent>,
  authoritativeMappingIds?: ReadonlySet<string>,
): StaleMappingResult => {
  const staleMappingIds: string[] = [];
  const staleMappedEventIds = new Set<string>();
  const staleRemoteMappings: EventMapping[] = [];
  const staleReasonCounts = createStaleReasonCounts();
  const staleReasonsBySource: StaleReasonsBySource = new Map();

  for (const mapping of mappings) {
    const syncEventId = getMappingSyncEventId(mapping);
    const localEventExists = localEventIds.has(syncEventId);
    const remoteEvent = remoteEventsByMappingId.get(mapping.id);
    const remoteReadCoversMapping = !authoritativeMappingIds
      || authoritativeMappingIds.has(mapping.id);
    if (localEventExists && !remoteEvent && remoteReadCoversMapping) {
      staleReasonCounts.remoteMissing += 1;
      tallyStaleReasons(staleReasonsBySource, mapping.sourceCalendarId, ["remote_missing"]);
      staleMappingIds.push(mapping.id);
      staleMappedEventIds.add(syncEventId);
      staleRemoteMappings.push(mapping);
      continue;
    }

    if (!localEventExists || !remoteEvent) {
      continue;
    }

    const localEvent = localEventsById.get(syncEventId);
    if (!localEvent) {
      continue;
    }

    const localEventHash = createSyncEventContentHash(localEvent);
    const localHashChanged = mapping.syncEventHash !== localEventHash;
    const remoteChanges = getRemoteStateChanges(mapping, localEvent, remoteEvent);
    const remoteStateChanged = remoteChanges.availability
      || remoteChanges.content
      || remoteChanges.time;

    if (localHashChanged || remoteStateChanged) {
      recordStaleReasons(staleReasonCounts, localHashChanged, remoteChanges);
      tallyStaleReasons(
        staleReasonsBySource,
        mapping.sourceCalendarId,
        listStaleReasons(localHashChanged, remoteChanges),
      );
      staleMappingIds.push(mapping.id);
      staleMappedEventIds.add(syncEventId);
      staleRemoteMappings.push(mapping);
    }
  }

  return {
    staleMappedEventIds,
    staleMappingIds,
    staleReasonCounts,
    staleReasonsBySource,
    staleRemoteMappings,
  };
};

const buildAddOperations = (
  localEvents: MaterializedSyncableEvent[],
  existingMappings: EventMapping[],
  staleMappedEventIds: Set<string>,
): SyncOperation[] => {
  const operations: SyncOperation[] = [];
  const mappingsBySyncEventId = new Map<string, EventMapping>();
  for (const mapping of existingMappings) {
    const syncEventId = getMappingSyncEventId(mapping);
    if (!mappingsBySyncEventId.has(syncEventId)) {
      mappingsBySyncEventId.set(syncEventId, mapping);
    }
  }

  for (const event of localEvents) {
    const existingMapping = mappingsBySyncEventId.get(event.id);
    const hasMapping = Boolean(existingMapping);
    const hasStaleMapping = staleMappedEventIds.has(event.id);

    if (!hasMapping || hasStaleMapping) {
      operations.push({
        event,
        type: "add",
        ...(hasStaleMapping && existingMapping && { staleMappingId: existingMapping.id }),
      });
    }
  }

  return operations;
};

const buildRemoveOperationsForMappings = (mappings: EventMapping[]): SyncOperation[] =>
  mappings.map((mapping) => ({
    deleteId: mapping.deleteIdentifier,
    mappingId: mapping.id,
    startTime: mapping.startTime,
    type: "remove",
    uid: mapping.destinationEventUid,
  }));

/*
 * A mapping written before delete identifiers were recorded stores the iCalUID, which
 * Google's delete endpoint does not accept: the destination provider spends a second
 * batch request resolving that UID back to an event id, doubling the rate-limit cost
 * of the delete. Reconciliation has just listed the remote copy, so its provider id is
 * already in hand and the lookup is only needed when no remote copy was matched.
 */
const resolveMappingDeleteId = (
  mapping: EventMapping,
  remoteEventsByMappingId: ReadonlyMap<string, RemoteEvent>,
): string => remoteEventsByMappingId.get(mapping.id)?.deleteId ?? mapping.deleteIdentifier;

const buildReplacementOperations = (
  mappings: EventMapping[],
  localEventsById: Map<string, MaterializedSyncableEvent>,
  remoteEventsByMappingId: ReadonlyMap<string, RemoteEvent>,
): SyncOperation[] => {
  const operations: SyncOperation[] = [];
  for (const mapping of mappings) {
    const event = localEventsById.get(getMappingSyncEventId(mapping));
    if (!event) {
      continue;
    }
    operations.push({
      deleteId: resolveMappingDeleteId(mapping, remoteEventsByMappingId),
      event,
      staleMappingId: mapping.id,
      type: "replace",
      uid: mapping.destinationEventUid,
    });
  }
  return operations;
};

const getOperationEventTime = (operation: SyncOperation): Date => {
  if (operation.type === "add" || operation.type === "replace") {
    return operation.event.startTime;
  }
  return operation.startTime;
};

const getOperationTypePriority = (operation: SyncOperation): number => {
  if (operation.type === "remove") {
    return 0;
  }
  return 1;
};

const sortOperationsByTime = (operations: SyncOperation[]): SyncOperation[] =>
  operations.toSorted((first, second) => {
    const timeDiff = getOperationEventTime(first).getTime() - getOperationEventTime(second).getTime();
    if (timeDiff !== 0) {
      return timeDiff;
    }
    return getOperationTypePriority(first) - getOperationTypePriority(second);
  });

const buildRemoveOperations = (
  existingMappings: EventMapping[],
  remoteEvents: RemoteEvent[],
  localEventIds: Set<string>,
  mappedRemoteIdentities: Set<string>,
  remoteEventsByMappingId: ReadonlyMap<string, RemoteEvent>,
  scope: ReconciliationScope,
): SyncOperation[] => {
  const operations: SyncOperation[] = [];

  for (const mapping of existingMappings) {
    /*
     * Both edges of the requested window retire a mapping. A mirror the window no
     * longer covers stops receiving updates, and a stale copy that never reflects a
     * rename, move, or deletion of its source reads as broken sync. The source event
     * itself is retained in Keeper's own store, so retiring the mirror narrows scope
     * rather than losing data.
     */
    const outsideCleanupWindow = !overlapsTimeWindow(
      mapping,
      scope.requestedWindow.timeMin,
      scope.requestedWindow.timeMax,
    );
    const insideAuthoritativeWindow = isInsideSourceAuthoritativeWindow(
      mapping,
      mapping.sourceCalendarId,
      scope,
    );
    /*
     * A series withheld for exceeding the occurrence budget is absent from the local
     * read for a technical limit, not because it is gone. Deleting its mirrors here
     * would mass-delete and then mass-re-add them the moment the window changes, so
     * the missing-source path leaves them alone. Window cleanup above still applies.
     */
    const isWithheldSeriesMapping = mapping.eventStateId !== null
      && Boolean(scope.withheldSourceEventStateIds?.has(mapping.eventStateId));
    if (
      outsideCleanupWindow
      || insideAuthoritativeWindow
        && !isWithheldSeriesMapping
        && !localEventIds.has(getMappingSyncEventId(mapping))
    ) {
      operations.push({
        deleteId: resolveMappingDeleteId(mapping, remoteEventsByMappingId),
        mappingId: mapping.id,
        startTime: mapping.startTime,
        type: "remove",
        uid: mapping.destinationEventUid,
      });
    }
  }

  const mappedDestinationUids = new Set(
    existingMappings.map((mapping) => mapping.destinationEventUid),
  );

  for (const remoteEvent of remoteEvents) {
    if (mappedRemoteIdentities.has(`${remoteEvent.uid}\u0000${remoteEvent.deleteId}`)) {
      continue;
    }

    if (!remoteEvent.isKeeperEvent) {
      continue;
    }

    if (scope.authoritativeMappingIds) {
      continue;
    }

    if (!scope.authoritativeWindow) {
      continue;
    }

    /*
     * An unmapped Keeper copy is untracked whether or not its source is still covered:
     * every live copy has a mapping, and the requested window has just been listed in
     * full. The sweep reaches back to the requested edge so copies stranded behind the
     * coverage start are retired, while a copy past the coverage end is left alone.
     * Behind the coverage start nothing re-adds a copy, so one whose uid a mapping still
     * claims is kept rather than guessed at.
     */
    const insideCoverage = overlapsTimeWindow(
      remoteEvent,
      scope.authoritativeWindow.timeMin,
      scope.authoritativeWindow.timeMax,
    );
    const behindCoverage = !insideCoverage && overlapsTimeWindow(
      remoteEvent,
      scope.requestedWindow.timeMin,
      scope.authoritativeWindow.timeMin,
    ) && !mappedDestinationUids.has(remoteEvent.uid);
    if (!insideCoverage && !behindCoverage) {
      continue;
    }

    operations.push({
      deleteId: remoteEvent.deleteId,
      startTime: remoteEvent.startTime,
      type: "remove",
      uid: remoteEvent.uid,
    });
  }

  return operations;
};

const computeSyncOperations = (
  localEvents: MaterializedSyncableEvent[],
  existingMappings: EventMapping[],
  remoteEvents: RemoteEvent[],
  scope: ReconciliationScope,
): ComputeSyncOperationsResult => {
  const authoritativeLocalEvents: MaterializedSyncableEvent[] = [];
  const activeMappings: EventMapping[] = [];
  authoritativeLocalEvents.push(...localEvents.filter((event) =>
    isInsideSourceAuthoritativeWindow(event, event.calendarId, scope)));
  activeMappings.push(...existingMappings.filter((mapping) =>
    isInsideSourceAuthoritativeWindow(mapping, mapping.sourceCalendarId, scope)));
  const localEventIds = new Set(authoritativeLocalEvents.map((event) => event.id));
  const localEventsById = new Map(authoritativeLocalEvents.map((event) => [event.id, event]));
  const remoteEventsByMappingId = matchRemoteEventsToMappings(existingMappings, remoteEvents);
  const occurrenceReassignments = pairReidentifiedMaterializedOccurrences(
    authoritativeLocalEvents,
    activeMappings,
    existingMappings,
  );
  const databaseOnlyReassignments: OccurrenceReassignment[] = [];
  const remoteReassignments: OccurrenceReassignment[] = [];
  for (const reassignment of occurrenceReassignments) {
    const { event, mapping } = reassignment;
    const remoteEvent = remoteEventsByMappingId.get(mapping.id);
    const mappingMatchesOccurrence = isSameSerializedSecond(mapping.startTime, event.startTime)
      && isSameSerializedSecond(mapping.endTime, event.endTime);
    const remoteStateIsVerifiable = typeof remoteEvent?.editableAvailability === "string"
      && typeof remoteEvent.editableContentHash === "string";
    if (
      remoteEvent
      && remoteStateIsVerifiable
      && mappingMatchesOccurrence
      && !hasRemoteStateChanged(mapping, event, remoteEvent)
    ) {
      databaseOnlyReassignments.push(reassignment);
    } else {
      remoteReassignments.push(reassignment);
    }
  }
  const reassignedMappingIds = new Set(
    occurrenceReassignments.map(({ mapping }) => mapping.id),
  );
  const reassignedEventIds = new Set(
    occurrenceReassignments.map(({ event }) => event.id),
  );
  const standardMappings = activeMappings.filter(
    (mapping) => !reassignedMappingIds.has(mapping.id),
  );
  const mappedRemoteIdentities = new Set(
    [...remoteEventsByMappingId.values()].map((remoteEvent) =>
      getRemoteIdentity(remoteEvent.uid, remoteEvent.deleteId)),
  );

  const {
    staleMappingIds,
    staleMappedEventIds,
    staleReasonCounts,
    staleReasonsBySource,
    staleRemoteMappings,
  } =
    identifyStaleMappings(
      standardMappings,
      localEventIds,
      remoteEventsByMappingId,
      localEventsById,
      scope.authoritativeMappingIds,
    );
  const staleMappingIdSet = new Set(staleMappingIds);
  const mappingUpdatesById = new Map<string, MappingUpdate>();
  for (const mapping of standardMappings) {
    const remoteEvent = remoteEventsByMappingId.get(mapping.id);
    const localEvent = localEventsById.get(getMappingSyncEventId(mapping));
    if (
      !staleMappingIdSet.has(mapping.id)
      && localEvent
      && remoteEvent
      && mapping.deleteIdentifier === mapping.destinationEventUid
      && remoteEvent.deleteId !== mapping.deleteIdentifier
    ) {
      mappingUpdatesById.set(mapping.id, {
        deleteIdentifier: remoteEvent.deleteId,
        endTime: localEvent.endTime,
        id: mapping.id,
        startTime: localEvent.startTime,
        syncEventHash: createSyncEventContentHash(localEvent),
        syncEventId: localEvent.id,
      });
    }
  }
  for (const { event, mapping } of databaseOnlyReassignments) {
    const remoteEvent = remoteEventsByMappingId.get(mapping.id);
    if (!remoteEvent) {
      continue;
    }
    mappingUpdatesById.set(mapping.id, {
      deleteIdentifier: remoteEvent.deleteId,
      endTime: event.endTime,
      id: mapping.id,
      startTime: event.startTime,
      syncEventHash: createSyncEventContentHash(event),
      syncEventId: event.id,
    });
  }

  const replacedEventIds = new Set(
    staleRemoteMappings.map((mapping) => getMappingSyncEventId(mapping)),
  );
  /*
   * Matched against every existing mapping, not just authoritative ones: a mapping
   * between recorded coverage and the requested edge would otherwise look unmapped
   * and be re-added, while its insert is dropped by the mapping uniqueness index
   * and the orphaned remote event is deleted on the next run, forever.
   */
  const addOperations = buildAddOperations(
    authoritativeLocalEvents,
    existingMappings,
    staleMappedEventIds,
  )
    .filter((operation) => operation.type !== "add"
      || !replacedEventIds.has(operation.event.id)
        && !reassignedEventIds.has(operation.event.id));
  const replacementOperations = buildReplacementOperations(
    staleRemoteMappings,
    localEventsById,
    remoteEventsByMappingId,
  );
  const reassignmentOperations: SyncOperation[] = remoteReassignments.map(({
    event,
    mapping,
  }) => ({
    deleteId: resolveMappingDeleteId(mapping, remoteEventsByMappingId),
    event,
    staleMappingId: mapping.id,
    type: "replace",
    uid: mapping.destinationEventUid,
  }));

  const removeOperations = buildRemoveOperations(
    existingMappings.filter((mapping) => !reassignedMappingIds.has(mapping.id)),
    remoteEvents,
    localEventIds,
    mappedRemoteIdentities,
    remoteEventsByMappingId,
    scope,
  );

  return {
    mappingUpdates: [...mappingUpdatesById.values()],
    operations: sortOperationsByTime([
      ...addOperations,
      ...removeOperations,
      ...replacementOperations,
      ...reassignmentOperations,
    ]),
    staleReasonCounts: {
      ...staleReasonCounts,
      occurrenceReassigned: remoteReassignments.length,
    },
    staleReasonsBySource: withReassignedOccurrences(staleReasonsBySource, remoteReassignments),
    staleMappingIds: [
      ...staleMappingIds,
      ...remoteReassignments.map(({ mapping }) => mapping.id),
    ],
  };
};

export {
  buildAddOperations,
  buildRemoveOperations,
  buildRemoveOperationsForMappings,
  buildReplacementOperations,
  computeSyncOperations,
  identifyStaleMappings,
  matchRemoteEventsToMappings,
  pairReidentifiedMaterializedOccurrences,
};
export type {
  ComputeSyncOperationsResult,
  MappingUpdate,
  OccurrenceReassignment,
  ReconciliationScope,
  StaleMappingResult,
  StaleReason,
  StaleReasonCounts,
  StaleReasonsBySource,
  StaleReasonTally,
};
