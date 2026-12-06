import type { OutlookEvent } from "@keeper.sh/data-schemas";
import { afterEach, describe, expect, it } from "vitest";
import { syncCalendar } from "../../../src/core/sync-engine/index";
import type { PendingChanges } from "../../../src/core/sync-engine/types";
import type { EventMapping, MaterializedSyncableEvent } from "../../../src/index";
import { createOutlookSyncProvider } from "../../../src/providers/outlook/destination/provider";
import { createFakeOutlookMailbox } from "../../providers/outlook/shared/fake-outlook-mailbox";
import type { FakeOutlookMailbox, FakeOutlookMailboxOptions } from "../../providers/outlook/shared/fake-outlook-mailbox";

const WINDOW = {
  timeMax: new Date("2100-01-01T00:00:00.000Z"),
  timeMin: new Date("2000-01-01T00:00:00.000Z"),
};

const SCOPE = { authoritativeWindow: WINDOW, requestedWindow: WINDOW };

const FILLED_LOCATION = "Microsoft Teams Meeting";

const FILLS_EMPTY_LOCATION: FakeOutlookMailboxOptions = {
  store: (sent) => ({
    ...sent,
    location: { displayName: sent.location?.displayName || FILLED_LOCATION },
  }),
};

const SHIFTS_START_BY_A_MINUTE: FakeOutlookMailboxOptions = {
  store: (sent) => ({
    ...sent,
    start: {
      dateTime: new Date(new Date(`${sent.start?.dateTime}Z`).getTime() + 60_000)
        .toISOString()
        .replace("Z", ""),
      timeZone: "UTC",
    },
  }),
};

const buildEvent = (index: number, overrides: Partial<MaterializedSyncableEvent> = {}): MaterializedSyncableEvent => ({
  availability: "busy",
  calendarId: "source-calendar",
  calendarName: "Source",
  calendarUrl: null,
  endTime: new Date(`2027-03-${String(index + 1).padStart(2, "0")}T17:00:00.000Z`),
  eventStateId: `event-state-${index}`,
  id: `event-state-${index}`,
  sourceEventUid: `source-uid-${index}`,
  startTime: new Date(`2027-03-${String(index + 1).padStart(2, "0")}T16:00:00.000Z`),
  startTimeZone: "UTC",
  summary: `Meeting ${index}`,
  ...overrides,
} as MaterializedSyncableEvent);

const applyChanges = (mappings: EventMapping[], changes: PendingChanges): void => {
  for (const deleted of changes.deletes) {
    const index = mappings.findIndex((mapping) => mapping.id === deleted);
    if (index !== -1) {
      mappings.splice(index, 1);
    }
  }
  for (const insert of changes.inserts) {
    mappings.push({ ...insert, id: `mapping-${insert.syncEventId}-${mappings.length}` } as EventMapping);
  }
  for (const update of changes.updates ?? []) {
    const mapping = mappings.find((candidate) => candidate.id === update.id);
    if (mapping) {
      Object.assign(mapping, update);
    }
  }
};

interface Harness {
  events: MaterializedSyncableEvent[];
  mappings: EventMapping[];
  runSync: () => Promise<Record<string, unknown>>;
}

const createHarness = (events: MaterializedSyncableEvent[]): Harness => {
  const mappings: EventMapping[] = [];
  const harness: Harness = {
    events,
    mappings,
    runSync: async () => {
      const provider = createOutlookSyncProvider({
        accessToken: "token",
        accessTokenExpiresAt: new Date(Date.now() + 3_600_000),
        calendarId: "destination-calendar",
        externalCalendarId: "work-calendar",
        refreshToken: "refresh",
        userId: "user-1",
      });
      const emitted: Record<string, unknown>[] = [];
      await syncCalendar({
        calendarId: "destination-calendar",
        flush: (changes) => {
          applyChanges(mappings, changes);
          return Promise.resolve();
        },
        isCurrent: () => Promise.resolve(true),
        onSyncEvent: (wideEvent) => emitted.push(wideEvent),
        provider,
        readState: async () => ({
          existingMappings: mappings.map((mapping) => ({ ...mapping })),
          localEvents: harness.events,
          remoteEvents: await provider.listRemoteEvents(WINDOW),
        }),
        reconciliationScope: SCOPE,
        userId: "user-1",
      });
      return emitted[0] ?? {};
    },
  };
  return harness;
};

const SETTLED = {
  "events.added": 0,
  "events.removed": 0,
  "operations.total": 0,
};

let originalFetch: typeof globalThis.fetch = globalThis.fetch;

const useMailbox = (options: FakeOutlookMailboxOptions): FakeOutlookMailbox => {
  originalFetch = globalThis.fetch;
  const mailbox = createFakeOutlookMailbox(options);
  globalThis.fetch = mailbox.fetch;
  return mailbox;
};

afterEach(() => {
  globalThis.fetch = originalFetch;
});

const locations = (events: OutlookEvent[]): (string | undefined)[] =>
  events.map((event) => event.location?.displayName);

describe("an Outlook destination that fills in a location Keeper.sh left empty", () => {
  it("writes each mirror once and makes no writes on the second run", async () => {
    const mailbox = useMailbox(FILLS_EMPTY_LOCATION);
    const harness = createHarness(Array.from({ length: 30 }, (_entry, index) => buildEvent(index)));

    const first = await harness.runSync();
    const writesAfterFirstRun = mailbox.creates + mailbox.deletes;
    const second = await harness.runSync();
    const third = await harness.runSync();

    expect(first).toMatchObject({ "events.added": 30, "push_echo.location_changed_count": 30 });
    expect(writesAfterFirstRun).toBe(30);
    expect(second).toMatchObject(SETTLED);
    expect(third).toMatchObject(SETTLED);
    expect(mailbox.creates + mailbox.deletes).toBe(30);
    expect(new Set(locations(mailbox.events()))).toEqual(new Set([FILLED_LOCATION]));
  });

  it("still rewrites a mirror once when its source changes, then settles", async () => {
    const mailbox = useMailbox(FILLS_EMPTY_LOCATION);
    const harness = createHarness([buildEvent(0)]);
    await harness.runSync();

    harness.events = [buildEvent(0, { summary: "Renamed" })];
    const changed = await harness.runSync();
    const second = await harness.runSync();

    expect(changed).toMatchObject({ "events.added": 1, "events.removed": 1 });
    expect(second).toMatchObject(SETTLED);
    expect(mailbox.events().map((event) => event.subject)).toEqual(["Renamed"]);
  });

  it("repairs a mirror someone edited in Outlook, then settles", async () => {
    const mailbox = useMailbox(FILLS_EMPTY_LOCATION);
    const harness = createHarness([buildEvent(0)]);
    await harness.runSync();
    const [edited] = mailbox.events();
    if (edited) {
      edited.subject = "Edited in Outlook";
    }

    const repair = await harness.runSync();
    const second = await harness.runSync();

    expect(repair).toMatchObject({ "stale_mappings.remote_content_summary_changed_count": 1 });
    expect(second).toMatchObject(SETTLED);
    expect(mailbox.events().map((event) => event.subject)).toEqual(["Meeting 0"]);
  });

  it("settles a mirror recorded before stored content was kept after one rewrite", async () => {
    const mailbox = useMailbox(FILLS_EMPTY_LOCATION);
    const harness = createHarness([buildEvent(0)]);
    await harness.runSync();
    for (const mapping of harness.mappings) {
      mapping.remoteContentHash = null;
    }

    const repair = await harness.runSync();
    const second = await harness.runSync();

    expect(repair).toMatchObject({ "stale_mappings.remote_content_location_changed_count": 1 });
    expect(second).toMatchObject(SETTLED);
    expect(mailbox.creates).toBe(2);
  });
});

describe("an Outlook destination that stores different times than it was sent", () => {
  it("makes no writes on the second run", async () => {
    const mailbox = useMailbox(SHIFTS_START_BY_A_MINUTE);
    const harness = createHarness([buildEvent(0)]);

    await harness.runSync();
    const second = await harness.runSync();

    expect(second).toMatchObject(SETTLED);
    expect(mailbox.creates).toBe(1);
  });
});
