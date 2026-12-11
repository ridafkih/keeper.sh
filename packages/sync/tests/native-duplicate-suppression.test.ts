import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  computeSyncOperations,
  getCalDAVProviders,
  getOAuthProviders,
} from "@keeper.sh/calendar";
import { MS_PER_DAY } from "@keeper.sh/constants";
import type {
  BunSQLClient,
  DestinationEventReadDiagnostics,
  EventMapping,
  MaterializedSyncableEvent,
  SyncWindow,
} from "@keeper.sh/calendar";
import {
  createDestinationReconciliationWideEventFields,
  readSameAccountCalendars,
  suppressNativeDuplicates,
} from "../src/sync-user";
import type { NativeCopyCalendar } from "../src/sync-user";

const registryMocks = vi.hoisted(() => ({ newlyRegisteredOAuthProviderId: "keeper-oauth-next" }));

vi.mock("@keeper.sh/calendar", async (importOriginal) => {
  const original = await importOriginal<Record<string, unknown>>();
  const isOAuthProvider = original.isOAuthProvider as (id: string) => boolean;
  return {
    ...original,
    isOAuthProvider: (id: string): boolean =>
      id === registryMocks.newlyRegisteredOAuthProviderId || isOAuthProvider(id),
  };
});

const DESTINATION_CALENDAR_ID = "destination-1";
const SOURCE_CALENDAR_ID = "source-1";
const SAME_ACCOUNT_CALENDAR_ID = "same-account-1";
const ACCOUNT_ID = "account-1";
const SHARED_UID = "invitation-uid@organizer.example";

const WINDOW: SyncWindow = {
  timeMax: new Date("2026-02-01T00:00:00.000Z"),
  timeMin: new Date("2026-01-01T00:00:00.000Z"),
};

const INGESTED_OVER_WINDOW: NativeCopyCalendar = {
  calendarId: DESTINATION_CALENDAR_ID,
  ingestFutureRange: "2_years",
  ingestHistoricRange: "1_month",
  ingestWindowEnd: WINDOW.timeMax,
  ingestWindowRecordedAt: new Date("2026-01-01T00:05:00.000Z"),
  ingestWindowStart: WINDOW.timeMin,
  provider: "google",
};

const EVENT_READ_DIAGNOSTICS: DestinationEventReadDiagnostics = {
  candidateEventStateCount: 2,
  emptyTimeRangeCount: 0,
  excludedBySyncPolicyCount: 0,
  invertedTimeRangeCount: 0,
  materializedEventCount: 2,
  missingSourceEventUidCount: 0,
  outsideReconciliationWindowCount: 0,
  overBudgetSourceEventStateIds: [],
  overBudgetSourceEventUids: [],
  syncableEventCount: 2,
};

const createReconciliationFields = (suppressedNativeDuplicateCount: number) =>
  createDestinationReconciliationWideEventFields({
    authoritativeWindow: WINDOW,
    eventReadDiagnostics: EVENT_READ_DIAGNOSTICS,
    localReadDurationMs: 3,
    remoteReadDurationMs: 4,
    requestedWindow: WINDOW,
    sourceCalendarIdsAtLocalRead: [SOURCE_CALENDAR_ID],
    sourceCalendarIdsBeforeRemoteRead: [SOURCE_CALENDAR_ID],
    suppressedNativeDuplicateCount,
    verifiedSourceCalendarCount: 1,
  });

interface NativeEventStateRow {
  endTime: Date;
  exceptionDates: string | null;
  id: string;
  isAllDay: boolean | null;
  recurrenceId: Date | null;
  recurrenceRule: string | null;
  sourceEventUid: string | null;
  startTime: Date;
  startTimeZone: string | null;
}

type NativeQueryResult = Promise<NativeEventStateRow[]> & {
  orderBy: () => NativeQueryResult;
};

const readRowsFor = (
  rowsByCalendarId: Record<string, NativeEventStateRow[]>,
  condition: unknown,
): NativeEventStateRow[] => {
  const visited = new WeakSet<object>();

  const walk = (node: unknown): NativeEventStateRow[] | null => {
    if (typeof node === "string") {
      return rowsByCalendarId[node] ?? null;
    }
    if (typeof node !== "object" || node === null || visited.has(node)) {
      return null;
    }
    visited.add(node);
    for (const value of Object.values(node)) {
      const rows = walk(value);
      if (rows) {
        return rows;
      }
    }
    return null;
  };

  return walk(condition) ?? [];
};

const mentions = (condition: unknown, needle: string): boolean => {
  const visited = new WeakSet<object>();

  const walk = (node: unknown): boolean => {
    if (node === needle) {
      return true;
    }
    if (typeof node !== "object" || node === null || visited.has(node)) {
      return false;
    }
    visited.add(node);
    return Object.values(node).some((value) => walk(value));
  };

  return walk(condition);
};

const createNativeDatabase = (
  rowsByCalendarId: Record<string, NativeEventStateRow[]>,
): BunSQLClient => {
  const chain = {
    from: () => chain,
    where: (condition: unknown): NativeQueryResult => {
      const results: NativeQueryResult = Object.assign(
        Promise.resolve(readRowsFor(rowsByCalendarId, condition)),
        { orderBy: (): NativeQueryResult => results },
      );
      return results;
    },
  };

  return { select: () => chain } as unknown as BunSQLClient;
};

const createLocalEvent = (
  overrides: Partial<MaterializedSyncableEvent>,
): MaterializedSyncableEvent => ({
  calendarId: SOURCE_CALENDAR_ID,
  calendarName: "Source",
  calendarUrl: null,
  endTime: new Date("2026-01-05T10:00:00.000Z"),
  eventStateId: "source-state-1",
  id: "source-state-1",
  sourceEventUid: SHARED_UID,
  startTime: new Date("2026-01-05T09:00:00.000Z"),
  summary: "Design review",
  ...overrides,
} as MaterializedSyncableEvent);

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("createDestinationReconciliationWideEventFields", () => {
  it("reports how many mirrors the destination's own native copies suppressed", () => {
    const fields = createReconciliationFields(3);

    expect(fields["local_event_states.suppressed_native_duplicate_count"]).toBe(3);
  });

  it("still reports the field when nothing was suppressed", () => {
    const fields = createReconciliationFields(0);

    expect(fields).toHaveProperty("local_event_states.suppressed_native_duplicate_count", 0);
  });
});

describe("a destination whose native copy already covers a mirrored event", () => {
  beforeEach(() => {
    vi.setSystemTime(new Date("2026-01-01T01:00:00.000Z"));
  });

  const DUPLICATE_MAPPING: EventMapping = {
    calendarId: DESTINATION_CALENDAR_ID,
    deleteIdentifier: "delete-identifier-1",
    destinationEventUid: "destination-uid-1",
    endTime: new Date("2026-01-05T10:00:00.000Z"),
    eventStateId: "source-state-1",
    id: "mapping-1",
    sourceCalendarId: SOURCE_CALENDAR_ID,
    startTime: new Date("2026-01-05T09:00:00.000Z"),
    syncEventHash: "hash-1",
    syncEventId: "source-state-1",
  } as EventMapping;

  const SOLO_EVENT = createLocalEvent({
    endTime: new Date("2026-01-20T10:00:00.000Z"),
    eventStateId: "source-state-2",
    id: "source-state-2",
    sourceEventUid: "solo-uid@organizer.example",
    startTime: new Date("2026-01-20T09:00:00.000Z"),
  });

  const NATIVE_DUPLICATE_ROW: NativeEventStateRow = {
    endTime: new Date("2026-01-05T10:00:00.000Z"),
    exceptionDates: null,
    id: "native-state-1",
    isAllDay: false,
    recurrenceId: null,
    recurrenceRule: null,
    sourceEventUid: SHARED_UID,
    startTime: new Date("2026-01-05T09:00:00.000Z"),
    startTimeZone: null,
  };

  const filterAgainst = (rowsByCalendarId: Record<string, NativeEventStateRow[]>) =>
    suppressNativeDuplicates({
      database: createNativeDatabase(rowsByCalendarId),
      destination: INGESTED_OVER_WINDOW,
      events: [createLocalEvent({}), SOLO_EVENT],
      localReadWindow: WINDOW,
      sameAccountCalendars: [],
    });

  const readFilteredLocalEvents = () => filterAgainst({
    [DESTINATION_CALENDAR_ID]: [NATIVE_DUPLICATE_ROW],
  });

  it("drops the duplicate from the local snapshot and counts it", async () => {
    const filtered = await readFilteredLocalEvents();

    expect(filtered.events).toEqual([SOLO_EVENT]);
    expect(filtered.suppressedCount).toBe(1);
  });

  it("retires the mirror the suppressed event left behind and still adds the rest", async () => {
    const filtered = await readFilteredLocalEvents();

    const { operations } = computeSyncOperations(
      filtered.events,
      [DUPLICATE_MAPPING],
      [],
      {
        authoritativeSourceWindows: new Map([[SOURCE_CALENDAR_ID, WINDOW]]),
        authoritativeWindow: WINDOW,
        configuredSourceCalendarIds: new Set([SOURCE_CALENDAR_ID]),
        requestedWindow: WINDOW,
      },
    );

    expect(operations.filter((operation) => operation.type === "remove")).toEqual([{
      deleteId: DUPLICATE_MAPPING.deleteIdentifier,
      mappingId: DUPLICATE_MAPPING.id,
      startTime: DUPLICATE_MAPPING.startTime,
      type: "remove",
      uid: DUPLICATE_MAPPING.destinationEventUid,
    }]);
    expect(operations.filter((operation) => operation.type === "add")).toEqual([{
      event: SOLO_EVENT,
      type: "add",
    }]);
  });

  it("surfaces the suppressed count on the reconciliation wide event", async () => {
    const filtered = await readFilteredLocalEvents();

    const fields = createReconciliationFields(filtered.suppressedCount);

    expect(fields["local_event_states.suppressed_native_duplicate_count"]).toBe(1);
  });

  it("suppresses nothing when only a source calendar holds the native copy", async () => {
    const filtered = await filterAgainst({
      [SOURCE_CALENDAR_ID]: [NATIVE_DUPLICATE_ROW],
    });

    expect(filtered.events).toEqual([createLocalEvent({}), SOLO_EVENT]);
    expect(filtered.suppressedCount).toBe(0);
  });
});

describe("another calendar on the destination's account that holds the native copy", () => {
  beforeEach(() => {
    vi.setSystemTime(new Date("2026-01-01T01:00:00.000Z"));
  });

  const INGESTED_SAME_ACCOUNT_CALENDAR: NativeCopyCalendar = {
    ...INGESTED_OVER_WINDOW,
    calendarId: SAME_ACCOUNT_CALENDAR_ID,
  };

  const NATIVE_ROW: NativeEventStateRow = {
    endTime: new Date("2026-01-05T10:00:00.000Z"),
    exceptionDates: null,
    id: "native-state-1",
    isAllDay: false,
    recurrenceId: null,
    recurrenceRule: null,
    sourceEventUid: SHARED_UID,
    startTime: new Date("2026-01-05T09:00:00.000Z"),
    startTimeZone: null,
  };

  const LATER_EVENT = createLocalEvent({
    endTime: new Date("2026-01-20T10:00:00.000Z"),
    eventStateId: "source-state-2",
    id: "source-state-2",
    startTime: new Date("2026-01-20T09:00:00.000Z"),
  });

  const filterWith = (
    sameAccountCalendars: NativeCopyCalendar[],
    rowsByCalendarId: Record<string, NativeEventStateRow[]>,
  ) => suppressNativeDuplicates({
    database: createNativeDatabase(rowsByCalendarId),
    destination: INGESTED_OVER_WINDOW,
    events: [createLocalEvent({}), LATER_EVENT],
    localReadWindow: WINDOW,
    sameAccountCalendars,
  });

  it("suppresses the mirror of an event the other calendar already holds", async () => {
    const filtered = await filterWith(
      [INGESTED_SAME_ACCOUNT_CALENDAR],
      { [SAME_ACCOUNT_CALENDAR_ID]: [NATIVE_ROW] },
    );

    expect(filtered.events).toEqual([LATER_EVENT]);
    expect(filtered.suppressedCount).toBe(1);
  });

  it("counts an event once when both calendars hold it", async () => {
    const filtered = await filterWith(
      [INGESTED_SAME_ACCOUNT_CALENDAR],
      { [DESTINATION_CALENDAR_ID]: [NATIVE_ROW], [SAME_ACCOUNT_CALENDAR_ID]: [NATIVE_ROW] },
    );

    expect(filtered.suppressedCount).toBe(1);
  });

  it("mirrors the event again once the other calendar no longer holds it", async () => {
    const filtered = await filterWith([INGESTED_SAME_ACCOUNT_CALENDAR], {});

    expect(filtered.events).toEqual([createLocalEvent({}), LATER_EVENT]);
    expect(filtered.suppressedCount).toBe(0);
  });

  it("suppresses nothing from a calendar the attempt was not given", async () => {
    const filtered = await filterWith([], { [SAME_ACCOUNT_CALENDAR_ID]: [NATIVE_ROW] });

    expect(filtered.suppressedCount).toBe(0);
  });

  it("suppresses nothing from a calendar that was never ingested", async () => {
    const filtered = await filterWith(
      [{
        ...INGESTED_SAME_ACCOUNT_CALENDAR,
        ingestWindowEnd: null,
        ingestWindowRecordedAt: null,
        ingestWindowStart: null,
      }],
      { [SAME_ACCOUNT_CALENDAR_ID]: [NATIVE_ROW] },
    );

    expect(filtered.suppressedCount).toBe(0);
  });

  it("suppresses nothing from a calendar whose ingest stopped recording coverage", async () => {
    const filtered = await filterWith(
      [{
        ...INGESTED_SAME_ACCOUNT_CALENDAR,
        ingestWindowRecordedAt: new Date("2025-12-01T00:00:00.000Z"),
      }],
      { [SAME_ACCOUNT_CALENDAR_ID]: [NATIVE_ROW] },
    );

    expect(filtered.suppressedCount).toBe(0);
  });

  it("still suppresses from the other calendar when the destination was never ingested", async () => {
    const filtered = await suppressNativeDuplicates({
      database: createNativeDatabase({ [SAME_ACCOUNT_CALENDAR_ID]: [NATIVE_ROW] }),
      destination: {
        ...INGESTED_OVER_WINDOW,
        ingestWindowEnd: null,
        ingestWindowRecordedAt: null,
        ingestWindowStart: null,
      },
      events: [createLocalEvent({})],
      localReadWindow: WINDOW,
      sameAccountCalendars: [INGESTED_SAME_ACCOUNT_CALENDAR],
    });

    expect(filtered.suppressedCount).toBe(1);
  });
});

describe("readSameAccountCalendars", () => {
  const COVERAGE = {
    ingestFutureRange: "2_years",
    ingestHistoricRange: "1_month",
    ingestWindowEnd: WINDOW.timeMax,
    ingestWindowRecordedAt: new Date("2026-01-01T00:05:00.000Z"),
    ingestWindowStart: WINDOW.timeMin,
  };

  const createAccountDatabase = (calendarIds: string[], wheres: unknown[] = []): BunSQLClient => {
    const chain = {
      from: () => chain,
      where: (condition: unknown) => {
        wheres.push(condition);
        return Promise.resolve(calendarIds.map((calendarId) => ({ calendarId, ...COVERAGE })));
      },
    };
    return { select: () => chain } as unknown as BunSQLClient;
  };

  const QUERY = {
    accountId: ACCOUNT_ID,
    calendarId: DESTINATION_CALENDAR_ID,
    provider: "google",
    sourceCalendarIds: [SOURCE_CALENDAR_ID],
  };

  it("returns the account's other calendars under the destination's provider", async () => {
    const calendars = await readSameAccountCalendars(
      createAccountDatabase([SAME_ACCOUNT_CALENDAR_ID]),
      QUERY,
    );

    expect(calendars).toEqual([
      { calendarId: SAME_ACCOUNT_CALENDAR_ID, provider: "google", ...COVERAGE },
    ]);
  });

  it("leaves out the destination and every calendar it mirrors from", async () => {
    const calendars = await readSameAccountCalendars(
      createAccountDatabase([
        DESTINATION_CALENDAR_ID,
        SOURCE_CALENDAR_ID,
        SAME_ACCOUNT_CALENDAR_ID,
      ]),
      QUERY,
    );

    expect(calendars.map((calendar) => calendar.calendarId)).toEqual([SAME_ACCOUNT_CALENDAR_ID]);
  });

  it("reads only the destination's own account", async () => {
    const wheres: unknown[] = [];

    await readSameAccountCalendars(createAccountDatabase([], wheres), QUERY);

    expect(wheres).toHaveLength(1);
    expect(mentions(wheres[0], ACCOUNT_ID)).toBe(true);
  });
});

describe("a destination whose ingest never reached as far back as its sources", () => {
  beforeEach(() => {
    vi.setSystemTime(new Date("2026-07-01T01:00:00.000Z"));
  });

  const YEAR_LONG_READ_WINDOW: SyncWindow = {
    timeMax: new Date("2027-01-01T00:00:00.000Z"),
    timeMin: new Date("2026-01-01T00:00:00.000Z"),
  };

  const INGESTED_FROM_JUNE: NativeCopyCalendar = {
    calendarId: DESTINATION_CALENDAR_ID,
    ingestFutureRange: "2_years",
    ingestHistoricRange: "1_month",
    ingestWindowEnd: YEAR_LONG_READ_WINDOW.timeMax,
    ingestWindowRecordedAt: new Date("2026-07-01T00:00:00.000Z"),
    ingestWindowStart: new Date("2026-06-01T00:00:00.000Z"),
    provider: "caldav",
  };

  const STALE_NATIVE_MASTER: NativeEventStateRow = {
    endTime: new Date("2026-01-07T10:00:00.000Z"),
    exceptionDates: null,
    id: "native-state-1",
    isAllDay: false,
    recurrenceId: null,
    recurrenceRule: JSON.stringify({ frequency: "WEEKLY" }),
    sourceEventUid: SHARED_UID,
    startTime: new Date("2026-01-07T09:00:00.000Z"),
    startTimeZone: null,
  };

  const UNCOVERED_OCCURRENCE = createLocalEvent({
    endTime: new Date("2026-01-07T10:00:00.000Z"),
    eventStateId: "source-state-january",
    id: "source-state-january",
    startTime: new Date("2026-01-07T09:00:00.000Z"),
  });

  const COVERED_OCCURRENCE = createLocalEvent({
    endTime: new Date("2026-07-08T10:00:00.000Z"),
    eventStateId: "source-state-july",
    id: "source-state-july",
    startTime: new Date("2026-07-08T09:00:00.000Z"),
  });

  const filterAgainstStaleMaster = (destination: NativeCopyCalendar) =>
    suppressNativeDuplicates({
      database: createNativeDatabase({ [DESTINATION_CALENDAR_ID]: [STALE_NATIVE_MASTER] }),
      destination,
      events: [UNCOVERED_OCCURRENCE, COVERED_OCCURRENCE],
      localReadWindow: YEAR_LONG_READ_WINDOW,
      sameAccountCalendars: [],
    });

  it("keeps the mirror of a slot its own ingest never verified", async () => {
    const filtered = await filterAgainstStaleMaster(INGESTED_FROM_JUNE);

    expect(filtered.events).toEqual([UNCOVERED_OCCURRENCE]);
    expect(filtered.suppressedCount).toBe(1);
  });

  const STRADDLING_NATIVE_MASTER: NativeEventStateRow = {
    endTime: new Date("2026-06-01T02:00:00.000Z"),
    exceptionDates: null,
    id: "native-state-2",
    isAllDay: false,
    recurrenceId: null,
    recurrenceRule: JSON.stringify({ frequency: "WEEKLY" }),
    sourceEventUid: SHARED_UID,
    startTime: new Date("2026-05-31T22:00:00.000Z"),
    startTimeZone: null,
  };

  const STRADDLING_OCCURRENCE = createLocalEvent({
    endTime: new Date("2026-06-01T02:00:00.000Z"),
    eventStateId: "source-state-may",
    id: "source-state-may",
    startTime: new Date("2026-05-31T22:00:00.000Z"),
  });

  const COVERED_STRADDLING_OCCURRENCE = createLocalEvent({
    endTime: new Date("2026-06-08T02:00:00.000Z"),
    eventStateId: "source-state-june",
    id: "source-state-june",
    startTime: new Date("2026-06-07T22:00:00.000Z"),
  });

  it("keeps the mirror of a slot the expansion reaches below its verified coverage", async () => {
    const filtered = await suppressNativeDuplicates({
      database: createNativeDatabase({
        [DESTINATION_CALENDAR_ID]: [STRADDLING_NATIVE_MASTER],
      }),
      destination: INGESTED_FROM_JUNE,
      events: [STRADDLING_OCCURRENCE, COVERED_STRADDLING_OCCURRENCE],
      localReadWindow: YEAR_LONG_READ_WINDOW,
      sameAccountCalendars: [],
    });

    expect(filtered.events).toEqual([STRADDLING_OCCURRENCE]);
    expect(filtered.suppressedCount).toBe(1);
  });

  it("suppresses nothing until an ingest has recorded a window at all", async () => {
    const filtered = await filterAgainstStaleMaster({
      ...INGESTED_FROM_JUNE,
      ingestWindowRecordedAt: null,
    });

    expect(filtered.events).toEqual([UNCOVERED_OCCURRENCE, COVERED_OCCURRENCE]);
    expect(filtered.suppressedCount).toBe(0);
  });

  it("suppresses nothing when its recorded ranges are not ranges it could have ingested", async () => {
    const filtered = await filterAgainstStaleMaster({
      ...INGESTED_FROM_JUNE,
      ingestHistoricRange: "1_decade",
    });

    expect(filtered.events).toEqual([UNCOVERED_OCCURRENCE, COVERED_OCCURRENCE]);
    expect(filtered.suppressedCount).toBe(0);
  });

  it("suppresses nothing when its coverage and the local read never overlap", async () => {
    const filtered = await filterAgainstStaleMaster({
      ...INGESTED_FROM_JUNE,
      ingestWindowEnd: new Date("2025-12-01T00:00:00.000Z"),
      ingestWindowStart: new Date("2025-11-01T00:00:00.000Z"),
    });

    expect(filtered.events).toEqual([UNCOVERED_OCCURRENCE, COVERED_OCCURRENCE]);
    expect(filtered.suppressedCount).toBe(0);
  });
});

describe("a destination whose ingest has stopped recording coverage", () => {
  const OAUTH_PROVIDER_IDS = getOAuthProviders().map((provider) => provider.id);
  const CALDAV_PROVIDER_IDS = getCalDAVProviders().map((provider) => provider.id);
  const EVERY_PROVIDER_ID = [...OAUTH_PROVIDER_IDS, ...CALDAV_PROVIDER_IDS];

  const RECORDED_AT = new Date("2026-01-02T00:00:00.000Z");

  const wedgedSince = (provider: string): NativeCopyCalendar => ({
    calendarId: DESTINATION_CALENDAR_ID,
    ingestFutureRange: "2_years",
    ingestHistoricRange: "1_month",
    ingestWindowEnd: new Date("2027-01-01T00:00:00.000Z"),
    ingestWindowRecordedAt: RECORDED_AT,
    ingestWindowStart: new Date("2025-12-01T00:00:00.000Z"),
    provider,
  });

  const wedgedFor = (days: number, milliseconds = 0): Date =>
    new Date(RECORDED_AT.getTime() + days * MS_PER_DAY + milliseconds);

  const READ_WINDOW: SyncWindow = {
    timeMax: new Date("2027-01-01T00:00:00.000Z"),
    timeMin: new Date("2026-01-01T00:00:00.000Z"),
  };

  const FROZEN_NATIVE_ROW: NativeEventStateRow = {
    endTime: new Date("2026-01-20T10:00:00.000Z"),
    exceptionDates: null,
    id: "native-state-1",
    isAllDay: false,
    recurrenceId: null,
    recurrenceRule: null,
    sourceEventUid: SHARED_UID,
    startTime: new Date("2026-01-20T09:00:00.000Z"),
    startTimeZone: null,
  };

  const INVITED_OCCURRENCE = createLocalEvent({
    endTime: new Date("2026-01-20T10:00:00.000Z"),
    eventStateId: "source-state-january",
    id: "source-state-january",
    startTime: new Date("2026-01-20T09:00:00.000Z"),
  });

  const filterAt = (provider: string, now: Date) => {
    vi.setSystemTime(now);
    return suppressNativeDuplicates({
      database: createNativeDatabase({ [DESTINATION_CALENDAR_ID]: [FROZEN_NATIVE_ROW] }),
      destination: wedgedSince(provider),
      events: [INVITED_OCCURRENCE],
      localReadWindow: READ_WINDOW,
      sameAccountCalendars: [],
    });
  };

  it.each(EVERY_PROVIDER_ID)(
    "suppresses the duplicate for %s while the recorded coverage is still current",
    async (provider) => {
      const filtered = await filterAt(provider, new Date("2026-01-03T00:00:00.000Z"));

      expect(filtered.events).toEqual([]);
      expect(filtered.suppressedCount).toBe(1);
    },
  );

  it.each(EVERY_PROVIDER_ID)(
    "keeps mirroring for %s once the recorded coverage is older than any ingest that refreshes it",
    async (provider) => {
      const filtered = await filterAt(provider, new Date("2026-07-01T00:00:00.000Z"));

      expect(filtered.events).toEqual([INVITED_OCCURRENCE]);
      expect(filtered.suppressedCount).toBe(0);
    },
  );

  it.each(OAUTH_PROVIDER_IDS)(
    "still suppresses for a %s destination that has missed a single sync-token rotation",
    async (provider) => {
      const filtered = await filterAt(provider, wedgedFor(13));

      expect(filtered.events).toEqual([]);
      expect(filtered.suppressedCount).toBe(1);
    },
  );

  it.each(OAUTH_PROVIDER_IDS)(
    "keeps mirroring for a %s destination past two sync-token rotations",
    async (provider) => {
      const current = await filterAt(provider, wedgedFor(14));
      const stale = await filterAt(provider, wedgedFor(14, 1));

      expect(current.suppressedCount).toBe(1);
      expect(stale.events).toEqual([INVITED_OCCURRENCE]);
      expect(stale.suppressedCount).toBe(0);
    },
  );

  it.each(CALDAV_PROVIDER_IDS)(
    "still suppresses for a %s destination that has missed a single day-roll",
    async (provider) => {
      const filtered = await filterAt(provider, wedgedFor(2));

      expect(filtered.events).toEqual([]);
      expect(filtered.suppressedCount).toBe(1);
    },
  );

  it.each(CALDAV_PROVIDER_IDS)(
    "keeps mirroring for a %s destination past two day-rolls",
    async (provider) => {
      const filtered = await filterAt(provider, wedgedFor(2, 1));

      expect(filtered.events).toEqual([INVITED_OCCURRENCE]);
      expect(filtered.suppressedCount).toBe(0);
    },
  );

  it.each(CALDAV_PROVIDER_IDS)(
    "keeps mirroring for a %s destination wedged for an OAuth rotation's worth of days",
    async (provider) => {
      const filtered = await filterAt(provider, wedgedFor(13));

      expect(filtered.events).toEqual([INVITED_OCCURRENCE]);
      expect(filtered.suppressedCount).toBe(0);
    },
  );

  it("holds a provider the registry newly calls OAuth to the rotation's tolerance", async () => {
    const filtered = await filterAt(registryMocks.newlyRegisteredOAuthProviderId, wedgedFor(13));

    expect(filtered.events).toEqual([]);
    expect(filtered.suppressedCount).toBe(1);
  });
});
