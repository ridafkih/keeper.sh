import type { GoogleSeriesEvent } from "@keeper.sh/data-schemas";
import { parseEventDateTime } from "@keeper.sh/calendar/google";
import { expandSeries } from "./series-expansion";

type StoredEvent = GoogleSeriesEvent & { id: string };
type ExceptionPolicy = "keep" | "reset";

const readInstant = (time: GoogleSeriesEvent["start"]): Date => parseEventDateTime(time ?? {});

const formatInstanceSuffix = (slot: Date, isAllDay: boolean): string => {
  const compact = slot.toISOString().slice(0, 19).replaceAll(/[-:]/gu, "");
  if (isAllDay) {
    return compact.slice(0, 8);
  }
  return `${compact}Z`;
};

const buildTime = (instant: Date, source: GoogleSeriesEvent["start"]): GoogleSeriesEvent["start"] => {
  if (source?.date) {
    return { date: instant.toISOString().slice(0, 10) };
  }
  return { dateTime: instant.toISOString(), timeZone: source?.timeZone };
};

const mergePatch = (event: object, patch: object): object => {
  const current = new Map<string, unknown>(Object.entries(event));
  for (const [name, value] of Object.entries(patch)) {
    if (value === null) {
      current.delete(name);
    } else if (typeof value === "object" && !Array.isArray(value)) {
      current.set(name, mergePatch(current.get(name) ?? {}, value));
    } else {
      current.set(name, value);
    }
  }
  return Object.fromEntries(current);
};

const createGoogleCalendarFake = () => {
  const events = new Map<string, StoredEvent>();
  const requests: { body: Record<string, unknown>; method: string; url: URL }[] = [];
  let policy: ExceptionPolicy = "keep";
  let refusedPatch: string | null = null;
  let created = 0;

  const listExceptions = (seriesId: string): StoredEvent[] =>
    [...events.values()].filter((event) => event.recurringEventId === seriesId);

  const listInstances = (master: StoredEvent): StoredEvent[] => {
    const [rule = ""] = master.recurrence ?? [];
    const start = readInstant(master.start);
    const duration = readInstant(master.end).getTime() - start.getTime();
    const isAllDay = Boolean(master.start?.date);
    const timeZone = master.start?.timeZone ?? "UTC";
    const excluded = new Set((master.recurrence ?? []).slice(1).flatMap((line) => {
      const zone = /TZID=(?<zone>[^:;]+)/u.exec(line)?.groups?.zone ?? "UTC";
      const [, values = ""] = line.split(":");
      return values.split(",").map((value) => {
        const digits = value.replaceAll(/\D/gu, "").padEnd(14, "0");
        const iso = `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}T${digits.slice(8, 10)}:${digits.slice(10, 12)}:${digits.slice(12, 14)}`;
        return parseEventDateTime({ dateTime: iso, timeZone: zone }).getTime();
      });
    }));
    const { recurrence: _recurrence, ...shared } = master;
    const exceptions = new Map(listExceptions(master.id).map((event) => [event.id, event]));
    const instances = expandSeries({ isAllDay, rule: rule.replace("RRULE:", ""), start, timeZone })
      .filter((slot) => !excluded.has(slot.getTime()))
      .map((slot): StoredEvent => {
        const id = `${master.id}_${formatInstanceSuffix(slot, isAllDay)}`;
        const exception = exceptions.get(id);
        exceptions.delete(id);
        return exception ?? {
          ...shared,
          end: buildTime(new Date(slot.getTime() + duration), master.end),
          id,
          originalStartTime: buildTime(slot, master.start),
          recurringEventId: master.id,
          start: buildTime(slot, master.start),
        };
      });
    return [...instances, ...exceptions.values()];
  };

  const findEvent = (id: string): StoredEvent | null => {
    const event = events.get(id);
    if (event) {
      return event;
    }
    const master = events.get(id.split("_")[0] ?? "");
    if (!master) {
      return null;
    }
    return listInstances(master).find((instance) => instance.id === id) ?? null;
  };

  const answerInstances = (url: URL, seriesId: string): Response => {
    const master = events.get(seriesId);
    if (!master) {
      return Response.json({ error: { message: "Not Found" } }, { status: 404 });
    }
    const timeMin = Date.parse(url.searchParams.get("timeMin") ?? "1970-01-01T00:00:00Z");
    const timeMax = Date.parse(url.searchParams.get("timeMax") ?? "2100-01-01T00:00:00Z");
    const items = listInstances(master).filter((event) => {
      if (event.status === "cancelled") {
        return url.searchParams.get("showDeleted") === "true";
      }
      return readInstant(event.end).getTime() > timeMin && readInstant(event.start).getTime() < timeMax;
    });
    return Response.json({ items });
  };

  const patchEvent = (event: StoredEvent, patch: Record<string, unknown>): Response => {
    if (event.id === refusedPatch) {
      return Response.json({ error: { message: "Forbidden" } }, { status: 403 });
    }
    const merged = mergePatch(event, patch) as StoredEvent;
    if (Boolean(merged.start?.date) === Boolean(merged.start?.dateTime)) {
      return Response.json({ error: { message: "Invalid start time." } }, { status: 400 });
    }
    events.set(event.id, merged);
    if (event.recurrence && "start" in patch && policy === "reset") {
      for (const exception of listExceptions(event.id)) {
        events.delete(exception.id);
      }
    }
    return Response.json(merged);
  };

  const answerDelete = (event: StoredEvent): Response => {
    if (event.recurringEventId) {
      events.set(event.id, { ...event, status: "cancelled" });
    } else {
      events.delete(event.id);
      for (const exception of listExceptions(event.id)) {
        events.delete(exception.id);
      }
    }
    return new Response(null, { status: 204 });
  };

  const answer = (url: URL, method: string, body: Record<string, unknown>): Response => {
    const [, eventId = "", suffix = ""] = /\/events(?:\/([^/]+))?(\/instances)?$/u.exec(url.pathname) ?? [];
    const id = decodeURIComponent(eventId);
    if (method === "POST") {
      created += 1;
      const event = { iCalUID: `created${created}@google.com`, ...body, id: `created${created}` };
      events.set(event.id, event);
      return Response.json(event);
    }
    if (suffix) {
      return answerInstances(url, id);
    }
    const event = findEvent(id);
    if (!event) {
      return Response.json({ error: { message: "Not Found" } }, { status: 404 });
    }
    if (method === "PATCH") {
      return patchEvent(event, body);
    }
    if (method === "DELETE") {
      return answerDelete(event);
    }
    return Response.json(event);
  };

  const fakeFetch = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const body = JSON.parse(String(init?.body ?? "{}"));
    requests.push({ body, method, url });
    return Promise.resolve(answer(url, method, body));
  };

  const listAllInstances = (): StoredEvent[] => [...events.values()]
    .flatMap((event) => {
      if (event.recurrence) {
        return listInstances(event);
      }
      return [];
    })
    .filter((event) => event.status !== "cancelled")
    .toSorted((first, second) => readInstant(first.start).getTime() - readInstant(second.start).getTime());

  return {
    events,
    fetch: fakeFetch,
    listAllInstances,
    refusePatch: (id: string | null) => {
      refusedPatch = id;
    },
    requests,
    setExceptionPolicy: (next: ExceptionPolicy) => {
      policy = next;
    },
  };
};

export { createGoogleCalendarFake };
