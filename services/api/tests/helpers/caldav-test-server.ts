const COLLECTION_PATH = "/dav/calendars/home/";
const PRINCIPAL_PATH = "/dav/principal/";
const HOME_PATH = "/dav/calendars/";

interface StoredObject {
  data: string;
  etag: string;
}

interface Refusal {
  body: string;
  path?: string;
  status: number;
  statusText: string;
}

const escapeXml = (value: string): string =>
  value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

const multistatus = (responses: string): Response =>
  new Response(
    `<?xml version="1.0" encoding="utf-8"?><d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">${responses}</d:multistatus>`,
    { headers: { "content-type": "application/xml; charset=utf-8" }, status: 207, statusText: "Multi-Status" },
  );

const objectResponse = (path: string, object: StoredObject): string =>
  `<d:response><d:href>${path}</d:href><d:propstat><d:prop><d:getetag>${object.etag}</d:getetag><c:calendar-data>${escapeXml(object.data)}</c:calendar-data></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`;

const discoveryResponse = (path: string): string =>
  `<d:response><d:href>${path}</d:href><d:propstat><d:prop><d:current-user-principal><d:href>${PRINCIPAL_PATH}</d:href></d:current-user-principal><c:calendar-home-set><d:href>${HOME_PATH}</d:href></c:calendar-home-set></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`;

const readRequestedHrefs = (body: string): string[] =>
  [...body.matchAll(/<(?:[a-z]+:)?href>([^<]+)<\/(?:[a-z]+:)?href>/giu)].map((match) => decodeURIComponent(match[1] ?? ""));

const readUidFilter = (body: string): string | null =>
  /<(?:[a-z]+:)?text-match[^>]*>([^<]+)<\/(?:[a-z]+:)?text-match>/iu.exec(body)?.[1] ?? null;

const createCalDAVTestServer = () => {
  const objects = new Map<string, StoredObject>();
  let writeRefusal: Refusal | null = null;
  let revision = 0;

  const answerReport = (body: string): Response => {
    if (body.includes("calendar-multiget")) {
      const found = readRequestedHrefs(body).flatMap((href) => {
        const object = objects.get(new URL(href, "http://host").pathname);
        if (!object) {
          return [];
        }
        return [objectResponse(href, object)];
      });
      return multistatus(found.join(""));
    }
    const uid = readUidFilter(body);
    const matching = [...objects.entries()].filter(([, object]) => !uid || object.data.includes(`UID:${uid}`));
    return multistatus(matching.map(([path, object]) => objectResponse(path, object)).join(""));
  };

  const answerPut = async (request: Request, path: string): Promise<Response> => {
    if (writeRefusal && (!writeRefusal.path || writeRefusal.path === path)) {
      return new Response(writeRefusal.body, { status: writeRefusal.status, statusText: writeRefusal.statusText });
    }
    if (!path.startsWith(COLLECTION_PATH) || path === COLLECTION_PATH) {
      return new Response("Not a calendar collection", { status: 403, statusText: "Forbidden" });
    }
    if (request.headers.get("if-none-match") === "*" && objects.has(path)) {
      return new Response(null, { status: 412, statusText: "Precondition Failed" });
    }
    revision += 1;
    const etag = `"etag-${String(revision)}"`;
    const replaced = objects.has(path);
    objects.set(path, { data: await request.text(), etag });
    if (replaced) {
      return new Response(null, { headers: { etag }, status: 204 });
    }
    return new Response(null, { headers: { etag }, status: 201 });
  };

  const answerDelete = (path: string): Response => {
    if (writeRefusal && (!writeRefusal.path || writeRefusal.path === path)) {
      return new Response(writeRefusal.body, { status: writeRefusal.status, statusText: writeRefusal.statusText });
    }
    if (!objects.delete(path)) {
      return new Response(null, { status: 404, statusText: "Not Found" });
    }
    return new Response(null, { status: 204 });
  };

  const server = Bun.serve({
    port: 0,
    fetch: async (request) => {
      const path = decodeURIComponent(new URL(request.url).pathname);
      if (request.method === "PROPFIND") {
        return multistatus(discoveryResponse(path));
      }
      if (request.method === "REPORT") {
        return answerReport(await request.text());
      }
      if (request.method === "PUT") {
        return answerPut(request, path);
      }
      if (request.method === "DELETE") {
        return answerDelete(path);
      }
      return new Response(null, { status: 404, statusText: "Not Found" });
    },
  });

  const origin = `http://127.0.0.1:${String(server.port)}`;

  return {
    collectionUrl: `${origin}${COLLECTION_PATH}`,
    objects,
    origin,
    refuseWrites: (refusal: Refusal | null): void => {
      writeRefusal = refusal;
    },
    stop: (): Promise<void> => server.stop(true),
  };
};

type CalDAVTestServer = ReturnType<typeof createCalDAVTestServer>;

export { createCalDAVTestServer };
export type { CalDAVTestServer };
