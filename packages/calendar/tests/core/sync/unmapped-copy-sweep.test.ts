import { describe, expect, it } from "vitest";
import { computeSyncOperations } from "../../../src/core/sync/operations";
import type { ReconciliationScope } from "../../../src/core/sync/operations";
import type { EventMapping } from "../../../src/core/events/mappings";
import type { MaterializedSyncableEvent, RemoteEvent, SyncOperation } from "../../../src/core/types";

const SOURCE_CALENDAR_ID = "source-calendar-id";

const REQUESTED_WINDOW = {
  timeMax: new Date("2028-12-03T00:00:00.000Z"),
  timeMin: new Date("2026-11-03T00:00:00.000Z"),
};

const FULL_COVERAGE: ReconciliationScope = {
  authoritativeSourceWindows: new Map([[SOURCE_CALENDAR_ID, {
    timeMax: new Date("2028-11-29T00:00:00.000Z"),
    timeMin: REQUESTED_WINDOW.timeMin,
  }]]),
  authoritativeWindow: {
    timeMax: new Date("2028-11-29T00:00:00.000Z"),
    timeMin: REQUESTED_WINDOW.timeMin,
  },
  configuredSourceCalendarIds: new Set([SOURCE_CALENDAR_ID]),
  requestedWindow: REQUESTED_WINDOW,
};

const LAGGING_COVERAGE_START = new Date("2026-11-20T00:00:00.000Z");

const LAGGING_COVERAGE: ReconciliationScope = {
  authoritativeSourceWindows: new Map([[SOURCE_CALENDAR_ID, {
    timeMax: new Date("2028-11-29T00:00:00.000Z"),
    timeMin: LAGGING_COVERAGE_START,
  }]]),
  authoritativeWindow: {
    timeMax: new Date("2028-11-29T00:00:00.000Z"),
    timeMin: LAGGING_COVERAGE_START,
  },
  configuredSourceCalendarIds: new Set([SOURCE_CALENDAR_ID]),
  requestedWindow: REQUESTED_WINDOW,
};

const createRemoteEvent = (overrides: Partial<RemoteEvent>): RemoteEvent => ({
  deleteId: "remote-delete-id",
  endTime: new Date("2026-12-03T17:00:00.000Z"),
  isKeeperEvent: false,
  startTime: new Date("2026-12-03T16:00:00.000Z"),
  uid: "remote-uid",
  ...overrides,
});

const createLocalEvent = (
  overrides: Partial<MaterializedSyncableEvent>,
): MaterializedSyncableEvent => ({
  calendarId: SOURCE_CALENDAR_ID,
  calendarName: "Source",
  calendarUrl: null,
  endTime: new Date("2026-12-04T17:00:00.000Z"),
  id: "live-event-state",
  isPrivate: true,
  sourceEventUid: "live-source-uid",
  startTime: new Date("2026-12-04T16:00:00.000Z"),
  summary: "Source",
  ...overrides,
});

const createMapping = (overrides: Partial<EventMapping>): EventMapping => ({
  calendarId: "destination-calendar-id",
  deleteIdentifier: "mapped-delete-id",
  destinationEventUid: "mapped-uid",
  endTime: new Date("2026-12-04T17:00:00.000Z"),
  eventStateId: "live-event-state",
  id: "live-mapping",
  sourceCalendarId: SOURCE_CALENDAR_ID,
  startTime: new Date("2026-12-04T16:00:00.000Z"),
  syncEventHash: "hash",
  syncEventId: "live-event-state",
  ...overrides,
});

const removals = (operations: SyncOperation[]) =>
  operations.filter((operation) => operation.type === "remove");

const liveEvent = createLocalEvent({});
const liveMapping = createMapping({});
const liveCopy = createRemoteEvent({
  deleteId: "mapped-delete-id",
  endTime: liveEvent.endTime,
  isKeeperEvent: true,
  startTime: liveEvent.startTime,
  uid: "mapped-uid",
});
const nativeOriginal = createRemoteEvent({
  deleteId: "native-delete-id",
  uid: "native-uid",
});

describe("the unmapped Keeper copy sweep on a fully listed destination", () => {
  it("removes a tagged copy with no mapping inside the covered window", () => {
    const strandedCopy = createRemoteEvent({
      deleteId: "stranded-delete-id",
      isKeeperEvent: true,
      uid: "stranded-uid",
    });

    const { operations } = computeSyncOperations(
      [liveEvent],
      [liveMapping],
      [liveCopy, nativeOriginal, strandedCopy],
      FULL_COVERAGE,
    );

    expect(removals(operations)).toEqual([{
      deleteId: "stranded-delete-id",
      startTime: strandedCopy.startTime,
      type: "remove",
      uid: "stranded-uid",
    }]);
  });

  it("removes a copy whose source was deleted and whose mapping lost its event state", () => {
    const tombstone = createMapping({
      deleteIdentifier: "tombstone-delete-id",
      destinationEventUid: "tombstone-uid",
      endTime: new Date("2026-12-03T17:00:00.000Z"),
      eventStateId: null,
      id: "tombstone-mapping",
      startTime: new Date("2026-12-03T16:00:00.000Z"),
      syncEventId: "deleted-event-state",
    });
    const tombstonedCopy = createRemoteEvent({
      deleteId: "tombstone-delete-id",
      isKeeperEvent: true,
      uid: "tombstone-uid",
    });

    const { operations } = computeSyncOperations(
      [liveEvent],
      [liveMapping, tombstone],
      [liveCopy, nativeOriginal, tombstonedCopy],
      FULL_COVERAGE,
    );

    expect(removals(operations)).toEqual([{
      deleteId: "tombstone-delete-id",
      mappingId: "tombstone-mapping",
      startTime: tombstone.startTime,
      type: "remove",
      uid: "tombstone-uid",
    }]);
  });

  it("keeps a tagged copy that still maps to a live source event", () => {
    const { operations } = computeSyncOperations(
      [liveEvent],
      [liveMapping],
      [liveCopy, nativeOriginal],
      FULL_COVERAGE,
    );

    expect(removals(operations)).toEqual([]);
  });

  it("never removes an untagged event with no mapping", () => {
    const { operations } = computeSyncOperations([], [], [nativeOriginal], FULL_COVERAGE);

    expect(removals(operations)).toEqual([]);
  });
});

describe("the unmapped Keeper copy sweep behind a lagging coverage start", () => {
  const bandCopy = createRemoteEvent({
    deleteId: "band-copy-delete-id",
    endTime: new Date("2026-11-10T17:00:00.000Z"),
    isKeeperEvent: true,
    startTime: new Date("2026-11-10T16:00:00.000Z"),
    uid: "band-copy-uid",
  });
  const bandNative = createRemoteEvent({
    deleteId: "band-native-delete-id",
    endTime: new Date("2026-11-10T17:00:00.000Z"),
    startTime: new Date("2026-11-10T16:00:00.000Z"),
    uid: "band-native-uid",
  });

  it("removes a tagged unmapped copy between the requested edge and the coverage start", () => {
    const { operations } = computeSyncOperations([], [], [bandCopy], LAGGING_COVERAGE);

    expect(removals(operations)).toEqual([{
      deleteId: "band-copy-delete-id",
      startTime: bandCopy.startTime,
      type: "remove",
      uid: "band-copy-uid",
    }]);
  });

  it("never removes an untagged event in that band", () => {
    const { operations } = computeSyncOperations([], [], [bandNative], LAGGING_COVERAGE);

    expect(removals(operations)).toEqual([]);
  });

  it("keeps a mapped copy in that band", () => {
    const bandMapping = createMapping({
      deleteIdentifier: "band-copy-delete-id",
      destinationEventUid: "band-copy-uid",
      endTime: bandCopy.endTime,
      id: "band-mapping",
      startTime: bandCopy.startTime,
      syncEventId: "band-event-state",
    });

    const { operations } = computeSyncOperations([], [bandMapping], [bandCopy], LAGGING_COVERAGE);

    expect(removals(operations)).toEqual([]);
  });

  it("keeps an unmatched copy in that band whose uid a mapping still claims", () => {
    const legacyMapping = createMapping({
      deleteIdentifier: "band-copy-uid",
      destinationEventUid: "band-copy-uid",
      endTime: bandCopy.endTime,
      id: "legacy-band-mapping",
      startTime: bandCopy.startTime,
      syncEventId: "band-event-state",
    });
    const sharedUidCopy = { ...bandCopy, deleteId: "second-band-copy-delete-id" };

    const { operations } = computeSyncOperations(
      [],
      [legacyMapping],
      [bandCopy, sharedUidCopy],
      LAGGING_COVERAGE,
    );

    expect(removals(operations)).toEqual([]);
  });

  it("leaves the band alone when source coverage is unverified", () => {
    const { operations } = computeSyncOperations([], [], [bandCopy], {
      ...LAGGING_COVERAGE,
      authoritativeWindow: null,
    });

    expect(removals(operations)).toEqual([]);
  });

  it("leaves the band alone when the read only looked up mapped copies", () => {
    const { operations } = computeSyncOperations([], [], [bandCopy], {
      ...LAGGING_COVERAGE,
      authoritativeMappingIds: new Set(),
    });

    expect(removals(operations)).toEqual([]);
  });

  it("leaves a tagged unmapped copy past the coverage end alone", () => {
    const futureCopy = createRemoteEvent({
      deleteId: "future-copy-delete-id",
      endTime: new Date("2028-12-01T17:00:00.000Z"),
      isKeeperEvent: true,
      startTime: new Date("2028-12-01T16:00:00.000Z"),
      uid: "future-copy-uid",
    });

    const { operations } = computeSyncOperations([], [], [futureCopy], LAGGING_COVERAGE);

    expect(removals(operations)).toEqual([]);
  });
});
