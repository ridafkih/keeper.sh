import { beforeEach, describe, expect, it, vi } from "vitest";
import { ingestSource } from "../../../../src/core/sync-engine/ingest";
import type { IngestWideEventFields } from "../../../../src/core/sync-engine/ingest";
import type { StoredSourceEventState } from "../../../../src/core/source/stored-event-state";
import type { SourceEvent } from "../../../../src/core/types";
import { createCalDAVSourceFetcher } from "../../../../src/providers/caldav/source/fetch-adapter";
import { CalDAVUnreadableResourceError } from "../../../../src/providers/caldav/shared/ics";
import { createSourceIngestionPlan } from "../../../../src/core/sync/sync-range";

const davMocks = vi.hoisted(() => ({
  calendarQuery: vi.fn(),
  fetchCalendarObjects: vi.fn(),
  listCalendars: vi.fn(),
}));

vi.mock("tsdav", async () => {
  const { answerDiscoveryPropfind } = await import("../discovery-propfind");
  return {
    DAVNamespaceShort: { DAV: "d" },
    createDAVClient: () => Promise.resolve({
      calendarQuery: davMocks.calendarQuery,
      fetchCalendarObjects: davMocks.fetchCalendarObjects,
      propfind: answerDiscoveryPropfind(() => davMocks.listCalendars()),
    }),
  };
});

const NOW = new Date("2026-06-15T00:00:00.000Z");
const PLAN = createSourceIngestionPlan("1_month", "2_years", NOW);
const SERVER_URL = "https://caldav.example.com";
const CALENDAR_PATH = "/cal/u/";

const resource = (lines: string[]): string => [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "PRODID:-//keeper.sh//test//EN",
  "BEGIN:VEVENT",
  ...lines,
  "END:VEVENT",
  "END:VCALENDAR",
].join("\r\n");

const STANDUP = [
  "UID:standup@example.com",
  "DTSTAMP:20260601T000000Z",
  "DTSTART:20260620T090000Z",
  "DTEND:20260620T093000Z",
  "SUMMARY:Standup",
];

const CREATED_THROUGH_KEEPER = [
  "UID:dentist@user.keeper.sh",
  "DTSTAMP:20260601T000000Z",
  "DTSTART:20260621T190000Z",
  "DTEND:20260621T200000Z",
  "SUMMARY:Dentist",
];

const FLOATING_DINNER = [
  "UID:floating-dinner@example.com",
  "DTSTAMP:20260601T000000Z",
  "DTEND:20260622T200000",
  "DTSTART:20260622T190000",
  "SUMMARY:Dinner",
];

const FLOATING_WITHOUT_UID = [
  "DTSTAMP:20260601T000000Z",
  "DTEND:20260622T200000",
  "DTSTART:20260622T190000",
  "SUMMARY:Nameless",
];

const answerWith = (resources: string[]): void => {
  const hrefs = resources.map((_unused, index) => `${CALENDAR_PATH}event-${String(index)}.ics`);
  davMocks.calendarQuery.mockResolvedValue(hrefs.map((href) => ({ href })));
  davMocks.fetchCalendarObjects.mockResolvedValue(
    resources.map((data, index) => ({ data, url: `${SERVER_URL}${hrefs[index]}` })),
  );
};

const storedId = (uid: string): string => `state-${uid}`;

const toStoredState = (event: SourceEvent): StoredSourceEventState => ({
  availability: event.availability ?? null,
  description: event.description ?? null,
  endTime: event.endTime,
  exceptionDates: null,
  id: storedId(event.uid),
  isAllDay: event.isAllDay ?? null,
  location: event.location ?? null,
  recurrenceId: event.recurrenceId ?? null,
  recurrenceRule: null,
  sourceEventId: event.sourceEventId ?? null,
  sourceEventType: event.sourceEventType ?? null,
  sourceEventUid: event.uid,
  startTime: event.startTime,
  startTimeZone: event.startTimeZone ?? null,
  title: event.title ?? null,
});

const DINNER_STATE: StoredSourceEventState = {
  availability: "busy",
  description: null,
  endTime: new Date("2026-06-22T20:00:00.000Z"),
  exceptionDates: null,
  id: storedId("floating-dinner@example.com"),
  isAllDay: false,
  location: null,
  recurrenceId: null,
  recurrenceRule: null,
  sourceEventId: null,
  sourceEventType: null,
  sourceEventUid: "floating-dinner@example.com",
  startTime: new Date("2026-06-22T19:00:00.000Z"),
  startTimeZone: null,
  title: "Dinner",
};

const createStore = (initial: StoredSourceEventState[] = []) => {
  let rows = [...initial];
  return {
    apply: (inserts: SourceEvent[], deletes: string[]): void => {
      const removed = new Set(deletes);
      const upserted = inserts.map((event) => toStoredState(event));
      const replaced = new Set(upserted.map(({ id }) => id));
      rows = [
        ...rows.filter((row) => !removed.has(row.id) && !replaced.has(row.id)),
        ...upserted,
      ];
    },
    ids: (): string[] => rows.map(({ id }) => id).toSorted(),
    read: (): StoredSourceEventState[] => rows,
  };
};

const createFetcher = () => createCalDAVSourceFetcher({
  calendarUrl: `${SERVER_URL}${CALENDAR_PATH}`,
  password: "pass",
  plan: PLAN,
  serverUrl: SERVER_URL,
  username: "user",
});

const ingestCollection = async (
  store: ReturnType<typeof createStore>,
  resources: string[],
): Promise<IngestWideEventFields> => {
  answerWith(resources);
  const fetcher = createFetcher();
  let wideEvent: IngestWideEventFields = {};
  await ingestSource({
    calendarId: "icloud-calendar",
    fetchEvents: () => fetcher.fetchEvents(),
    flush: (changes) => {
      store.apply(changes.inserts, changes.deletes);
      return Promise.resolve();
    },
    onIngestEvent: (event) => {
      wideEvent = { ...event };
    },
    readExistingEvents: () => Promise.resolve(store.read()),
  });
  return wideEvent;
};

describe("a CalDAV collection holding one resource Keeper cannot read", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    davMocks.listCalendars.mockResolvedValue([]);
  });

  it("still ingests an event created through Keeper next to it", async () => {
    const store = createStore([toStoredState({
      endTime: new Date("2026-06-20T09:30:00.000Z"),
      startTime: new Date("2026-06-20T09:00:00.000Z"),
      title: "Standup",
      uid: "standup@example.com",
    })]);

    const wideEvent = await ingestCollection(store, [
      resource(STANDUP),
      resource(FLOATING_DINNER),
      resource(CREATED_THROUGH_KEEPER),
    ]);

    expect(wideEvent["outcome"]).toBe("success");
    expect(wideEvent["source_events.skipped_resources"]).toBe(1);
    expect(store.ids()).toEqual([
      storedId("dentist@user.keeper.sh"),
      storedId("standup@example.com"),
    ]);
  });

  it("keeps the stored copy of the event it can no longer read", async () => {
    const store = createStore([DINNER_STATE]);

    const wideEvent = await ingestCollection(store, [
      resource(FLOATING_DINNER),
      resource(STANDUP),
    ]);

    expect(wideEvent["outcome"]).toBe("success");
    expect(wideEvent["source_events.withheld_count"]).toBe(1);
    expect(store.ids()).toEqual([
      storedId("floating-dinner@example.com"),
      storedId("standup@example.com"),
    ]);
  });

  it("still removes events the server deleted while the unreadable one stays", async () => {
    const store = createStore([DINNER_STATE, toStoredState({
      endTime: new Date("2026-06-20T09:30:00.000Z"),
      startTime: new Date("2026-06-20T09:00:00.000Z"),
      title: "Standup",
      uid: "standup@example.com",
    })]);

    await ingestCollection(store, [
      resource(FLOATING_DINNER),
      resource(CREATED_THROUGH_KEEPER),
    ]);

    expect(store.ids()).toEqual([
      storedId("dentist@user.keeper.sh"),
      storedId("floating-dinner@example.com"),
    ]);
  });

  it("fails the fetch when an unreadable resource carries no UID to hold on to", async () => {
    answerWith([resource(STANDUP), resource(FLOATING_WITHOUT_UID)]);

    await expect(createFetcher().fetchEvents()).rejects.toBeInstanceOf(CalDAVUnreadableResourceError);
  });
});
