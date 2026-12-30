import { PGlite } from "@electric-sql/pglite";
import {
  buildEventStateInsertRow,
  buildSourceEventsToAdd,
  buildSourceEventStateIdsToRemove,
  insertEventStatesWithConflictResolution,
  parseStoredSourceEventStates,
} from "@keeper.sh/calendar";
import type { StoredSourceEventState } from "@keeper.sh/calendar";
import { parseGoogleEvents } from "@keeper.sh/calendar/google";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createKeeperApi } from "../../../src/read-models";
import type { KeeperDatabase } from "../../../src/types";
import { createGoogleCalendarFake } from "../../helpers/google-calendar-fake";
import { SERIES_DATABASE_DDL } from "../../helpers/series-database";

vi.mock("@/utils/safe-fetch-options", () => ({ safeFetchOptions: {} }));

const USER_ID = "user-google";
const ACCOUNT_ID = "00000000-0000-4000-8000-0000000000a2";
const CREDENTIAL_ID = "00000000-0000-4000-8000-0000000000b2";
const CALENDAR_ID = "00000000-0000-4000-8000-0000000000c2";
const WINDOW = { from: new Date("2027-02-01T00:00:00Z"), to: new Date("2027-04-01T00:00:00Z") };

const client = new PGlite();
const database = drizzle(client) as unknown as KeeperDatabase;
const keeperApi = createKeeperApi(database, { encryptionKey: "key" });
let google = createGoogleCalendarFake();

const listSourceEvents = () => parseGoogleEvents(google.listAllInstances())
  .filter(({ endTime, startTime }) => endTime > WINDOW.from && startTime < WINDOW.to);

const countIngestChanges = async (): Promise<number> => {
  const { rows } = await client.query<StoredSourceEventState>(
    `select * from event_states where "calendarId" = $1 and "endTime" > $2 and "startTime" < $3`,
    [CALENDAR_ID, WINDOW.from, WINDOW.to],
  );
  const stored = parseStoredSourceEventStates(rows);
  const incoming = listSourceEvents();
  return buildSourceEventsToAdd(stored, incoming).length
    + buildSourceEventStateIdsToRemove(stored, incoming).length;
};

const describeInstances = (): string[] => google.listAllInstances()
  .map(({ start, summary }) => `${start?.date ?? new Date(start?.dateTime ?? 0).toISOString().slice(0, 16)} ${summary}`)
  .filter((line) => line < "2027-04");

const findEventId = async (startTime: string): Promise<string> => {
  const events = await keeperApi.getEventsInRange(USER_ID, WINDOW);
  const event = events.find((candidate) => candidate.startTime === new Date(startTime).toISOString());
  return event?.id ?? "";
};

const ingest = async (): Promise<void> => {
  await insertEventStatesWithConflictResolution(
    database as never,
    listSourceEvents().map((event) => buildEventStateInsertRow(CALENDAR_ID, event)),
  );
};

const patch = (id: string, body: object) => google.fetch(
  `https://www.googleapis.com/calendar/v3/calendars/primary/events/${id}`,
  { body: JSON.stringify(body), method: "PATCH" },
);

beforeAll(async () => {
  await client.exec(SERIES_DATABASE_DDL);
  await client.query(
    `insert into oauth_credentials values ($1, 'token', 'refresh', '2099-01-01T00:00:00Z')`,
    [CREDENTIAL_ID],
  );
  await client.query(
    `insert into calendar_accounts ("id", "provider", "email", "oauthCredentialId", "userId")
     values ($1, 'google', 'user@example.com', $2, $3)`,
    [ACCOUNT_ID, CREDENTIAL_ID, USER_ID],
  );
  await client.query(
    `insert into calendars ("id", "accountId", "userId", "name", "externalCalendarId")
     values ($1, $2, $3, 'Google', 'primary')`,
    [CALENDAR_ID, ACCOUNT_ID, USER_ID],
  );
});

beforeEach(async () => {
  google = createGoogleCalendarFake();
  vi.stubGlobal("fetch", google.fetch);
  google.events.set("climbing", {
    attendees: [{ email: "friend@example.com", responseStatus: "accepted" }],
    conferenceData: {
      conferenceId: "abc-defg-hij",
      conferenceSolution: { key: { type: "hangoutsMeet" }, name: "Google Meet" },
    },
    description: "Bring shoes",
    end: { dateTime: "2027-02-04T19:00:00-05:00", timeZone: "America/Toronto" },
    iCalUID: "climbing@google.com",
    id: "climbing",
    location: "Joe Rockheads",
    organizer: { email: "user@example.com", self: true },
    recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=TH"],
    start: { dateTime: "2027-02-04T18:00:00-05:00", timeZone: "America/Toronto" },
    summary: "Climbing",
  });
  await patch("climbing_20270211T230000Z", { summary: "Early exception" });
  await google.fetch(
    "https://www.googleapis.com/calendar/v3/calendars/primary/events/climbing_20270225T230000Z",
    { method: "DELETE" },
  );
  await patch("climbing_20270304T230000Z", {
    attendees: [{ email: "friend@example.com", responseStatus: "declined" }],
    summary: "Late exception",
  });
  await client.query(`delete from event_states`);
  await ingest();
  google.requests.length = 0;
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await client.close();
});

const listWrites = () => google.requests.filter(({ method }) => method !== "GET");

describe("Google recurring events without a scope", () => {
  it("refuses and writes nothing", async () => {
    const eventId = await findEventId("2027-02-18T23:00:00Z");

    const updated = await keeperApi.updateEvent(USER_ID, eventId, { title: "Changed" });
    const deleted = await keeperApi.deleteEvent(USER_ID, eventId);

    expect(updated.error).toMatch(/'this_and_following'/u);
    expect(deleted.error).toMatch(/'this_and_following'/u);
    expect(listWrites()).toEqual([]);
  });
});

describe("one occurrence of a Google series", () => {
  it("is updated on its own", async () => {
    const eventId = await findEventId("2027-02-18T23:00:00Z");

    expect(await keeperApi.updateEvent(USER_ID, eventId, { title: "Bouldering" }, "this")).toEqual({ success: true });

    expect(listWrites().map(({ body, url }) => [url.pathname.split("/").at(-1), body])).toEqual([
      ["climbing_20270218T230000Z", { summary: "Bouldering" }],
    ]);
    expect(await countIngestChanges()).toBe(0);
  });

  it("is deleted on its own", async () => {
    await keeperApi.deleteEvent(USER_ID, await findEventId("2027-02-18T23:00:00Z"), "this");

    expect(google.events.get("climbing_20270218T230000Z")?.status).toBe("cancelled");
    expect(google.events.has("climbing")).toBe(true);
    expect(await countIngestChanges()).toBe(0);
  });
});

describe("this and following occurrences of a Google series", () => {
  it("moves them to a new series across a DST change and keeps exceptions", async () => {
    const eventId = await findEventId("2027-02-18T23:00:00Z");

    const result = await keeperApi.updateEvent(
      USER_ID,
      eventId,
      { startTime: "2027-02-16T19:00:00", startTimeZone: "America/Toronto", title: "Bouldering" },
      "this_and_following",
    );

    expect(result.error).toBeUndefined();
    expect(describeInstances()).toEqual([
      "2027-02-04T23:00 Climbing",
      "2027-02-11T23:00 Early exception",
      "2027-02-17T00:00 Bouldering",
      "2027-03-03T00:00 Late exception",
      "2027-03-10T00:00 Bouldering",
      "2027-03-16T23:00 Bouldering",
      "2027-03-23T23:00 Bouldering",
      "2027-03-30T23:00 Bouldering",
    ]);
    const continuation = google.events.get("created1");
    expect(continuation).toMatchObject({
      attendees: [{ email: "friend@example.com" }],
      conferenceData: { createRequest: { conferenceSolutionKey: { type: "hangoutsMeet" } } },
      description: "Bring shoes",
      location: "Joe Rockheads",
      start: { timeZone: "America/Toronto" },
    });
    expect(continuation).not.toHaveProperty("organizer");
    const late = google.listAllInstances().find(({ summary }) => summary === "Late exception");
    expect(late?.attendees).toEqual([{ email: "friend@example.com", responseStatus: "declined" }]);
    expect(await keeperApi.getEvent(USER_ID, String(result.eventId))).toMatchObject({
      startTime: "2027-02-17T00:00:00.000Z",
      title: "Bouldering",
    });
    expect(await countIngestChanges()).toBe(0);
  });

  it("removes the new series when Google refuses to end the old one", async () => {
    google.refusePatch("climbing");

    const result = await keeperApi.updateEvent(
      USER_ID,
      await findEventId("2027-02-18T23:00:00Z"),
      { title: "Bouldering" },
      "this_and_following",
    );

    expect(result).toEqual({ error: "Forbidden", success: false });
    expect(google.events.has("created1")).toBe(false);
    expect(await countIngestChanges()).toBe(0);
  });

  it("refuses to split a series someone else organizes", async () => {
    await patch("climbing", { organizer: { email: "boss@example.com", self: false } });
    const eventId = await findEventId("2027-02-18T23:00:00Z");
    google.requests.length = 0;

    const updated = await keeperApi.updateEvent(USER_ID, eventId, { title: "Mine" }, "this_and_following");
    const deleted = await keeperApi.deleteEvent(USER_ID, eventId, "this_and_following");

    expect(updated.error).toMatch(/Someone else organizes/u);
    expect(deleted.error).toMatch(/Someone else organizes/u);
    expect(listWrites()).toEqual([]);
  });

  it("deletes them", async () => {
    await keeperApi.deleteEvent(USER_ID, await findEventId("2027-02-18T23:00:00Z"), "this_and_following");

    expect(describeInstances()).toEqual(["2027-02-04T23:00 Climbing", "2027-02-11T23:00 Early exception"]);
    expect(google.events.get("climbing")?.recurrence?.[0]).toContain("UNTIL=20270218T225959Z");
    expect(await countIngestChanges()).toBe(0);
  });
});

describe("a whole Google series", () => {
  it("changes details and keeps occurrences that already differ", async () => {
    const result = await keeperApi.updateEvent(
      USER_ID,
      await findEventId("2027-02-18T23:00:00Z"),
      { location: "Basecamp", title: "Bouldering" },
      "all",
    );

    expect(result.success).toBe(true);
    expect(google.events.get("climbing")?.recurrence).toEqual(["RRULE:FREQ=WEEKLY;BYDAY=TH"]);
    expect(describeInstances().slice(0, 4)).toEqual([
      "2027-02-04T23:00 Bouldering",
      "2027-02-11T23:00 Early exception",
      "2027-02-18T23:00 Bouldering",
      "2027-03-04T23:00 Late exception",
    ]);
    expect(new Set(google.listAllInstances().map(({ location }) => location))).toEqual(new Set(["Basecamp"]));
    expect(await countIngestChanges()).toBe(0);
  });

  it("applies a change that only affects formatting", async () => {
    await keeperApi.updateEvent(
      USER_ID,
      await findEventId("2027-02-18T23:00:00Z"),
      { description: "<b>Bring shoes</b>" },
      "all",
    );

    expect(new Set(google.listAllInstances().map(({ description }) => description)))
      .toEqual(new Set(["<b>Bring shoes</b>"]));
  });

  it.each(["keep", "reset"] as const)(
    "moves by a week whether Google would %s exceptions",
    async (policy) => {
      google.setExceptionPolicy(policy);

      const result = await keeperApi.updateEvent(
        USER_ID,
        await findEventId("2027-02-18T23:00:00Z"),
        { startTime: "2027-02-25T23:00:00Z" },
        "all",
      );

      expect(result.error).toBeUndefined();
      expect(describeInstances()).toEqual([
        "2027-02-11T23:00 Climbing",
        "2027-02-18T23:00 Early exception",
        "2027-02-25T23:00 Climbing",
        "2027-03-11T23:00 Late exception",
        "2027-03-18T22:00 Climbing",
        "2027-03-25T22:00 Climbing",
      ]);
      expect(await countIngestChanges()).toBe(0);
    },
  );

  it("is deleted", async () => {
    await keeperApi.deleteEvent(USER_ID, await findEventId("2027-02-18T23:00:00Z"), "all");

    expect(google.events.has("climbing")).toBe(false);
    expect(await keeperApi.getEventsInRange(USER_ID, WINDOW)).toEqual([]);
  });
});
