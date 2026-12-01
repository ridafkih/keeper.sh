import { describe, expect, it } from "vitest";
import { createSyncEventContentHash } from "../../../src/core/events/content-hash";
import type { EventMapping } from "../../../src/core/events/mappings";
import { syncCalendar } from "../../../src/core/sync-engine/index";
import type { EventUpdate } from "../../../src/core/sync-engine/types";
import type {
  DeleteResult,
  MaterializedSyncableEvent,
  PushResult,
  RemoteEvent,
} from "../../../src/core/types";

const WINDOW = {
  timeMax: new Date("2100-01-01T00:00:00.000Z"),
  timeMin: new Date("2000-01-01T00:00:00.000Z"),
};

const LOCATION_REWRITTEN = {
  comparable: true as const,
  divergence: {
    allDay: false,
    description: false,
    end: false,
    lengths: {},
    location: true,
    start: false,
    summary: false,
  },
};

const makeEvent = (id: string, calendarId: string, summary = `Event ${id}`): MaterializedSyncableEvent => ({
  calendarId,
  calendarName: "Dana's Work Calendar",
  calendarUrl: null,
  endTime: new Date("2027-03-15T10:00:00Z"),
  eventStateId: id,
  id,
  sourceEventUid: `uid-${id}`,
  startTime: new Date("2027-03-15T09:00:00Z"),
  summary,
});

const makeMapping = (
  id: string,
  event: MaterializedSyncableEvent,
  syncEventHash: string,
): EventMapping => ({
  calendarId: "destination",
  deleteIdentifier: `mirror-${event.id}`,
  destinationEventUid: `mirror-${event.id}`,
  endTime: event.endTime,
  eventStateId: event.id,
  id,
  sourceCalendarId: event.calendarId,
  startTime: event.startTime,
  syncEventHash,
  syncEventId: event.id,
});

const makeRemote = (mapping: EventMapping): RemoteEvent => ({
  deleteId: mapping.deleteIdentifier,
  endTime: mapping.endTime,
  isKeeperEvent: true,
  startTime: mapping.startTime,
  uid: mapping.destinationEventUid,
});

describe("destination run record", () => {
  it("records every write with its source, its mirror and the fields the provider changed", async () => {
    const created = makeEvent("created", "source-a");
    const unchanged = makeEvent("unchanged", "source-a");
    const edited = makeEvent("edited", "source-b", "Renamed at the source");
    const removedSource = makeEvent("removed", "source-a");

    const unchangedMapping = makeMapping("mapping-unchanged", unchanged, createSyncEventContentHash(unchanged));
    const editedMapping = makeMapping("mapping-edited", edited, "stale-hash");
    const removedMapping = makeMapping("mapping-removed", removedSource, "any-hash");
    const existingMappings = [unchangedMapping, editedMapping, removedMapping];

    const provider = {
      deleteEvents: (ids: string[]): Promise<DeleteResult[]> =>
        Promise.resolve(ids.map(() => ({ success: true }))),
      listRemoteEvents: (): Promise<RemoteEvent[]> => Promise.resolve([]),
      pushEvents: (events: MaterializedSyncableEvent[]): Promise<PushResult[]> =>
        Promise.resolve(events.map((event) => ({
          deleteId: `mirror-${event.id}`,
          echo: LOCATION_REWRITTEN,
          remoteId: `mirror-${event.id}`,
          success: true,
        }))),
      updateEvents: (updates: EventUpdate[]): Promise<PushResult[]> =>
        Promise.resolve(updates.map((update) => ({
          deleteId: update.deleteId,
          remoteId: update.deleteId,
          success: true,
        }))),
    };

    const result = await syncCalendar({
      calendarId: "destination",
      flush: () => Promise.resolve(),
      isCurrent: () => Promise.resolve(true),
      provider,
      readState: () => Promise.resolve({
        existingMappings,
        localEvents: [created, unchanged, edited],
        remoteEvents: existingMappings.map((mapping) => makeRemote(mapping)),
      }),
      reconciliationScope: { authoritativeWindow: WINDOW, requestedWindow: WINDOW },
      userId: "user-1",
    });

    expect(result.run.writes.toSorted((first, second) => first.operation.localeCompare(second.operation)))
      .toEqual([
        {
          destinationUid: "mirror-created",
          echoDiffFields: ["location"],
          mirrorOf: "created",
          operation: "create",
          sourceCalendarId: "source-a",
        },
        {
          destinationUid: "mirror-removed",
          echoDiffFields: [],
          mirrorOf: "removed",
          operation: "delete",
          sourceCalendarId: "source-a",
        },
        {
          destinationUid: "mirror-edited",
          echoDiffFields: [],
          mirrorOf: "edited",
          operation: "update",
          sourceCalendarId: "source-b",
        },
      ]);
    expect(result.run.staleReasonsBySource.get("source-b")).toEqual({ source_changed: 1 });
    expect(result.run.staleReasonsBySource.has("source-a")).toBe(false);
    expect(result.run.touchedMappingIds).toEqual(new Set(["mapping-edited", "mapping-removed"]));
  });
});
