import type { OutlookRecurrence, OutlookSeriesEvent } from "@keeper.sh/data-schemas";
import { instantToWallTime } from "@keeper.sh/calendar";
import { parseEventTime } from "@keeper.sh/calendar/outlook";
import { buildRecurrenceRule } from "../../src/mutations/providers/outlook-recurrence";
import { expandSeries } from "./series-expansion";

type StoredEvent = OutlookSeriesEvent & { id: string };

const ZONES: Record<string, string> = { "Eastern Standard Time": "America/Toronto" };

const readInstant = (event: StoredEvent, edge: "end" | "start"): Date =>
  parseEventTime(event[edge], event.isAllDay) ?? new Date(0);

const toUtcTime = (instant: Date) => ({
  dateTime: instant.toISOString().replace("Z", "0000"),
  timeZone: "UTC",
});

const readTimeZone = (event: StoredEvent): string =>
  ZONES[event.originalStartTimeZone ?? ""] ?? event.originalStartTimeZone ?? "UTC";

const readLocalDate = (instant: Date, event: StoredEvent): string => {
  if (event.isAllDay) {
    return instant.toISOString().slice(0, 10);
  }
  return instantToWallTime(instant, readTimeZone(event)).toISOString().slice(0, 10);
};

const refuse = (status: number, message: string): Response =>
  Response.json({ error: { message } }, { status });

const createOutlookCalendarFake = () => {
  const events = new Map<string, StoredEvent>();
  const cancelledDates = new Map<string, Set<string>>();
  const requests: { body: Record<string, unknown>; method: string; url: URL }[] = [];
  let refusedPatch: string | null = null;
  let created = 0;

  const listInstances = (master: StoredEvent): StoredEvent[] => {
    const timeZone = readTimeZone(master);
    const isAllDay = master.isAllDay ?? false;
    const start = readInstant(master, "start");
    const duration = readInstant(master, "end").getTime() - start.getTime();
    const { recurrence, ...shared } = master;
    const rule = buildRecurrenceRule(recurrence as OutlookRecurrence, isAllDay, timeZone)
      .replace(/;UNTIL=(\d{8})$/u, ";UNTIL=$1");
    const cancelled = cancelledDates.get(master.id) ?? new Set();
    return expandSeries({ isAllDay, rule, start, timeZone }).flatMap((slot) => {
      const date = readLocalDate(slot, master);
      if (cancelled.has(date)) {
        return [];
      }
      const id = `${master.id}-${date}`;
      return [events.get(id) ?? {
        ...shared,
        end: toUtcTime(new Date(slot.getTime() + duration)),
        iCalUId: id,
        id,
        occurrenceId: `OID.${master.id}.${date}`,
        originalStart: slot.toISOString(),
        seriesMasterId: master.id,
        start: toUtcTime(slot),
        type: "occurrence",
      }];
    });
  };

  const listExceptions = (masterId: string): StoredEvent[] =>
    [...events.values()].filter((event) => event.seriesMasterId === masterId);

  const findEvent = (id: string): StoredEvent | null => {
    const event = events.get(id);
    if (event) {
      return event;
    }
    for (const master of events.values()) {
      const instance = master.recurrence && listInstances(master).find((candidate) => candidate.id === id);
      if (instance) {
        return instance;
      }
    }
    return null;
  };

  const store = (event: StoredEvent, patch: Record<string, unknown>): StoredEvent => {
    const next = { ...event, ...patch } as StoredEvent;
    const requested = patch.start as { timeZone: string } | undefined;
    if (requested) {
      next.originalStartTimeZone = requested.timeZone;
      next.start = toUtcTime(readInstant(next, "start"));
      next.end = toUtcTime(readInstant(next, "end"));
    }
    if (next.body?.contentType === "text") {
      next.body = { content: `<html><body>\r\n<div>${next.body.content}</div>\r\n</body></html>`, contentType: "html" };
    }
    if (next.recurrence) {
      next.type = "seriesMaster";
      const wallDate = readLocalDate(readInstant(next, "start"), next);
      if (next.recurrence.range.startDate !== wallDate) {
        throw new Error(`startDate ${next.recurrence.range.startDate} does not match ${wallDate}`);
      }
    } else if (event.type === "occurrence") {
      next.type = "exception";
    }
    events.set(next.id, next);
    return next;
  };

  const removeSeriesChanges = (masterId: string): void => {
    cancelledDates.delete(masterId);
    for (const exception of listExceptions(masterId)) {
      events.delete(exception.id);
    }
  };

  const answerGet = (event: StoredEvent, url: URL): Response => {
    if (!url.searchParams.get("$select")?.includes("cancelledOccurrences")) {
      return Response.json(event);
    }
    return Response.json({
      ...event,
      cancelledOccurrences: [...cancelledDates.get(event.id) ?? []].map((date) => `OID.${event.id}.${date}`),
      exceptionOccurrences: listExceptions(event.id).map(({ id }) => ({ id })),
    });
  };

  const answerInstances = (master: StoredEvent, url: URL): Response => {
    const start = new Date(url.searchParams.get("startDateTime") ?? 0);
    const end = new Date(url.searchParams.get("endDateTime") ?? 0);
    return Response.json({
      value: listInstances(master).filter((instance) =>
        readInstant(instance, "end") > start && readInstant(instance, "start") < end),
    });
  };

  const answerPatch = (event: StoredEvent, body: Record<string, unknown>): Response => {
    if (event.id === refusedPatch) {
      return refuse(403, "Access is denied.");
    }
    if (event.recurrence && body.recurrence) {
      removeSeriesChanges(event.id);
    }
    return Response.json(store(event, body));
  };

  const answerDelete = (event: StoredEvent): Response => {
    if (event.seriesMasterId) {
      const dates = cancelledDates.get(event.seriesMasterId) ?? new Set();
      dates.add(event.occurrenceId?.slice(-10) ?? "");
      cancelledDates.set(event.seriesMasterId, dates);
    } else {
      removeSeriesChanges(event.id);
    }
    events.delete(event.id);
    return new Response(null, { status: 204 });
  };

  const answer = (url: URL, method: string, body: Record<string, unknown>): Response => {
    const [, eventId = "", suffix = ""] = /\/events(?:\/([^/]+))?(\/instances)?$/u.exec(url.pathname) ?? [];
    if (method === "POST") {
      created += 1;
      return Response.json(store({ id: `created${created}`, isOrganizer: true }, body), { status: 201 });
    }
    const event = findEvent(decodeURIComponent(eventId));
    if (!event) {
      return refuse(404, "Not found");
    }
    if (suffix) {
      return answerInstances(event, url);
    }
    if (method === "PATCH") {
      return answerPatch(event, body);
    }
    if (method === "DELETE") {
      return answerDelete(event);
    }
    return answerGet(event, url);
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
    .toSorted((first, second) => readInstant(first, "start").getTime() - readInstant(second, "start").getTime());

  return {
    events,
    fetch: fakeFetch,
    listAllInstances,
    refusePatch: (id: string | null) => {
      refusedPatch = id;
    },
    requests,
  };
};

export { createOutlookCalendarFake };
