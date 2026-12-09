import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createCalDAVEvent, deleteCalDAVEvent, updateCalDAVEvent } from "../../../src/mutations/providers/caldav";
import { createCalDAVTestServer } from "../../helpers/caldav-test-server";

vi.mock("@keeper.sh/database", () => ({
  decryptPassword: vi.fn(() => "app-specific-password"),
}));

vi.mock("@keeper.sh/calendar/safe-fetch", () => ({
  createSafeFetch: vi.fn(() => (input: string | Request | URL, init?: RequestInit) => fetch(input, init)),
}));

vi.mock("@keeper.sh/calendar/digest-fetch", () => ({
  createDigestAwareFetch: vi.fn(({ baseFetch }: { baseFetch: typeof fetch }) => ({ fetch: baseFetch })),
  resolveAuthMethod: vi.fn(),
}));

vi.mock("@/utils/safe-fetch-options", () => ({
  safeFetchOptions: {},
}));

const VALID_CALENDAR_DATA_REFUSAL = {
  body: '<?xml version="1.0" encoding="utf-8"?><d:error xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><c:valid-calendar-data/></d:error>',
  status: 403,
  statusText: "Forbidden",
};

const DENTIST = {
  calendarId: "calendar-1",
  endTime: "2026-12-10T18:00:00.000Z",
  startTime: "2026-12-10T17:00:00.000Z",
  startTimeZone: "America/New_York",
  title: "Dentist",
};

const server = createCalDAVTestServer();

const credentialsFor = (calendarUrl: string) => ({
  authMethod: "basic",
  calendarUrl,
  encryptedPassword: "encrypted",
  encryptionKey: "key",
  serverUrl: server.origin,
  username: "user@example.com",
});

const storedObjects = (): [string, string][] =>
  [...server.objects.entries()].map(([path, { data }]) => [path, data]);

afterAll(async () => {
  await server.stop();
});

beforeEach(() => {
  server.objects.clear();
  server.refuseWrites(null);
});

describe("creating an event on a CalDAV calendar", () => {
  it("reports the server's refusal instead of success", async () => {
    server.refuseWrites(VALID_CALENDAR_DATA_REFUSAL);

    const result = await createCalDAVEvent(credentialsFor(server.collectionUrl), DENTIST);

    expect(result.success).toBe(false);
    expect(result.error).toContain("403");
    expect(result.error).toContain("valid-calendar-data");
    expect(server.objects.size).toBe(0);
  });

  it("writes into the calendar collection when the stored URL has no trailing slash", async () => {
    const result = await createCalDAVEvent(credentialsFor(server.collectionUrl.replace(/\/$/u, "")), DENTIST);

    expect(result.success).toBe(true);
    const [[path] = []] = storedObjects();
    expect(path).toBe(new URL(`${String(result.sourceEventUid)}.ics`, server.collectionUrl).pathname);
  });

  it("declares a VTIMEZONE for the TZID its times are written in", async () => {
    await createCalDAVEvent(credentialsFor(server.collectionUrl), DENTIST);

    const [[, data = ""] = []] = storedObjects();
    expect(data).toContain("DTSTART;TZID=America/New_York:20261210T120000");
    expect(data).toContain("BEGIN:VTIMEZONE");
    expect(data).toContain("TZID:America/New_York");
  });
});

describe("updating an event on a CalDAV calendar", () => {
  it("reports the server's refusal instead of success", async () => {
    const created = await createCalDAVEvent(credentialsFor(server.collectionUrl), DENTIST);
    server.refuseWrites(VALID_CALENDAR_DATA_REFUSAL);

    const result = await updateCalDAVEvent(
      credentialsFor(server.collectionUrl),
      String(created.sourceEventUid),
      { title: "Dentist (moved)" },
    );

    expect(result.success).toBe(false);
    expect(result.error).toContain("403");
    const [[, data = ""] = []] = storedObjects();
    expect(data).toContain("SUMMARY:Dentist\r\n");
  });

  it("keeps the VTIMEZONE its rewritten times depend on", async () => {
    const created = await createCalDAVEvent(credentialsFor(server.collectionUrl), DENTIST);

    const result = await updateCalDAVEvent(
      credentialsFor(server.collectionUrl),
      String(created.sourceEventUid),
      { endTime: "2026-12-11T18:00:00.000Z", startTime: "2026-12-11T17:00:00.000Z" },
    );

    expect(result.success).toBe(true);
    const [[, data = ""] = []] = storedObjects();
    expect(data).toContain("DTSTART;TZID=America/New_York:20261211T120000");
    expect(data).toContain("BEGIN:VTIMEZONE");
  });
});

describe("deleting an event on a CalDAV calendar", () => {
  it("reports the server's refusal instead of success", async () => {
    const created = await createCalDAVEvent(credentialsFor(server.collectionUrl), DENTIST);
    server.refuseWrites({ body: "", status: 403, statusText: "Forbidden" });

    const result = await deleteCalDAVEvent(credentialsFor(server.collectionUrl), String(created.sourceEventUid));

    expect(result.success).toBe(false);
    expect(result.error).toContain("403");
    expect(server.objects.size).toBe(1);
  });

  it("removes the object when the server accepts", async () => {
    const created = await createCalDAVEvent(credentialsFor(server.collectionUrl), DENTIST);

    const result = await deleteCalDAVEvent(credentialsFor(server.collectionUrl), String(created.sourceEventUid));

    expect(result.success).toBe(true);
    expect(server.objects.size).toBe(0);
  });
});
