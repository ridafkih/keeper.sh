import type { OutlookEvent } from "@keeper.sh/data-schemas";

const GRAPH_ORIGIN = "https://graph.microsoft.com";
const EVENTS_PATH = /^\/v1\.0\/me\/calendars\/[^/]+\/events$/u;
const PERMANENT_DELETE_PATH = /^\/me\/events\/(?<id>[^/]+)\/permanentDelete$/u;

interface BatchRequest {
  body?: OutlookEvent;
  id: string;
  method: string;
  url: string;
}

interface BatchResponse {
  body?: unknown;
  headers: Record<string, string>;
  id: string;
  status: number;
}

interface FakeOutlookMailboxOptions {
  store: (sent: OutlookEvent) => OutlookEvent;
}

interface FakeOutlookMailbox {
  creates: number;
  deletes: number;
  events: () => OutlookEvent[];
  fetch: typeof globalThis.fetch;
}

const readUrl = (input: string | URL | Request): URL => {
  if (input instanceof Request) {
    return new URL(input.url);
  }
  return new URL(String(input));
};

const createFakeOutlookMailbox = (options: FakeOutlookMailboxOptions): FakeOutlookMailbox => {
  const stored = new Map<string, OutlookEvent>();
  let nextId = 1;
  const mailbox: FakeOutlookMailbox = {
    creates: 0,
    deletes: 0,
    events: () => [...stored.values()],
    fetch: globalThis.fetch,
  };

  const create = (request: BatchRequest): BatchResponse => {
    const id = `outlook-event-${nextId++}`;
    const resource: OutlookEvent = {
      ...options.store(request.body ?? {}),
      iCalUId: `ical-${id}`,
      id,
    };
    stored.set(id, resource);
    mailbox.creates += 1;
    return { body: resource, headers: {}, id: request.id, status: 201 };
  };

  const remove = (request: BatchRequest, id: string): BatchResponse => {
    if (!stored.delete(id)) {
      return { headers: {}, id: request.id, status: 404 };
    }
    mailbox.deletes += 1;
    return { headers: {}, id: request.id, status: 204 };
  };

  const answer = (request: BatchRequest): BatchResponse => {
    const deleteMatch = PERMANENT_DELETE_PATH.exec(request.url);
    if (request.method === "POST" && deleteMatch?.groups?.["id"]) {
      return remove(request, deleteMatch.groups["id"]);
    }
    if (request.method === "POST") {
      return create(request);
    }
    return { headers: {}, id: request.id, status: 400 };
  };

  const fetch = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = readUrl(input);
    if (url.origin !== GRAPH_ORIGIN) {
      return Promise.resolve(new Response(null, { status: 404 }));
    }
    if (url.pathname === "/v1.0/$batch") {
      const { requests } = JSON.parse(String(init?.body)) as { requests: BatchRequest[] };
      return Promise.resolve(Response.json({ responses: requests.map((request) => answer(request)) }));
    }
    if (EVENTS_PATH.test(url.pathname)) {
      return Promise.resolve(Response.json({ value: [...stored.values()] }));
    }
    return Promise.resolve(new Response(null, { status: 404 }));
  };

  mailbox.fetch = fetch as typeof globalThis.fetch;
  return mailbox;
};

export { createFakeOutlookMailbox };
export type { FakeOutlookMailbox, FakeOutlookMailboxOptions };
