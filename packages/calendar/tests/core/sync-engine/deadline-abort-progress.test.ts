import { describe, expect, it } from "vitest";
import { syncCalendar } from "../../../src/core/sync-engine/index";
import type { MaterializedSyncableEvent, PushResult } from "../../../src/core/types";
import type { EventMapping } from "../../../src/core/events/mappings";
import type { CalendarSyncProvider, PendingChanges } from "../../../src/core/sync-engine/types";
import type { SyncProgressUpdate } from "../../../src/core/sync/types";

const WINDOW = {
  timeMax: new Date("2100-01-01T00:00:00.000Z"),
  timeMin: new Date("2000-01-01T00:00:00.000Z"),
};
const START = new Date("2026-03-15T09:00:00Z");
const END = new Date("2026-03-15T10:00:00Z");

const makeEvents = (count: number): MaterializedSyncableEvent[] =>
  Array.from({ length: count }, (_value, index) => ({
    calendarId: "source-1",
    calendarName: "Source",
    calendarUrl: null,
    endTime: END,
    id: `event-${index}`,
    sourceEventUid: `uid-${index}`,
    startTime: START,
    summary: `Event ${index}`,
  }));

const makeMissingMappings = (events: MaterializedSyncableEvent[]): EventMapping[] =>
  events.map((event) => ({
    calendarId: "destination-1",
    deleteIdentifier: `remote-${event.id}`,
    destinationEventUid: `${event.id}@keeper.sh`,
    endTime: END,
    eventStateId: event.id,
    id: `mapping-${event.id}`,
    sourceCalendarId: "source-1",
    startTime: START,
    syncEventHash: null,
    syncEventId: event.id,
  }));

const accept = (events: MaterializedSyncableEvent[]): PushResult[] =>
  events.map((event) => ({ remoteId: `${event.id}@keeper.sh`, success: true }));

const refuse = (events: MaterializedSyncableEvent[]): PushResult[] =>
  events.map(() => ({ error: "Refused", statusCode: 403, success: false }));

interface RunOptions {
  abortOnPush?: number;
  events: MaterializedSyncableEvent[];
  existingMappings?: EventMapping[];
  respond: (events: MaterializedSyncableEvent[]) => PushResult[];
  thrown?: () => Error;
}

const run = (options: RunOptions) => {
  const flushes: PendingChanges[] = [];
  const progress: SyncProgressUpdate[] = [];
  const syncEvents: Record<string, unknown>[] = [];
  const controller = new AbortController();
  let pushCount = 0;
  const provider: CalendarSyncProvider = {
    deleteEvents: (ids) => Promise.resolve(ids.map(() => ({ success: true }))),
    listRemoteEvents: () => Promise.resolve([]),
    pushEvents: (events) => {
      pushCount += 1;
      if (pushCount === options.abortOnPush) {
        controller.abort();
        return Promise.reject(options.thrown?.() ?? controller.signal.reason);
      }
      return Promise.resolve(options.respond(events));
    },
  };
  const pending = syncCalendar({
    calendarId: "destination-1",
    flush: (changes) => {
      flushes.push(changes);
      return Promise.resolve();
    },
    isCurrent: () => Promise.resolve(!controller.signal.aborted),
    onProgress: (update) => progress.push(update),
    onSyncEvent: (event) => syncEvents.push(event),
    provider,
    readState: () => Promise.resolve({
      existingMappings: options.existingMappings ?? [],
      localEvents: options.events,
      remoteEvents: [],
    }),
    reconciliationScope: { authoritativeWindow: WINDOW, requestedWindow: WINDOW },
    userId: "user-1",
  });
  return { flushes, pending, progress, pushes: () => pushCount, syncEvents };
};

describe("a push aborted by the job deadline", () => {
  it("reports the chunks it saved instead of discarding the run", async () => {
    const { flushes, pending, progress, syncEvents } = run({
      abortOnPush: 3,
      events: makeEvents(150),
      respond: accept,
    });

    const result = await pending;

    expect(result).toMatchObject({ added: 100, addFailed: 0, savedOperations: 100 });
    expect(flushes.flatMap(({ inserts }) => inserts)).toHaveLength(100);
    expect(progress.at(-1)?.savedOperations).toBe(100);
    expect(syncEvents[0]).toMatchObject({ "flushed": true, "outcome": "superseded" });
  });

  it("reports refused replacements as processed but not saved", async () => {
    const events = makeEvents(150);
    const { flushes, pending, progress, syncEvents } = run({
      abortOnPush: 3,
      events,
      existingMappings: makeMissingMappings(events),
      respond: refuse,
    });

    const result = await pending;

    expect(result).toMatchObject({ added: 0, addFailed: 100, savedOperations: 0 });
    expect(flushes).toEqual([]);
    expect(progress.at(-1)).toMatchObject({ progress: { current: 200 }, savedOperations: 0 });
    expect(syncEvents[0]).toMatchObject({ "operation_errors.add.status.403": 100 });
  });

  it("still throws a failure that is not the abort", async () => {
    const { pending } = run({
      abortOnPush: 2,
      events: makeEvents(100),
      respond: accept,
      thrown: () => new Error("socket closed"),
    });

    await expect(pending).rejects.toThrow("socket closed");
  });
});

describe("a destination whose provider quota is exhausted", () => {
  it("stops after the first chunk that reports it", async () => {
    const { pending, pushes } = run({
      events: makeEvents(500),
      respond: (events) => events.map(() => ({
        error: "Calendar usage limits exceeded.",
        quotaExceeded: true,
        statusCode: 403,
        success: false,
      })),
    });

    expect(await pending).toMatchObject({ addFailed: 50, quotaExceeded: true });
    expect(pushes()).toBe(1);
  });
});
