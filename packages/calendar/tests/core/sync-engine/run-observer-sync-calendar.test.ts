import { describe, expect, it } from "vitest";
import { syncCalendar } from "../../../src/core/sync-engine/index";
import type { SyncCalendarOptions } from "../../../src/core/sync-engine/index";
import type {
  ObservedProviderWrite,
  SyncRunDecision,
  SyncRunObserver,
} from "../../../src/core/sync-engine/run-observer";
import type {
  CalendarSyncProvider,
  EventUpdate,
  PendingChanges,
} from "../../../src/core/sync-engine/types";
import type { EventMapping } from "../../../src/core/events/mappings";
import type { MaterializedSyncableEvent, RemoteEvent } from "../../../src/core/types";
import { createSyncEventContentHash } from "../../../src/core/events/content-hash";

const WINDOW = {
  timeMax: new Date("2100-01-01T00:00:00.000Z"),
  timeMin: new Date("2000-01-01T00:00:00.000Z"),
};
const SCOPE = { authoritativeWindow: WINDOW, requestedWindow: WINDOW };

const makeEvent = (id: string, hour: number): MaterializedSyncableEvent => ({
  calendarId: "source-1",
  calendarName: "Source",
  calendarUrl: null,
  endTime: new Date(Date.UTC(2026, 2, 15, hour + 1)),
  id,
  sourceEventUid: `uid-${id}`,
  startTime: new Date(Date.UTC(2026, 2, 15, hour)),
  summary: `Event ${id}`,
});

const makeMapping = (event: MaterializedSyncableEvent, syncEventHash: string): EventMapping => ({
  calendarId: "destination-1",
  deleteIdentifier: `delete-${event.id}`,
  destinationEventUid: `remote-${event.id}`,
  endTime: event.endTime,
  eventStateId: event.id,
  id: `mapping-${event.id}`,
  sourceCalendarId: event.calendarId,
  startTime: event.startTime,
  syncEventHash,
  syncEventId: event.id,
});

const makeRemote = (event: MaterializedSyncableEvent, deleteId = `delete-${event.id}`): RemoteEvent => ({
  deleteId,
  endTime: event.endTime,
  isKeeperEvent: true,
  startTime: event.startTime,
  uid: `remote-${event.id}`,
});

const steady = makeEvent("steady", 1);
const edited = makeEvent("edited", 3);
const fallback = makeEvent("fallback", 5);
const removed = makeEvent("removed", 7);
const added = makeEvent("added", 9);

const steadyMappingWithoutDeleteId: EventMapping = {
  ...makeMapping(steady, createSyncEventContentHash(steady)),
  deleteIdentifier: `remote-${steady.id}`,
};

const createState = () => ({
  existingMappings: [
    steadyMappingWithoutDeleteId,
    makeMapping(edited, "hash-before-edit"),
    makeMapping(fallback, "hash-before-edit"),
    makeMapping(removed, createSyncEventContentHash(removed)),
  ],
  localEvents: [steady, edited, fallback, added],
  remoteEvents: [
    makeRemote(steady, "delete-learned"),
    makeRemote(edited),
    makeRemote(fallback),
    makeRemote(removed),
  ],
});

const freezeDeep = <Value>(value: Value): Value => {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const nested of Object.values(value)) {
      freezeDeep(nested);
    }
  }
  return value;
};

const dropDurations = (event: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(event).filter(([field]) => !field.endsWith("duration_ms")));

const createHarness = (overrides: Partial<CalendarSyncProvider> = {}) => {
  const trace: [string, unknown][] = [];
  const syncEvents: Record<string, unknown>[] = [];
  const provider: CalendarSyncProvider = {
    deleteEvents: (deleteIds) => {
      trace.push(["delete", deleteIds]);
      return Promise.resolve(deleteIds.map(() => ({ success: true })));
    },
    getSyncDiagnostics: () => ({ "provider.request_count": 4 }),
    getThrottleMetrics: () => ({ retryAfterMs: 20, retryCount: 1 }),
    listRemoteEvents: () => Promise.resolve([]),
    pushEvents: (events) => {
      trace.push(["push", events.map(({ id }) => id)]);
      return Promise.resolve(events.map(({ id }) => ({
        deleteId: `delete-new-${id}`,
        remoteId: `remote-new-${id}`,
        success: true,
      })));
    },
    updateEvents: (updates: EventUpdate[]) => {
      trace.push(["update", updates.map(({ deleteId }) => deleteId)]);
      return Promise.resolve(updates.map(({ event }) => {
        if (event.id === "fallback") {
          return { error: "precondition failed", statusCode: 412, success: false };
        }
        return { remoteId: `remote-${event.id}`, success: true };
      }));
    },
    ...overrides,
  };
  const options: SyncCalendarOptions = {
    calendarId: "destination-1",
    flush: (changes) => {
      trace.push(["flush", structuredClone(changes)]);
      return Promise.resolve();
    },
    isCurrent: () => {
      trace.push(["current", null]);
      return Promise.resolve(true);
    },
    onProgress: (update) => { trace.push(["progress", update]); },
    onSyncEvent: (event) => { syncEvents.push(event); },
    provider,
    readState: () => Promise.resolve(createState()),
    reconciliationScope: SCOPE,
    userId: "user-1",
  };
  return { options, syncEvents, trace };
};

const createRecordingObserver = () => {
  const order: string[] = [];
  const decisions: SyncRunDecision[] = [];
  const writes: ObservedProviderWrite[] = [];
  const recorded: PendingChanges[] = [];
  const observer: SyncRunObserver = {
    decided: (decision) => {
      order.push("decided");
      decisions.push(decision);
    },
    recorded: (changes) => {
      order.push("recorded");
      recorded.push(changes);
    },
    wrote: (write) => {
      order.push(`${write.phase}:${write.kind}`);
      writes.push(write);
    },
  };
  return { decisions, observer, order, recorded, writes };
};

const refuse = (): never => {
  throw new Error("observer failed");
};

const runFixture = async (observer?: SyncRunObserver) => {
  const { options, syncEvents, trace } = createHarness();
  const result = await syncCalendar({ ...options, ...(observer && { observer }) });
  return { result, syncEvents: syncEvents.map((event) => dropDurations(event)), trace };
};

describe("a live run with an observer attached", () => {
  it("behaves the same without an observer, with one, and with one that always throws", async () => {
    const unobserved = await runFixture();
    const { observer, order } = createRecordingObserver();
    const observed = await runFixture(observer);

    expect(unobserved.trace.map(([step]) => step)).toEqual(
      expect.arrayContaining(["push", "update", "delete", "flush", "progress"]),
    );
    expect(order.length).toBeGreaterThan(0);
    expect(observed).toEqual(unobserved);

    for (const throwing of [
      { decided: refuse, recorded: refuse, wrote: refuse },
      { ...observer, wrote: refuse },
      { ...observer, recorded: refuse },
    ]) {
      expect(await runFixture(throwing)).toEqual(unobserved);
    }
  });

  it("reports the decision, every write and every flush in the order they happened", async () => {
    const { decisions, observer, order, recorded, writes } = createRecordingObserver();
    const { options, trace } = createHarness();
    const state = createState();
    await syncCalendar({ ...options, observer, readState: () => Promise.resolve(state) });

    expect(order).toEqual([
      "decided",
      "operation:delete",
      "recorded",
      "operation:update",
      "recorded",
      "operation:delete",
      "operation:push",
      "recorded",
      "operation:push",
      "recorded",
      "recorded",
    ]);
    expect(writes.map(({ sequence }) => sequence)).toEqual([0, 1, 2, 3, 4]);
    expect(recorded).toEqual(trace.filter(([step]) => step === "flush").map(([, changes]) => changes));

    expect(decisions).toHaveLength(1);
    expect(decisions[0]?.existingMappings).toBe(state.existingMappings);
    expect(decisions[0]?.remoteEvents).toBe(state.remoteEvents);
    expect(decisions[0]?.scope).toBe(SCOPE);
    expect(decisions[0]?.localEvents[0]).toBe(state.localEvents[0]);
    expect(decisions[0]?.operations.map(({ type }) => type)).toEqual(["replace", "replace", "remove", "add"]);
    expect(decisions[0]?.mappingUpdates.map(({ deleteIdentifier }) => deleteIdentifier)).toEqual(["delete-learned"]);
    expect(decisions[0]?.staleReasonCounts.localHashChanged).toBe(2);
  });

  it("reports the decision of a run that finds nothing to do", async () => {
    const { decisions, observer, order } = createRecordingObserver();
    const { options } = createHarness();
    await syncCalendar({
      ...options,
      observer,
      readState: () => Promise.resolve({ existingMappings: [], localEvents: [], remoteEvents: [] }),
    });

    expect(order).toEqual(["decided"]);
    expect(decisions[0]?.operations).toEqual([]);
  });

  it("reports nothing when the run was superseded before it compared", async () => {
    const { observer, order } = createRecordingObserver();
    const { options } = createHarness();
    await syncCalendar({ ...options, isCurrent: () => Promise.resolve(false), observer });

    expect(order).toEqual([]);
  });

  it("normalizes on the original provider once per event and reports the normalized events", async () => {
    const { decisions, observer } = createRecordingObserver();
    const receivers: unknown[] = [];
    const { options } = createHarness({
      normalizeEvent(event) {
        receivers.push(this);
        return { ...event, summary: "normalized" };
      },
    });
    await syncCalendar({ ...options, observer });

    expect(receivers).toHaveLength(createState().localEvents.length);
    expect(receivers.every((receiver) => receiver === options.provider)).toBe(true);
    expect(decisions[0]?.localEvents.every(({ summary }) => summary === "normalized")).toBe(true);
  });

  it("still replaces through delete and add when the provider cannot update", async () => {
    const { observer, order } = createRecordingObserver();
    const { options } = createHarness();
    const { updateEvents: _updateEvents, ...provider } = options.provider;
    await syncCalendar({ ...options, observer, provider });

    expect(order).not.toContain("operation:update");
    expect(order.filter((step) => step === "operation:delete")).toHaveLength(2);
  });

  it("runs to completion over deeply frozen state", async () => {
    const { observer } = createRecordingObserver();
    const { options, trace } = createHarness();
    const unfrozen = await runFixture();
    const result = await syncCalendar({
      ...options,
      observer,
      readState: () => Promise.resolve(freezeDeep(createState())),
    });

    expect(result).toEqual(unfrozen.result);
    expect(trace).toEqual(unfrozen.trace);
  });
});

describe("a run whose flush fails while observed", () => {
  const failure = new Error("mapping store unavailable");

  it("reports the undo deletes, records nothing and fails with the same error", async () => {
    const { observer, order, writes } = createRecordingObserver();
    const { options, syncEvents } = createHarness();

    await expect(syncCalendar({
      ...options,
      flush: () => Promise.reject(failure),
      observer,
      readState: () => Promise.resolve({ existingMappings: [], localEvents: [added], remoteEvents: [] }),
    })).rejects.toBe(failure);

    expect(order).toEqual(["decided", "operation:push", "undo:delete"]);
    expect(writes[1]).toMatchObject({ deleteIds: ["delete-new-added"], phase: "undo", sequence: 1 });
    expect(syncEvents[0]?.["events.unrecorded_deleted"]).toBe(1);
  });

  it("reports an undo delete the provider rejected", async () => {
    const { observer, writes } = createRecordingObserver();
    const { options, syncEvents } = createHarness({
      deleteEvents: () => Promise.reject(new TypeError("provider unavailable")),
    });

    await expect(syncCalendar({
      ...options,
      flush: () => Promise.reject(failure),
      observer,
      readState: () => Promise.resolve({ existingMappings: [], localEvents: [added], remoteEvents: [] }),
    })).rejects.toBe(failure);

    expect(writes[1]?.outcome).toEqual({ errorName: "TypeError", kind: "rejected" });
    expect(syncEvents[0]?.["events.unrecorded_delete_failed"]).toBe(1);
  });

  it("does not report a mapping flush that failed", async () => {
    const { decisions, observer, order } = createRecordingObserver();
    const { options } = createHarness();

    await expect(syncCalendar({
      ...options,
      flush: () => Promise.reject(failure),
      observer,
      readState: () => Promise.resolve({
        existingMappings: [steadyMappingWithoutDeleteId],
        localEvents: [steady],
        remoteEvents: [makeRemote(steady, "delete-learned")],
      }),
    })).rejects.toBe(failure);

    expect(decisions[0]?.mappingUpdates).toHaveLength(1);
    expect(order).toEqual(["decided"]);
  });
});
