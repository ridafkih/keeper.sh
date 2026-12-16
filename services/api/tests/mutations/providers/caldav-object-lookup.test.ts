import { beforeEach, describe, expect, it, vi } from "vitest";
import { createCalDAVEvent, deleteCalDAVEvent, updateCalDAVEvent } from "../../../src/mutations/providers/caldav";

const SERVER_URL = "https://dav.example.com/dav/";
const PRINCIPAL_PATH = "/dav/principal/";
const HOME_PATH = "/dav/calendars/";
const CALENDAR_PATH = "/dav/calendars/personal/";

interface StoredObject {
  data: string;
  etag: string;
}

const { server } = vi.hoisted(() => ({
  server: {
    objects: new Map<string, StoredObject>(),
    revision: 0,
    writes: [] as { method: string; path: string; ifMatch: string | null }[],
  },
}));

const multistatus = (responses: string): Response =>
  new Response(`<?xml version="1.0" encoding="utf-8"?><d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">${responses}</d:multistatus>`, {
    headers: { "content-type": "application/xml; charset=utf-8" },
    status: 207,
  });

const propResponse = (href: string, props: string): string =>
  `<d:response><d:href>${href}</d:href><d:propstat><d:prop>${props}</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`;

const objectResponse = (path: string, object: StoredObject): string =>
  propResponse(path, `<d:getetag>${object.etag}</d:getetag><c:calendar-data><![CDATA[${object.data}]]></c:calendar-data>`);

const nextEtag = (): string => {
  server.revision += 1;
  return `"rev-${String(server.revision)}"`;
};

const answerPropfind = (path: string): Response => {
  if (path === HOME_PATH || path === CALENDAR_PATH) {
    return multistatus(propResponse(path, "<d:resourcetype><d:collection/></d:resourcetype>"));
  }
  return multistatus(propResponse(
    PRINCIPAL_PATH,
    `<d:current-user-principal><d:href>${PRINCIPAL_PATH}</d:href></d:current-user-principal><c:calendar-home-set><d:href>${HOME_PATH}</d:href></c:calendar-home-set>`,
  ));
};

const answerMultiGet = (body: string): Response => {
  const paths = [...body.matchAll(/<d:href>([^<]+)<\/d:href>/gu)].map(([, href]) => decodeURI(href ?? ""));
  if (paths.some((path) => !server.objects.has(path))) {
    return new Response(null, { status: 404 });
  }
  return multistatus(paths.map((path) => {
    const object = server.objects.get(path);
    if (!object) {
      return "";
    }
    return objectResponse(path, object);
  }).join(""));
};

const answerCalendarQuery = (): Response =>
  multistatus([...server.objects].map(([path, object]) => objectResponse(path, object)).join(""));

const answerPut = (path: string, request: Request, body: string): Response => {
  const ifMatch = request.headers.get("if-match");
  server.writes.push({ ifMatch, method: "PUT", path });
  if (request.headers.get("if-none-match") === "*") {
    const assignedPath = `${CALENDAR_PATH}item-${String(server.objects.size + 1)}`;
    server.objects.set(assignedPath, { data: body, etag: nextEtag() });
    return new Response(null, { headers: { location: assignedPath }, status: 201 });
  }
  const existing = server.objects.get(path);
  if (!existing || (ifMatch && ifMatch !== existing.etag)) {
    return new Response(null, { status: 412 });
  }
  server.objects.set(path, { data: body, etag: nextEtag() });
  return new Response(null, { status: 204 });
};

const answerDelete = (path: string, request: Request): Response => {
  const ifMatch = request.headers.get("if-match");
  server.writes.push({ ifMatch, method: "DELETE", path });
  const existing = server.objects.get(path);
  if (!existing) {
    return new Response(null, { status: 404 });
  }
  if (ifMatch && ifMatch !== existing.etag) {
    return new Response(null, { status: 412 });
  }
  server.objects.delete(path);
  return new Response(null, { status: 204 });
};

const serverAssignedHrefFetch = async (input: string, init?: RequestInit): Promise<Response> => {
  const request = new Request(input, init);
  const path = decodeURI(new URL(request.url).pathname);
  const body = await request.text();
  if (request.method === "PROPFIND") {
    return answerPropfind(path);
  }
  if (request.method === "REPORT" && body.includes("calendar-multiget")) {
    return answerMultiGet(body);
  }
  if (request.method === "REPORT" && body.includes("calendar-query")) {
    return answerCalendarQuery();
  }
  if (request.method === "PUT") {
    return answerPut(path, request, body);
  }
  if (request.method === "DELETE") {
    return answerDelete(path, request);
  }
  return new Response(null, { status: 404 });
};

vi.mock("../../../src/env", () => ({
  default: {
    ENCRYPTION_KEY: "test-key",
  },
}));

vi.mock("@keeper.sh/database", () => ({
  decryptPassword: vi.fn(() => "decrypted"),
}));

vi.mock("@keeper.sh/calendar/safe-fetch", () => ({
  createSafeFetch: vi.fn(() => serverAssignedHrefFetch),
}));

vi.mock("@keeper.sh/calendar/digest-fetch", () => ({
  createDigestAwareFetch: vi.fn(({ baseFetch }: { baseFetch: typeof fetch }) => ({ fetch: baseFetch })),
  resolveAuthMethod: vi.fn(),
}));

const credentials = {
  authMethod: "basic",
  calendarUrl: `https://dav.example.com${CALENDAR_PATH}`,
  encryptedPassword: "encrypted",
  encryptionKey: "key",
  serverUrl: SERVER_URL,
  username: "user",
};

const otherEvent = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "PRODID:-//Test//Test//EN",
  "BEGIN:VEVENT",
  "UID:someone-elses-event",
  "SUMMARY:Untouched",
  "DTSTART:20261220T090000Z",
  "DTEND:20261220T100000Z",
  "END:VEVENT",
  "END:VCALENDAR",
].join("\r\n");

const createKeeperEvent = async (): Promise<string> => {
  const created = await createCalDAVEvent(credentials, {
    calendarId: "calendar-1",
    endTime: "2026-12-20T11:00:00Z",
    startTime: "2026-12-20T10:00:00Z",
    title: "Created through Keeper.sh",
  });
  if (!created.sourceEventUid) {
    throw new Error("create returned no UID");
  }
  return created.sourceEventUid;
};

const findStoredPath = (uid: string): string | undefined =>
  [...server.objects].find(([, object]) => object.data.includes(`UID:${uid}`))?.[0];

describe("caldav mutations on a server that assigns its own object hrefs", () => {
  beforeEach(() => {
    server.objects.clear();
    server.revision = 0;
    server.writes.length = 0;
    server.objects.set(`${CALENDAR_PATH}item-0`, { data: otherEvent, etag: nextEtag() });
  });

  it("updates an event with no event state at the href the server listed, guarded by its ETag", async () => {
    const uid = await createKeeperEvent();
    const storedPath = findStoredPath(uid);
    const storedEtag = storedPath && server.objects.get(storedPath)?.etag;

    const result = await updateCalDAVEvent(credentials, uid, { title: "Renamed" });

    expect(result).toEqual({ success: true });
    expect(storedPath).toMatch(/item-\d+$/u);
    expect(server.writes.at(-1)).toEqual({ ifMatch: storedEtag, method: "PUT", path: storedPath });
    expect(server.objects.get(storedPath ?? "")?.data).toContain("SUMMARY:Renamed");
    expect(server.objects.get(`${CALENDAR_PATH}item-0`)?.data).toBe(otherEvent);
  });

  it("deletes an event with no event state at the href the server listed, guarded by its ETag", async () => {
    const uid = await createKeeperEvent();
    const storedPath = findStoredPath(uid);
    const storedEtag = storedPath && server.objects.get(storedPath)?.etag;

    const result = await deleteCalDAVEvent(credentials, uid);

    expect(result).toEqual({ success: true });
    expect(server.writes.at(-1)).toEqual({ ifMatch: storedEtag, method: "DELETE", path: storedPath });
    expect(findStoredPath(uid)).toBeUndefined();
    expect(server.objects.get(`${CALENDAR_PATH}item-0`)?.data).toBe(otherEvent);
  });

  it("does not touch another event when the server answers the UID query with every object", async () => {
    const result = await deleteCalDAVEvent(credentials, "missing-uid@user.keeper.sh");

    expect(result).toEqual({ success: false, error: "Event not found on CalDAV server." });
    expect(server.writes).toEqual([]);
  });
});
