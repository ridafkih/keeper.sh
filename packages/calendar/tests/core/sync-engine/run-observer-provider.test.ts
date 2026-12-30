import type { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  guardSyncRunObserver,
  observeProviderWrites,
} from "../../../src/core/sync-engine/run-observer";
import type {
  ObservedProviderWrite,
  SyncRunObserver,
} from "../../../src/core/sync-engine/run-observer";
import type { CalendarSyncProvider } from "../../../src/core/sync-engine/types";
import type { MaterializedSyncableEvent } from "../../../src/core/types";

const EVENT: MaterializedSyncableEvent = {
  calendarId: "source-1",
  calendarName: "Source",
  calendarUrl: null,
  endTime: new Date("2026-03-15T10:00:00Z"),
  id: "ev-1",
  sourceEventUid: "uid-1",
  startTime: new Date("2026-03-15T09:00:00Z"),
  summary: "Event",
};

class QuotaExhaustedError extends Error {}

const createProvider = (overrides: Partial<CalendarSyncProvider> = {}): CalendarSyncProvider => ({
  deleteEvents: () => Promise.resolve([{ success: true }]),
  listRemoteEvents: () => Promise.resolve([]),
  pushEvents: () => Promise.resolve([{ remoteId: "remote-1", success: true }]),
  ...overrides,
});

const createWriteRecorder = () => {
  const writes: ObservedProviderWrite[] = [];
  const observer: SyncRunObserver = {
    decided: () => null,
    recorded: () => null,
    wrote: (write) => { writes.push(write); },
  };
  return { observer, writes };
};

const waitForSettledHandlers = (): Promise<void> => new Promise((resolve) => {
  setTimeout(resolve, 0);
});

const processEvents: EventEmitter = process;
const unhandledRejections: unknown[] = [];
const collectUnhandledRejection = (reason: unknown): void => {
  unhandledRejections.push(reason);
};

beforeEach(() => {
  unhandledRejections.length = 0;
  processEvents.on("unhandledRejection", collectUnhandledRejection);
});

afterEach(async () => {
  await waitForSettledHandlers();
  processEvents.off("unhandledRejection", collectUnhandledRejection);
  expect(unhandledRejections).toEqual([]);
});

describe("provider writes seen by an observer", () => {
  it("hands back the very promise each provider method returned", async () => {
    const pushed = Promise.resolve([{ remoteId: "remote-1", success: true }]);
    const updated = Promise.resolve([{ remoteId: "remote-1", success: true }]);
    const deleted = Promise.resolve([{ success: true }]);
    const { observer, writes } = createWriteRecorder();
    const observed = observeProviderWrites(createProvider({
      deleteEvents: () => deleted,
      pushEvents: () => pushed,
      updateEvents: () => updated,
    }), observer, "operation");
    const events = [EVENT];
    const updates = [{ deleteId: "delete-1", event: EVENT }];
    const deleteIds = ["delete-1"];

    expect(observed.pushEvents(events)).toBe(pushed);
    expect(observed.updateEvents?.(updates)).toBe(updated);
    expect(observed.deleteEvents(deleteIds)).toBe(deleted);
    await waitForSettledHandlers();

    expect(writes).toEqual([
      { events, kind: "push", outcome: { kind: "settled", results: await pushed }, phase: "operation", sequence: 0 },
      { kind: "update", outcome: { kind: "settled", results: await updated }, phase: "operation", sequence: 1, updates },
      { deleteIds, kind: "delete", outcome: { kind: "settled", results: await deleted }, phase: "operation", sequence: 2 },
    ]);
  });

  it("calls every method on the original provider", async () => {
    const receivers: unknown[] = [];
    const provider = createProvider({
      deleteEvents() {
        receivers.push(this);
        return Promise.resolve([]);
      },
      pushEvents() {
        receivers.push(this);
        return Promise.resolve([]);
      },
      updateEvents() {
        receivers.push(this);
        return Promise.resolve([]);
      },
    });
    const observed = observeProviderWrites(provider, createWriteRecorder().observer, "operation");

    await observed.pushEvents([]);
    await observed.updateEvents?.([]);
    await observed.deleteEvents([]);

    expect(receivers).toHaveLength(3);
    expect(receivers.every((receiver) => receiver === provider)).toBe(true);
  });

  it("passes a rejection on unchanged and reports only its class name", async () => {
    const failure = new QuotaExhaustedError("private details");
    const { observer, writes } = createWriteRecorder();
    const observed = observeProviderWrites(
      createProvider({ pushEvents: () => Promise.reject(failure) }),
      observer,
      "operation",
    );

    await expect(observed.pushEvents([EVENT])).rejects.toBe(failure);

    expect(writes.map(({ outcome }) => outcome)).toEqual([
      { errorName: "QuotaExhaustedError", kind: "rejected" },
    ]);
    expect(JSON.stringify(writes)).not.toContain("private details");
  });

  it("passes a synchronous throw on unchanged and reports it as a rejection", () => {
    const failure = new QuotaExhaustedError("thrown before any promise");
    const { observer, writes } = createWriteRecorder();
    const observed = observeProviderWrites(
      createProvider({ deleteEvents: () => { throw failure; } }),
      observer,
      "operation",
    );

    expect(() => observed.deleteEvents(["delete-1"])).toThrow(failure);
    expect(writes.map(({ outcome }) => outcome)).toEqual([
      { errorName: "QuotaExhaustedError", kind: "rejected" },
    ]);
  });

  it("survives a rejection whose value cannot be named", async () => {
    const failure = new Error("hostile");
    Object.defineProperty(failure, "constructor", { get: () => { throw new Error("unreadable"); } });
    const { observer, writes } = createWriteRecorder();
    const observed = observeProviderWrites(
      createProvider({ pushEvents: () => Promise.reject(failure) }),
      observer,
      "operation",
    );

    await expect(observed.pushEvents([EVENT])).rejects.toBe(failure);
    expect(writes[0]?.outcome).toEqual({ errorName: "UnnamedError", kind: "rejected" });
  });

  it("contains an unguarded observer that throws", async () => {
    const observed = observeProviderWrites(createProvider(), {
      decided: () => null,
      recorded: () => null,
      wrote: () => { throw new Error("observer failed"); },
    }, "operation");

    await expect(observed.pushEvents([EVENT])).resolves.toEqual([{ remoteId: "remote-1", success: true }]);
  });

  it("shares one call order between the operation and undo wrappers", async () => {
    const { observer, writes } = createWriteRecorder();
    const operation = observeProviderWrites(createProvider(), observer, "operation");
    const undo = observeProviderWrites(createProvider(), observer, "undo");

    await operation.pushEvents([EVENT]);
    await undo.deleteEvents(["delete-1"]);
    await operation.deleteEvents(["delete-2"]);

    expect(writes.map(({ kind, phase, sequence }) => [kind, phase, sequence])).toEqual([
      ["push", "operation", 0],
      ["delete", "undo", 1],
      ["delete", "operation", 2],
    ]);
  });

  it("numbers writes by when they were called, not by when they settled", async () => {
    const slow = Promise.withResolvers<{ success: boolean }[]>();
    const { observer, writes } = createWriteRecorder();
    const observed = observeProviderWrites(
      createProvider({ deleteEvents: () => slow.promise }),
      observer,
      "operation",
    );

    const deletion = observed.deleteEvents(["delete-1"]);
    await observed.pushEvents([EVENT]);
    slow.resolve([{ success: true }]);
    await deletion;

    expect(writes.map(({ kind, sequence }) => [kind, sequence])).toEqual([["push", 1], ["delete", 0]]);
  });

  it("does not invent an update capability the provider lacks", () => {
    const { observer } = createWriteRecorder();

    expect("updateEvents" in observeProviderWrites(createProvider(), observer, "operation")).toBe(false);
  });
});

describe("a guarded observer", () => {
  it("stops notifying after the first throw from any method", () => {
    const wrote = vi.fn();
    const recorded = vi.fn();
    const guarded = guardSyncRunObserver({
      decided: () => { throw new Error("observer failed"); },
      recorded,
      wrote,
    });

    guarded.recorded({ deletes: [], inserts: [] });
    guarded.decided({
      existingMappings: [],
      localEvents: [],
      mappingUpdates: [],
      operations: [],
      remoteEvents: [],
      scope: {
        authoritativeWindow: null,
        requestedWindow: { timeMax: new Date(1), timeMin: new Date(0) },
      },
      staleMappingIds: [],
      staleReasonCounts: {} as never,
    });
    guarded.recorded({ deletes: [], inserts: [] });
    guarded.wrote({
      deleteIds: [],
      kind: "delete",
      outcome: { kind: "settled", results: [] },
      phase: "operation",
      sequence: 0,
    });

    expect(recorded).toHaveBeenCalledTimes(1);
    expect(wrote).not.toHaveBeenCalled();
  });

  it("contains an observer that rejects instead of throwing", async () => {
    const recorded = vi.fn(() => Promise.reject(new Error("observer failed later")));
    const guarded = guardSyncRunObserver({ decided: () => null, recorded, wrote: () => null });

    guarded.recorded({ deletes: [], inserts: [] });
    await waitForSettledHandlers();
    guarded.recorded({ deletes: [], inserts: [] });

    expect(recorded).toHaveBeenCalledTimes(1);
  });
});
