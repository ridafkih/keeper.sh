import { PGlite } from "@electric-sql/pglite";
import { buildEventStateInsertRow, insertEventStatesWithConflictResolution } from "@keeper.sh/calendar";
import { parseOutlookEvents } from "@keeper.sh/calendar/outlook";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createKeeperApi } from "../../../src/read-models";
import type { KeeperDatabase } from "../../../src/types";
import { createOutlookCalendarFake } from "../../helpers/outlook-calendar-fake";
import { SERIES_DATABASE_DDL } from "../../helpers/series-database";

vi.mock("@/utils/safe-fetch-options", () => ({ safeFetchOptions: {} }));

const USER_ID = "user-outlook";
const ACCOUNT_ID = "00000000-0000-4000-8000-0000000000a3";
const CREDENTIAL_ID = "00000000-0000-4000-8000-0000000000b3";
const CALENDAR_ID = "00000000-0000-4000-8000-0000000000c3";
const WINDOW = { from: new Date("2027-02-01T00:00:00Z"), to: new Date("2027-04-01T00:00:00Z") };
const GRAPH_EVENTS = "https://graph.microsoft.com/v1.0/me/events";
const HTML_BODY = "<html><body><b>Bring</b> shoes</body></html>";
const ATTENDEES = [{ emailAddress: { address: "friend@example.com" }, status: { response: "accepted" }, type: "required" }];

const client = new PGlite();
const database = drizzle(client) as unknown as KeeperDatabase;
const keeperApi = createKeeperApi(database, { encryptionKey: "key" });
let outlook = createOutlookCalendarFake();

const describeInstances = (): string[] => parseOutlookEvents(outlook.listAllInstances())
  .map(({ startTime, title }) => `${startTime.toISOString().slice(0, 16)} ${title}`)
  .filter((line) => line < "2027-04");

const describeStored = async (): Promise<string[]> => {
  const events = await keeperApi.getEventsInRange(USER_ID, WINDOW);
  return events.map(({ startTime, title }) => `${startTime.slice(0, 16)} ${title}`);
};

const findEventId = async (startTime: string): Promise<string> => {
  const events = await keeperApi.getEventsInRange(USER_ID, WINDOW);
  return events.find((candidate) => candidate.startTime === new Date(startTime).toISOString())?.id ?? "";
};

const ingest = async (): Promise<void> => {
  await client.query(`delete from event_states`);
  await insertEventStatesWithConflictResolution(
    database as never,
    parseOutlookEvents(outlook.listAllInstances())
      .filter(({ startTime }) => startTime < WINDOW.to)
      .map((event) => buildEventStateInsertRow(CALENDAR_ID, event)),
  );
  outlook.requests.length = 0;
};

const patch = (id: string, body: object) =>
  outlook.fetch(`${GRAPH_EVENTS}/${id}`, { body: JSON.stringify(body), method: "PATCH" });

const listWrites = () => outlook.requests.filter(({ method }) => method !== "GET");

beforeAll(async () => {
  await client.exec(SERIES_DATABASE_DDL);
  await client.query(
    `insert into oauth_credentials values ($1, 'token', 'refresh', '2099-01-01T00:00:00Z')`,
    [CREDENTIAL_ID],
  );
  await client.query(
    `insert into calendar_accounts ("id", "provider", "email", "oauthCredentialId", "userId")
     values ($1, 'outlook', 'user@example.com', $2, $3)`,
    [ACCOUNT_ID, CREDENTIAL_ID, USER_ID],
  );
  await client.query(
    `insert into calendars ("id", "accountId", "userId", "name", "externalCalendarId")
     values ($1, $2, $3, 'Outlook', 'calendar-id')`,
    [CALENDAR_ID, ACCOUNT_ID, USER_ID],
  );
});

beforeEach(async () => {
  outlook = createOutlookCalendarFake();
  vi.stubGlobal("fetch", outlook.fetch);
  outlook.events.set("climbing", {
    attendees: ATTENDEES,
    body: { content: HTML_BODY, contentType: "html" },
    end: { dateTime: "2027-02-05T00:00:00.0000000", timeZone: "UTC" },
    iCalUId: "climbing",
    id: "climbing",
    isAllDay: false,
    isOrganizer: true,
    location: { displayName: "Joe Rockheads" },
    originalStartTimeZone: "Eastern Standard Time",
    recurrence: {
      pattern: {
        dayOfMonth: 0,
        daysOfWeek: ["thursday"],
        firstDayOfWeek: "sunday",
        index: "first",
        interval: 1,
        month: 0,
        type: "weekly",
      },
      range: { endDate: "0001-01-01", startDate: "2027-02-04", type: "noEnd" },
    },
    showAs: "busy",
    start: { dateTime: "2027-02-04T23:00:00.0000000", timeZone: "UTC" },
    subject: "Climbing",
    type: "seriesMaster",
  });
  await patch("climbing-2027-02-11", { subject: "Early exception" });
  await outlook.fetch(`${GRAPH_EVENTS}/climbing-2027-02-25`, { method: "DELETE" });
  await patch("climbing-2027-03-04", { categories: ["Important"], subject: "Late exception" });
  await ingest();
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await client.close();
});

describe("Outlook recurring events", () => {
  it("refuses to guess the scope", async () => {
    const eventId = await findEventId("2027-02-18T23:00:00Z");

    const updated = await keeperApi.updateEvent(USER_ID, eventId, { title: "Changed" });
    const deleted = await keeperApi.deleteEvent(USER_ID, eventId);

    expect(updated.error).toMatch(/Retry with a scope/u);
    expect(deleted.error).toMatch(/Retry with a scope/u);
    expect(listWrites()).toEqual([]);
  });

  it("updates and deletes one occurrence", async () => {
    await keeperApi.updateEvent(USER_ID, await findEventId("2027-02-18T23:00:00Z"), { title: "Bouldering" }, "this");
    await keeperApi.deleteEvent(USER_ID, await findEventId("2027-03-11T23:00:00Z"), "this");

    expect(listWrites().map(({ method, url }) => [method, url.pathname.split("/").at(-1)])).toEqual([
      ["PATCH", "climbing-2027-02-18"],
      ["DELETE", "climbing-2027-03-11"],
    ]);
    expect(await describeStored()).toEqual(describeInstances());
  });

  it("splits the series, restoring what Outlook resets on both sides", async () => {
    const result = await keeperApi.updateEvent(
      USER_ID,
      await findEventId("2027-02-18T23:00:00Z"),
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
    expect(await describeStored()).toEqual(describeInstances());
    expect(outlook.events.get("climbing")?.recurrence?.range).toEqual({
      endDate: "2027-02-11",
      recurrenceTimeZone: "Eastern Standard Time",
      startDate: "2027-02-04",
      type: "endDate",
    });
    const post = outlook.requests.find(({ method }) => method === "POST");
    expect(post?.url.pathname).toBe("/v1.0/me/calendars/calendar-id/events");
    expect(post?.body).toMatchObject({
      attendees: [{ emailAddress: { address: "friend@example.com" }, type: "required" }],
      body: { content: HTML_BODY, contentType: "html" },
      recurrence: {
        pattern: { daysOfWeek: ["tuesday"], interval: 1, type: "weekly" },
        range: { startDate: "2027-02-16", type: "noEnd" },
      },
      start: { dateTime: "2027-02-16T19:00:00", timeZone: "Eastern Standard Time" },
    });
    expect(outlook.listAllInstances().find(({ subject }) => subject === "Late exception")?.categories).toEqual(["Important"]);
    expect(await keeperApi.getEvent(USER_ID, String(result.eventId))).toMatchObject({
      startTime: "2027-02-17T00:00:00.000Z",
      title: "Bouldering",
    });
  });

  it("removes the new series when Outlook refuses to end the old one", async () => {
    outlook.refusePatch("climbing");

    const result = await keeperApi.updateEvent(
      USER_ID,
      await findEventId("2027-02-18T23:00:00Z"),
      { title: "Bouldering" },
      "this_and_following",
    );

    expect(result).toEqual({ error: "Access is denied.", success: false });
    expect(outlook.events.has("created1")).toBe(false);
    expect(await describeStored()).toEqual(describeInstances());
  });

  it("names a new time zone the way Outlook does", async () => {
    await keeperApi.updateEvent(
      USER_ID,
      await findEventId("2027-02-18T23:00:00Z"),
      { startTime: "2027-02-18T18:00:00", startTimeZone: "Europe/Madrid" },
      "this_and_following",
    );

    const post = outlook.requests.find(({ method }) => method === "POST");
    expect(post?.body?.start).toEqual({ dateTime: "2027-02-18T18:00:00", timeZone: "Central Europe Standard Time" });
  });

  it("deletes this and following occurrences", async () => {
    await keeperApi.deleteEvent(USER_ID, await findEventId("2027-02-18T23:00:00Z"), "this_and_following");

    expect(describeInstances()).toEqual(["2027-02-04T23:00 Climbing", "2027-02-11T23:00 Early exception"]);
    expect(await describeStored()).toEqual(describeInstances());
  });

  it("changes the details of the whole series without touching its recurrence", async () => {
    await keeperApi.updateEvent(
      USER_ID,
      await findEventId("2027-02-18T23:00:00Z"),
      { description: "Bring chalk", title: "Bouldering" },
      "all",
    );

    const [first] = listWrites();
    expect(first?.body).toEqual({ body: { content: "Bring chalk", contentType: "text" }, subject: "Bouldering" });
    expect(listWrites()).toHaveLength(3);
    expect(outlook.listAllInstances().every(({ body }) => body?.content?.includes("Bring chalk"))).toBe(true);
    expect(describeInstances().slice(0, 4)).toEqual([
      "2027-02-04T23:00 Bouldering",
      "2027-02-11T23:00 Early exception",
      "2027-02-18T23:00 Bouldering",
      "2027-03-04T23:00 Late exception",
    ]);
    expect(await describeStored()).toEqual(describeInstances());
  });

  it("moves the whole series and deletes it", async () => {
    await keeperApi.updateEvent(
      USER_ID,
      await findEventId("2027-02-18T23:00:00Z"),
      { startTime: "2027-02-17T22:00:00Z" },
      "all",
    );

    expect(describeInstances().slice(0, 5)).toEqual([
      "2027-02-03T22:00 Climbing",
      "2027-02-10T22:00 Early exception",
      "2027-02-17T22:00 Climbing",
      "2027-03-03T22:00 Late exception",
      "2027-03-10T22:00 Climbing",
    ]);
    expect(await describeStored()).toEqual(describeInstances());

    await keeperApi.deleteEvent(USER_ID, await findEventId("2027-02-17T22:00:00Z"), "all");
    expect(outlook.events.size).toBe(0);
    expect(await describeStored()).toEqual([]);
  });

  it("splits an all-day series that ends on a date", async () => {
    outlook.events.clear();
    outlook.events.set("rent", {
      end: { dateTime: "2027-02-02T00:00:00.0000000", timeZone: "UTC" },
      iCalUId: "rent",
      id: "rent",
      isAllDay: true,
      isOrganizer: true,
      originalStartTimeZone: "Eastern Standard Time",
      recurrence: {
        pattern: { interval: 1, type: "daily" },
        range: { endDate: "2027-02-10", startDate: "2027-02-01", type: "endDate" },
      },
      start: { dateTime: "2027-02-01T00:00:00.0000000", timeZone: "UTC" },
      subject: "Trip",
      type: "seriesMaster",
    });
    await ingest();

    const result = await keeperApi.updateEvent(
      USER_ID,
      await findEventId("2027-02-05T00:00:00Z"),
      { title: "Return trip" },
      "this_and_following",
    );

    expect(result.error).toBeUndefined();
    expect(outlook.events.get("rent")?.recurrence?.range).toMatchObject({ endDate: "2027-02-04", type: "endDate" });
    expect(outlook.events.get("created1")).toMatchObject({
      isAllDay: true,
      recurrence: { range: { endDate: "2027-02-10", startDate: "2027-02-05", type: "endDate" } },
    });
    expect(await describeStored()).toEqual(describeInstances());
    expect(describeInstances()).toHaveLength(10);
  });
});
