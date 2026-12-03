import { describe, expect, it } from "vitest";
import { syncCalendar } from "../../../src/core/sync-engine/index";
import { createSyncEventContentHash } from "../../../src/core/events/content-hash";
import type { CalendarSyncProvider, EventUpdate, PendingChanges } from "../../../src/core/sync-engine/types";
import type { EventMapping, MaterializedSyncableEvent, RemoteEvent } from "../../../src/index";

const WINDOW = {
  timeMax: new Date("2100-01-01T00:00:00.000Z"),
  timeMin: new Date("2000-01-01T00:00:00.000Z"),
};

interface StoredCopy {
  deleteId: string;
  endTime: Date;
  ownerTag: string | null;
  startTime: Date;
  uid: string;
}

interface SharedCalendar {
  copies: Map<string, StoredCopy>;
  nextId: () => string;
}

const createSharedCalendar = (): SharedCalendar => {
  let counter = 0;
  return {
    copies: new Map(),
    nextId: () => {
      counter += 1;
      return `remote-${counter}`;
    },
  };
};

const buildEvent = (id: string, hour: number): MaterializedSyncableEvent => ({
  calendarId: `source-of-${id}`,
  calendarName: "Source",
  calendarUrl: null,
  endTime: new Date(Date.UTC(2027, 2, 8, hour + 1)),
  id,
  sourceEventUid: `source-uid-${id}`,
  startTime: new Date(Date.UTC(2027, 2, 8, hour)),
  summary: `Event ${id}`,
});

const deriveUid = (event: MaterializedSyncableEvent): string => `${event.id}:shared-calendar@keeper.sh`;

interface Destination {
  calendarId: string;
  claims: EventUpdate[];
  deletedIds: string[];
  mappings: EventMapping[];
  pushedUids: string[];
  run: () => Promise<void>;
}

const createDestination = (
  calendar: SharedCalendar,
  calendarId: string,
  localEvents: MaterializedSyncableEvent[],
  remoteCalendarShared = true,
): Destination => {
  const mappings: EventMapping[] = [];
  const claims: EventUpdate[] = [];
  const deletedIds: string[] = [];
  const pushedUids: string[] = [];

  const provider: CalendarSyncProvider = {
    claimEvents: (updates) => {
      claims.push(...updates);
      return Promise.resolve(updates.map(({ deleteId, event }) => {
        const copy = calendar.copies.get(deleteId);
        if (!copy) {
          return { error: "gone", success: false };
        }
        copy.ownerTag = calendarId;
        return { deleteId, remoteId: deriveUid(event), success: true };
      }));
    },
    deleteEvents: (eventIds) => {
      deletedIds.push(...eventIds);
      for (const eventId of eventIds) {
        calendar.copies.delete(eventId);
      }
      return Promise.resolve(eventIds.map(() => ({ success: true })));
    },
    deriveEventUids: (event) => [deriveUid(event)],
    listRemoteEvents: () => Promise.resolve([...calendar.copies.values()].map((copy): RemoteEvent => ({
      deleteId: copy.deleteId,
      endTime: copy.endTime,
      isKeeperEvent: true,
      ownerTag: copy.ownerTag,
      startTime: copy.startTime,
      uid: copy.uid,
    }))),
    ownerTag: calendarId,
    pushEvents: (events) => Promise.resolve(events.map((event) => {
      const uid = deriveUid(event);
      const deleteId = calendar.nextId();
      pushedUids.push(uid);
      calendar.copies.set(deleteId, {
        deleteId,
        endTime: event.endTime,
        ownerTag: calendarId,
        startTime: event.startTime,
        uid,
      });
      return { deleteId, remoteId: uid, success: true as const };
    })),
  };

  const flush = (changes: PendingChanges): Promise<void> => {
    for (const insert of changes.inserts) {
      mappings.push({
        calendarId: insert.calendarId,
        deleteIdentifier: insert.deleteIdentifier,
        destinationEventUid: insert.destinationEventUid,
        endTime: insert.endTime,
        eventStateId: insert.eventStateId,
        id: `${calendarId}-mapping-${mappings.length}`,
        sourceCalendarId: insert.sourceCalendarId,
        startTime: insert.startTime,
        syncEventHash: insert.syncEventHash,
        syncEventId: insert.syncEventId,
      });
    }
    for (const deleted of changes.deletes) {
      const index = mappings.findIndex((mapping) => mapping.id === deleted);
      if (index !== -1) {
        mappings.splice(index, 1);
      }
    }
    return Promise.resolve();
  };

  const run = async (): Promise<void> => {
    await syncCalendar({
      calendarId,
      flush,
      isCurrent: () => Promise.resolve(true),
      provider,
      readState: async () => ({
        existingMappings: [...mappings],
        localEvents,
        remoteEvents: await provider.listRemoteEvents(WINDOW),
      }),
      reconciliationScope: { authoritativeWindow: WINDOW, remoteCalendarShared, requestedWindow: WINDOW },
      userId: `user-of-${calendarId}`,
    });
  };

  return { calendarId, claims, deletedIds, mappings, pushedUids, run };
};

const seedLegacyCopy = (
  calendar: SharedCalendar,
  destination: Destination,
  event: MaterializedSyncableEvent,
): void => {
  const deleteId = calendar.nextId();
  const uid = deriveUid(event);
  calendar.copies.set(deleteId, {
    deleteId,
    endTime: event.endTime,
    ownerTag: null,
    startTime: event.startTime,
    uid,
  });
  destination.mappings.push({
    calendarId: destination.calendarId,
    deleteIdentifier: deleteId,
    destinationEventUid: uid,
    endTime: event.endTime,
    eventStateId: event.id,
    id: `${destination.calendarId}-legacy-${event.id}`,
    sourceCalendarId: event.calendarId,
    startTime: event.startTime,
    syncEventHash: createSyncEventContentHash(event),
    syncEventId: event.id,
  });
};

const copiesOwnedBy = (calendar: SharedCalendar, uids: string[]): number =>
  [...calendar.copies.values()].filter((copy) => uids.includes(copy.uid)).length;

const runRounds = async (destinations: Destination[], rounds: number): Promise<void> => {
  for (let round = 0; round < rounds; round++) {
    for (const destination of destinations) {
      await destination.run();
    }
  }
};

describe("two Keeper.sh destinations writing into one remote calendar", () => {
  const firstEvents = [buildEvent("first-1", 9), buildEvent("first-2", 11)];
  const secondEvents = [buildEvent("second-1", 13), buildEvent("second-2", 15)];
  const firstUids = firstEvents.map((event) => deriveUid(event));
  const secondUids = secondEvents.map((event) => deriveUid(event));
  const ownerOf = (uid: string): string => {
    if (firstUids.includes(uid)) {
      return "destination-first";
    }
    return "destination-second";
  };

  it("never deletes the copies the other destination wrote", async () => {
    const calendar = createSharedCalendar();
    const first = createDestination(calendar, "destination-first", firstEvents);
    const second = createDestination(calendar, "destination-second", secondEvents);

    await first.run();
    await second.run();
    await first.run();

    expect(first.deletedIds).toEqual([]);
    expect(second.deletedIds).toEqual([]);
    expect(copiesOwnedBy(calendar, firstUids)).toBe(2);
    expect(copiesOwnedBy(calendar, secondUids)).toBe(2);
  });

  it("settles with zero churn once both destinations have run", async () => {
    const calendar = createSharedCalendar();
    const first = createDestination(calendar, "destination-first", firstEvents);
    const second = createDestination(calendar, "destination-second", secondEvents);

    await runRounds([first, second], 1);
    const pushesAfterFirstRound = first.pushedUids.length + second.pushedUids.length;
    await runRounds([first, second], 3);

    expect(pushesAfterFirstRound).toBe(4);
    expect(first.pushedUids.length + second.pushedUids.length).toBe(4);
    expect([...first.deletedIds, ...second.deletedIds]).toEqual([]);
    expect(calendar.copies.size).toBe(4);
  });

  it("keeps untagged copies from before tags, and each destination claims only its own", async () => {
    const calendar = createSharedCalendar();
    const first = createDestination(calendar, "destination-first", firstEvents);
    const second = createDestination(calendar, "destination-second", secondEvents);
    for (const event of firstEvents) {
      seedLegacyCopy(calendar, first, event);
    }
    for (const event of secondEvents) {
      seedLegacyCopy(calendar, second, event);
    }

    await runRounds([first, second], 3);

    expect([...first.deletedIds, ...second.deletedIds]).toEqual([]);
    expect([...first.pushedUids, ...second.pushedUids]).toEqual([]);
    expect(first.claims.map(({ event }) => deriveUid(event)).toSorted()).toEqual(firstUids.toSorted());
    expect(second.claims.map(({ event }) => deriveUid(event)).toSorted()).toEqual(secondUids.toSorted());
    for (const copy of calendar.copies.values()) {
      expect(copy.ownerTag).toBe(ownerOf(copy.uid));
    }
  });

  it("never claims a copy already tagged for another destination", async () => {
    const calendar = createSharedCalendar();
    const first = createDestination(calendar, "destination-first", firstEvents);
    const second = createDestination(calendar, "destination-second", secondEvents);
    await runRounds([first, second], 1);
    for (const secondMapping of second.mappings) {
      first.mappings.push({ ...secondMapping, calendarId: first.calendarId, id: `stray-${secondMapping.id}` });
    }

    await runRounds([first, second], 2);

    expect(first.claims).toEqual([]);
    expect(second.claims).toEqual([]);
    expect([...calendar.copies.values()].every((copy) => copy.ownerTag !== null)).toBe(true);
    expect(copiesOwnedBy(calendar, secondUids)).toBe(2);
    for (const copy of calendar.copies.values()) {
      if (secondUids.includes(copy.uid)) {
        expect(copy.ownerTag).toBe("destination-second");
      }
    }
  });

  it("still removes an unmapped copy this destination tagged", async () => {
    const calendar = createSharedCalendar();
    const first = createDestination(calendar, "destination-first", firstEvents);
    await first.run();
    first.mappings.splice(0, 1);

    await first.run();

    expect(first.deletedIds).toHaveLength(1);
    expect(copiesOwnedBy(calendar, firstUids)).toBe(2);
  });

  it("removes an unmapped untagged copy whose UID this destination derives, and leaves any other", async () => {
    const calendar = createSharedCalendar();
    const first = createDestination(calendar, "destination-first", firstEvents);
    const firstEvent = buildEvent("first-1", 9);
    calendar.copies.set("legacy-own", {
      deleteId: "legacy-own",
      endTime: firstEvent.endTime,
      ownerTag: null,
      startTime: firstEvent.startTime,
      uid: deriveUid(firstEvent),
    });
    calendar.copies.set("legacy-unknown", {
      deleteId: "legacy-unknown",
      endTime: firstEvent.endTime,
      ownerTag: null,
      startTime: firstEvent.startTime,
      uid: "someone-else:shared-calendar@keeper.sh",
    });

    await first.run();

    expect(first.deletedIds).toEqual(["legacy-own"]);
    expect(calendar.copies.has("legacy-unknown")).toBe(true);
  });
});

describe("the only Keeper.sh destination on a remote calendar", () => {
  const events = [buildEvent("sole-1", 9), buildEvent("sole-2", 11)];

  it("sweeps a legacy untagged orphan whose UID it cannot derive", async () => {
    const calendar = createSharedCalendar();
    const sole = createDestination(calendar, "destination-sole", events, false);
    const orphan = buildEvent("deleted-long-ago", 13);
    calendar.copies.set("legacy-orphan", {
      deleteId: "legacy-orphan",
      endTime: orphan.endTime,
      ownerTag: null,
      startTime: orphan.startTime,
      uid: deriveUid(orphan),
    });

    await sole.run();

    expect(sole.deletedIds).toEqual(["legacy-orphan"]);
    expect(calendar.copies.size).toBe(2);
  });

  it("claims its untagged mirrors and settles with zero churn", async () => {
    const calendar = createSharedCalendar();
    const sole = createDestination(calendar, "destination-sole", events, false);
    for (const event of events) {
      seedLegacyCopy(calendar, sole, event);
    }

    await runRounds([sole], 3);

    expect(sole.deletedIds).toEqual([]);
    expect(sole.pushedUids).toEqual([]);
    expect([...calendar.copies.values()].map((copy) => copy.ownerTag)).toEqual([
      "destination-sole",
      "destination-sole",
    ]);
  });

  it("leaves a copy tagged for another destination alone", async () => {
    const calendar = createSharedCalendar();
    const sole = createDestination(calendar, "destination-sole", events, false);
    const foreign = buildEvent("foreign", 13);
    calendar.copies.set("foreign-copy", {
      deleteId: "foreign-copy",
      endTime: foreign.endTime,
      ownerTag: "destination-elsewhere",
      startTime: foreign.startTime,
      uid: deriveUid(foreign),
    });

    await runRounds([sole], 2);

    expect(sole.deletedIds).toEqual([]);
    expect(calendar.copies.get("foreign-copy")?.ownerTag).toBe("destination-elsewhere");
  });
});
