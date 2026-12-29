import { PGlite } from "@electric-sql/pglite";
import {
  buildSourceEventsToAdd,
  buildSourceEventStateIdsToRemove,
  parseStoredSourceEventStates,
} from "@keeper.sh/calendar";
import type { StoredSourceEventState } from "@keeper.sh/calendar";
import { parseCalDAVSourceEvents } from "@keeper.sh/calendar/caldav";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createKeeperApi } from "../../../src/read-models";
import type { KeeperDatabase, KeeperEvent } from "../../../src/types";
import { createCalDAVTestServer } from "../../helpers/caldav-test-server";

vi.mock("@keeper.sh/database", async (importOriginal) => ({
  ...await importOriginal<object>(),
  decryptPassword: vi.fn(() => "app-specific-password"),
}));

vi.mock("@keeper.sh/calendar/safe-fetch", () => ({
  createSafeFetch: vi.fn(() => (input: string | Request | URL, init?: RequestInit) => fetch(input, init)),
}));

vi.mock("@/utils/safe-fetch-options", () => ({ safeFetchOptions: {} }));

const USER_ID = "user-series";
const CALDAV_ACCOUNT_ID = "00000000-0000-4000-8000-0000000000a1";
const CALDAV_CREDENTIAL_ID = "00000000-0000-4000-8000-0000000000b1";
const CALDAV_CALENDAR_ID = "00000000-0000-4000-8000-0000000000c1";
const GOOGLE_ACCOUNT_ID = "00000000-0000-4000-8000-0000000000a2";
const GOOGLE_CREDENTIAL_ID = "00000000-0000-4000-8000-0000000000b2";
const GOOGLE_CALENDAR_ID = "00000000-0000-4000-8000-0000000000c2";
const SERIES_ID = "00000000-0000-4000-8000-0000000000e1";
const GOOGLE_SERIES_ID = "00000000-0000-4000-8000-0000000000e2";
const SERIES_UID = "climbing@fastmail.example";
const THIRD_OCCURRENCE_ID = `occurrence:${SERIES_ID}:${Date.parse("2027-02-18T23:00:00Z")}`;

const DDL = `
create table oauth_credentials (
  "id" uuid primary key, "accessToken" text not null, "refreshToken" text not null, "expiresAt" timestamptz not null
);
create table caldav_credentials (
  "id" uuid primary key, "authMethod" text not null, "serverUrl" text not null,
  "username" text not null, "encryptedPassword" text not null
);
create table calendar_accounts (
  "id" uuid primary key, "provider" text not null, "email" text,
  "needsReauthentication" boolean not null default false,
  "oauthCredentialId" uuid, "caldavCredentialId" uuid, "userId" text not null
);
create table calendars (
  "id" uuid primary key, "accountId" uuid not null, "userId" text not null, "name" text not null,
  "url" text, "calendarUrl" text, "externalCalendarId" text,
  "calendarType" text not null default 'caldav', "capabilities" text[] not null default '{"pull","push"}'
);
create table event_states (
  "id" uuid primary key default gen_random_uuid(), "calendarId" uuid not null, "availability" text,
  "conference" text, "createdAt" timestamptz not null default now(), "description" text,
  "endTime" timestamptz not null, "exceptionDates" text, "isAllDay" boolean, "location" text,
  "meetingLink" text, "recurrenceId" timestamptz, "recurrenceRule" text, "sourceEventId" text,
  "sourceEventType" text, "sourceEventUid" text, "startTime" timestamptz not null,
  "startTimeZone" text, "title" text
);
create unique index on event_states ("calendarId", "sourceEventId") where "sourceEventId" is not null;
create unique index on event_states ("calendarId", "sourceEventUid", "recurrenceId")
  where "sourceEventId" is null and "recurrenceId" is not null;
create unique index on event_states ("calendarId", "sourceEventUid", "startTime", "endTime")
  where "sourceEventId" is null and "recurrenceId" is null;
create table user_events (
  "id" uuid primary key default gen_random_uuid(), "calendarId" uuid not null, "userId" text not null,
  "sourceEventUid" text, "title" text, "description" text, "location" text, "availability" text,
  "isAllDay" boolean, "startTime" timestamptz not null, "endTime" timestamptz not null, "startTimeZone" text
);
`;

const SERIES_ICS = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "PRODID:-//Test//EN",
  "BEGIN:VEVENT",
  `UID:${SERIES_UID}`,
  "DTSTAMP:20260101T000000Z",
  "DTSTART;TZID=America/Toronto:20270204T180000",
  "DTEND;TZID=America/Toronto:20270204T190000",
  "RRULE:FREQ=WEEKLY;BYDAY=TH",
  "SUMMARY:Climbing",
  "DESCRIPTION:Bring shoes",
  "BEGIN:VALARM",
  "ACTION:DISPLAY",
  "DESCRIPTION:Reminder",
  "TRIGGER:-PT15M",
  "END:VALARM",
  "END:VEVENT",
  "END:VCALENDAR",
  "",
].join("\r\n");

const server = createCalDAVTestServer();
const seriesPath = new URL("climbing.ics", server.collectionUrl).pathname;
const client = new PGlite();
const database = drizzle(client) as unknown as KeeperDatabase;
const onSourceEventChanged = vi.fn(() => Promise.resolve());
const keeperApi = createKeeperApi(database, { encryptionKey: "key", onSourceEventChanged });

const listEvents = (): Promise<KeeperEvent[]> => keeperApi.getEventsInRange(USER_ID, {
  from: new Date("2027-02-01T00:00:00Z"),
  to: new Date("2027-03-20T00:00:00Z"),
});

const listStarts = async (): Promise<string[]> => {
  const events = await listEvents();
  return events.map(({ startTime }) => startTime);
};

const countIngestChanges = async (): Promise<number> => {
  const { rows } = await client.query<StoredSourceEventState>(
    `select * from event_states where "calendarId" = $1`,
    [CALDAV_CALENDAR_ID],
  );
  const stored = parseStoredSourceEventStates(rows);
  const incoming = [...server.objects.values()].flatMap(({ data }) => parseCalDAVSourceEvents(data));
  return buildSourceEventsToAdd(stored, incoming).length
    + buildSourceEventStateIdsToRemove(stored, incoming).length;
};

beforeAll(async () => {
  await client.exec(DDL);
  await client.query(
    `insert into caldav_credentials values ($1, 'basic', $2, 'user@example.com', 'encrypted')`,
    [CALDAV_CREDENTIAL_ID, server.origin],
  );
  await client.query(
    `insert into oauth_credentials values ($1, 'token', 'refresh', '2099-01-01T00:00:00Z')`,
    [GOOGLE_CREDENTIAL_ID],
  );
  await client.query(
    `insert into calendar_accounts ("id", "provider", "email", "caldavCredentialId", "oauthCredentialId", "userId")
     values ($1, 'fastmail', 'user@example.com', $2, null, $5), ($3, 'google', 'user@example.com', null, $4, $5)`,
    [CALDAV_ACCOUNT_ID, CALDAV_CREDENTIAL_ID, GOOGLE_ACCOUNT_ID, GOOGLE_CREDENTIAL_ID, USER_ID],
  );
  await client.query(
    `insert into calendars ("id", "accountId", "userId", "name", "calendarUrl")
     values ($1, $2, $5, 'Fastmail', $6), ($3, $4, $5, 'Google', null)`,
    [CALDAV_CALENDAR_ID, CALDAV_ACCOUNT_ID, GOOGLE_CALENDAR_ID, GOOGLE_ACCOUNT_ID, USER_ID, server.collectionUrl],
  );
});

beforeEach(async () => {
  onSourceEventChanged.mockClear();
  server.refuseWrites(null);
  server.objects.clear();
  server.objects.set(seriesPath, { data: SERIES_ICS, etag: '"etag-0"' });
  await client.query(`delete from event_states`);
  await client.query(
    `insert into event_states
       ("id", "calendarId", "sourceEventUid", "title", "description", "availability", "isAllDay", "startTime", "endTime", "startTimeZone", "recurrenceRule", "sourceEventType")
     values
       ($1, $2, $3, 'Climbing', 'Bring shoes', 'busy', false, '2027-02-04T23:00:00Z', '2027-02-05T00:00:00Z', 'America/Toronto', $4, 'default')`,
    [
      SERIES_ID,
      CALDAV_CALENDAR_ID,
      SERIES_UID,
      JSON.stringify({ byDay: [{ day: "TH" }], frequency: "WEEKLY" }),
    ],
  );
});

afterAll(async () => {
  await server.stop();
  await client.close();
});

describe("updating a recurring event from a CalDAV calendar", () => {
  it("asks for a scope and writes nothing without one", async () => {
    const updated = await keeperApi.updateEvent(USER_ID, THIRD_OCCURRENCE_ID, { title: "Changed" });
    const deleted = await keeperApi.deleteEvent(USER_ID, THIRD_OCCURRENCE_ID);

    expect(updated.error).toMatch(/'this_and_following'/u);
    expect(deleted.error).toMatch(/'this_and_following'/u);
    expect(server.objects.get(seriesPath)?.data).toBe(SERIES_ICS);
    expect(await listStarts()).toHaveLength(7);
  });

  it("moves this and following occurrences to Tuesdays given only a new start", async () => {
    const result = await keeperApi.updateEvent(
      USER_ID,
      THIRD_OCCURRENCE_ID,
      { startTime: "2027-02-16T18:00:00", startTimeZone: "America/Toronto" },
      "this_and_following",
    );

    expect(result.error).toBeUndefined();
    expect(server.objects.size).toBe(2);
    expect(await listStarts()).toEqual([
      "2027-02-04T23:00:00.000Z",
      "2027-02-11T23:00:00.000Z",
      "2027-02-16T23:00:00.000Z",
      "2027-02-23T23:00:00.000Z",
      "2027-03-02T23:00:00.000Z",
      "2027-03-09T23:00:00.000Z",
      "2027-03-16T22:00:00.000Z",
    ]);
    expect(await keeperApi.getEvent(USER_ID, String(result.eventId))).toMatchObject({
      endTime: "2027-02-17T00:00:00.000Z",
      startTime: "2027-02-16T23:00:00.000Z",
    });
    expect(await countIngestChanges()).toBe(0);
    expect(onSourceEventChanged).toHaveBeenCalledWith(USER_ID);
  });

  it("keeps the IDs of the series when one occurrence changes", async () => {
    const result = await keeperApi.updateEvent(
      USER_ID,
      THIRD_OCCURRENCE_ID,
      { title: "Bouldering" },
      "this",
    );

    expect(await keeperApi.getEvent(USER_ID, String(result.eventId))).toMatchObject({
      description: "Bring shoes",
      startTime: "2027-02-18T23:00:00.000Z",
      title: "Bouldering",
    });
    const events = await listEvents();
    expect(events.filter(({ eventStateId }) => eventStateId === SERIES_ID)).toHaveLength(6);
    expect(await countIngestChanges()).toBe(0);
  });

  it("moves the whole series in place", async () => {
    const result = await keeperApi.updateEvent(
      USER_ID,
      THIRD_OCCURRENCE_ID,
      { startTime: "2027-02-16T23:00:00Z" },
      "all",
    );

    expect(result.eventId).toBe(`occurrence:${SERIES_ID}:${Date.parse("2027-02-16T23:00:00Z")}`);
    const [firstStart] = await listStarts();
    expect(firstStart).toBe("2027-02-02T23:00:00.000Z");
    expect(await countIngestChanges()).toBe(0);
  });

  it("removes the new series when the server refuses to end the old one", async () => {
    server.refuseWrites({ body: "", path: seriesPath, status: 412, statusText: "Precondition Failed" });

    const result = await keeperApi.updateEvent(
      USER_ID,
      THIRD_OCCURRENCE_ID,
      { startTime: "2027-02-16T23:00:00Z" },
      "this_and_following",
    );

    expect(result.success).toBe(false);
    expect([...server.objects.keys()]).toEqual([seriesPath]);
    expect(await countIngestChanges()).toBe(0);
  });
});

describe("deleting a recurring event from a CalDAV calendar", () => {
  it("removes one occurrence", async () => {
    expect(await keeperApi.deleteEvent(USER_ID, THIRD_OCCURRENCE_ID, "this")).toEqual({ success: true });

    expect(await listStarts()).toHaveLength(6);
    expect(await listStarts()).not.toContain("2027-02-18T23:00:00.000Z");
    expect(await countIngestChanges()).toBe(0);
  });

  it("removes this and following occurrences", async () => {
    await keeperApi.deleteEvent(USER_ID, THIRD_OCCURRENCE_ID, "this_and_following");

    expect(await listStarts()).toEqual(["2027-02-04T23:00:00.000Z", "2027-02-11T23:00:00.000Z"]);
    expect(await countIngestChanges()).toBe(0);
  });

  it("removes the whole series", async () => {
    await keeperApi.deleteEvent(USER_ID, SERIES_ID, "all");

    expect(server.objects.size).toBe(0);
    expect(await listStarts()).toEqual([]);
  });
});

describe("recurring events from other providers", () => {
  it("refuses with the supported providers named", async () => {
    await client.query(
      `insert into event_states ("id", "calendarId", "sourceEventUid", "startTime", "endTime", "recurrenceRule")
       values ($1, $2, 'series@google.com', '2027-02-04T23:00:00Z', '2027-02-05T00:00:00Z', '{"frequency":"WEEKLY"}')`,
      [GOOGLE_SERIES_ID, GOOGLE_CALENDAR_ID],
    );

    const result = await keeperApi.updateEvent(USER_ID, GOOGLE_SERIES_ID, { title: "Changed" }, "all");

    expect(result.error).toMatch(/only be modified on CalDAV calendars/u);
  });
});
