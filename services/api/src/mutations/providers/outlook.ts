import { HTTP_STATUS } from "@keeper.sh/constants";
import { microsoftApiErrorSchema, outlookCalendarViewListSchema, outlookEventListSchema, outlookEventSchema } from "@keeper.sh/data-schemas";
import type { OutlookEvent } from "@keeper.sh/data-schemas";
import type {
  EventActionResult,
  EventInput,
  EventUpdateInput,
  ProviderEventReference,
  RsvpStatus,
} from "@/types";
import { parseEventDateTime, parseEventTime } from "@keeper.sh/calendar/outlook";
import type { PartialOutlookDateTime } from "@keeper.sh/calendar/outlook";
import { resolveRepresentableIsoRange } from "./representable-range";

const MICROSOFT_GRAPH_API = "https://graph.microsoft.com/v1.0";
const UTC_TIME_ZONE_PREFERENCE = 'outlook.timezone="UTC"';

const buildHeaders = (accessToken: string): Record<string, string> => ({
  "Authorization": `Bearer ${accessToken}`,
  "Content-Type": "application/json",
});

const handleErrorResponse = async (response: Response): Promise<string> => {
  const body = await response.json();
  const { error } = microsoftApiErrorSchema.assert(body);
  return error?.message ?? response.statusText;
};

interface OutlookEventResult {
  sourceEventUid: string;
}

const formatDateTime = (isoString: string, isAllDay: boolean): string => {
  const instant = new Date(isoString);
  if (Number.isNaN(instant.getTime())) {
    throw new TypeError(`Event time is not an instant: ${isoString}`);
  }
  const utcIsoString = instant.toISOString();
  if (isAllDay) {
    return utcIsoString.replace("Z", "");
  }
  return utcIsoString;
};

const resolveOutlookShowAs = (availability?: string | null): string => {
  if (availability === "free") {
    return "free";
  }

  return "busy";
};

const createOutlookEvent = async (
  accessToken: string,
  input: EventInput,
): Promise<EventActionResult & Partial<OutlookEventResult>> => {
  const url = new URL(`${MICROSOFT_GRAPH_API}/me/calendar/events`);
  const isAllDay = input.isAllDay ?? false;
  const range = resolveRepresentableIsoRange({
    endTime: input.endTime,
    isAllDay,
    startTime: input.startTime,
  });

  const resource: Record<string, unknown> = {
    subject: input.title,
    start: {
      dateTime: formatDateTime(range.startTime, isAllDay),
      timeZone: "UTC",
    },
    end: {
      dateTime: formatDateTime(range.endTime, isAllDay),
      timeZone: "UTC",
    },
    isAllDay,
    showAs: resolveOutlookShowAs(input.availability),
  };

  if (input.description) {
    resource.body = { content: input.description, contentType: "text" };
  }

  if (input.location) {
    resource.location = { displayName: input.location };
  }

  const response = await fetch(url, {
    body: JSON.stringify(resource),
    headers: buildHeaders(accessToken),
    method: "POST",
  });

  if (!response.ok) {
    const errorMessage = await handleErrorResponse(response);
    return { success: false, error: errorMessage };
  }

  const created = outlookEventSchema.assert(await response.json());
  return { success: true, sourceEventUid: created.iCalUId ?? created.id };
};

const findOutlookEventByUid = async (
  accessToken: string,
  sourceEventUid: string,
): Promise<OutlookEvent | null> => {
  const url = new URL(`${MICROSOFT_GRAPH_API}/me/events`);
  url.searchParams.set("$filter", `iCalUId eq '${sourceEventUid}'`);
  url.searchParams.set("$top", "1");

  const response = await fetch(url, {
    headers: buildHeaders(accessToken),
    method: "GET",
  });

  if (!response.ok) {
    return null;
  }

  const body = outlookEventListSchema.assert(await response.json());
  const [item] = body.value ?? [];
  return item ?? null;
};

const resolveOutlookEventId = async (
  accessToken: string,
  reference: ProviderEventReference,
): Promise<string | null> => {
  if (reference.sourceEventId) {
    return reference.sourceEventId;
  }

  const existing = await findOutlookEventByUid(accessToken, reference.sourceEventUid);
  return existing?.id ?? null;
};

const findOutlookEvent = async (
  accessToken: string,
  reference: ProviderEventReference,
): Promise<OutlookEvent | null> => {
  if (!reference.sourceEventId) {
    return findOutlookEventByUid(accessToken, reference.sourceEventUid);
  }

  const response = await fetch(
    new URL(`${MICROSOFT_GRAPH_API}/me/events/${encodeURIComponent(reference.sourceEventId)}`),
    { headers: buildHeaders(accessToken), method: "GET" },
  );

  if (!response.ok) {
    return null;
  }

  return outlookEventSchema.assert(await response.json());
};

const updateOutlookEvent = async (
  accessToken: string,
  reference: ProviderEventReference,
  updates: EventUpdateInput,
): Promise<EventActionResult> => {
  const existing = await findOutlookEvent(accessToken, reference);

  if (!existing?.id) {
    return { success: false, error: "Event not found on Outlook." };
  }

  const url = new URL(`${MICROSOFT_GRAPH_API}/me/events/${encodeURIComponent(existing.id)}`);

  const patch: Record<string, unknown> = {};
  if (typeof updates.title === "string") {
    patch.subject = updates.title;
  }
  if (typeof updates.description === "string") {
    patch.body = { content: updates.description, contentType: "text" };
  }
  if (typeof updates.location === "string") {
    patch.location = { displayName: updates.location };
  }

  const isAllDay = updates.isAllDay ?? existing.isAllDay ?? false;
  let range: { endTime?: string; startTime?: string } = {
    endTime: updates.endTime,
    startTime: updates.startTime,
  };
  if (updates.startTime && updates.endTime) {
    range = resolveRepresentableIsoRange({
      endTime: updates.endTime,
      isAllDay,
      startTime: updates.startTime,
    });
  }

  if (range.startTime) {
    patch.start = {
      dateTime: formatDateTime(range.startTime, isAllDay),
      timeZone: "UTC",
    };
  }
  if (range.endTime) {
    patch.end = {
      dateTime: formatDateTime(range.endTime, isAllDay),
      timeZone: "UTC",
    };
  }
  if (typeof updates.isAllDay === "boolean") {
    patch.isAllDay = updates.isAllDay;
  }
  if (updates.availability) {
    patch.showAs = resolveOutlookShowAs(updates.availability);
  }

  const response = await fetch(url, {
    body: JSON.stringify(patch),
    headers: buildHeaders(accessToken),
    method: "PATCH",
  });

  if (!response.ok) {
    const errorMessage = await handleErrorResponse(response);
    return { success: false, error: errorMessage };
  }

  await response.json();
  return { success: true };
};

const deleteOutlookEvent = async (
  accessToken: string,
  reference: ProviderEventReference,
): Promise<EventActionResult> => {
  const eventId = await resolveOutlookEventId(accessToken, reference);

  if (!eventId) {
    return { success: true };
  }

  const url = new URL(`${MICROSOFT_GRAPH_API}/me/events/${encodeURIComponent(eventId)}`);

  const response = await fetch(url, {
    headers: buildHeaders(accessToken),
    method: "DELETE",
  });

  if (!response.ok && response.status !== HTTP_STATUS.NOT_FOUND) {
    const errorMessage = await handleErrorResponse(response);
    return { success: false, error: errorMessage };
  }

  await response.body?.cancel?.();
  return { success: true };
};

const RSVP_ACTION_MAP: Record<RsvpStatus, string> = {
  accepted: "accept",
  declined: "decline",
  tentative: "tentativelyAccept",
};

const rsvpOutlookEvent = async (
  accessToken: string,
  reference: ProviderEventReference,
  status: RsvpStatus,
): Promise<EventActionResult> => {
  const sourceEventId = await resolveOutlookEventId(accessToken, reference);
  if (!sourceEventId) {
    return { success: false, error: "Event not found on Outlook." };
  }

  const action = RSVP_ACTION_MAP[status];
  const url = new URL(
    `${MICROSOFT_GRAPH_API}/me/events/${encodeURIComponent(sourceEventId)}/${action}`,
  );

  const response = await fetch(url, {
    body: JSON.stringify({ sendResponse: true }),
    headers: buildHeaders(accessToken),
    method: "POST",
  });

  if (!response.ok) {
    const errorMessage = await handleErrorResponse(response);
    return { success: false, error: errorMessage };
  }

  await response.body?.cancel?.();
  return { success: true };
};

const buildCalendarViewUrl = (from: string, to: string, nextLink: string | null): URL => {
  if (nextLink) {
    return new URL(nextLink);
  }

  const url = new URL(`${MICROSOFT_GRAPH_API}/me/calendarview`);
  url.searchParams.set("startdatetime", from);
  url.searchParams.set("enddatetime", to);
  url.searchParams.set("$top", "100");
  url.searchParams.set("$select", "id,iCalUId,subject,bodyPreview,location,start,end,isAllDay,responseStatus,organizer");
  url.searchParams.set("$filter", "responseStatus/response eq 'notResponded'");
  return url;
};

const parseInviteTime = (time: PartialOutlookDateTime | undefined, isAllDay: boolean): Date | null => {
  if (isAllDay) {
    return parseEventTime(time, true);
  }
  if (!time?.dateTime || !time.timeZone) {
    return null;
  }
  return parseEventDateTime({ dateTime: time.dateTime, timeZone: time.timeZone });
};

const readInviteTime = (time: PartialOutlookDateTime | undefined, isAllDay: boolean): string | null => {
  try {
    return parseInviteTime(time, isAllDay)?.toISOString() ?? null;
  } catch (error) {
    if (error instanceof RangeError) {
      return null;
    }
    throw error;
  }
};

const getPendingOutlookInvites = async (
  accessToken: string,
  from: string,
  to: string,
): Promise<{
  sourceEventUid: string;
  title: string | null;
  description: string | null;
  location: string | null;
  startTime: string;
  endTime: string;
  isAllDay: boolean;
  organizer: string | null;
}[]> => {
  const pendingEvents: {
    sourceEventUid: string;
    title: string | null;
    description: string | null;
    location: string | null;
    startTime: string;
    endTime: string;
    isAllDay: boolean;
    organizer: string | null;
  }[] = [];

  let nextLink: string | null = null;

  do {
    const url = buildCalendarViewUrl(from, to, nextLink);

    const response = await fetch(url, {
      headers: { ...buildHeaders(accessToken), Prefer: UTC_TIME_ZONE_PREFERENCE },
      method: "GET",
    });

    if (!response.ok) {
      break;
    }

    const body = outlookCalendarViewListSchema.assert(await response.json());

    for (const event of body.value ?? []) {
      if (!event.iCalUId) {
        continue;
      }

      const isAllDay = event.isAllDay ?? false;
      const startTime = readInviteTime(event.start, isAllDay);
      const endTime = readInviteTime(event.end, isAllDay);
      if (!startTime || !endTime) {
        continue;
      }

      pendingEvents.push({
        sourceEventUid: event.iCalUId,
        title: event.subject ?? null,
        description: event.bodyPreview ?? null,
        location: event.location?.displayName ?? null,
        startTime,
        endTime,
        isAllDay,
        organizer: event.organizer?.emailAddress?.address ?? null,
      });
    }

    nextLink = body["@odata.nextLink"] ?? null;
  } while (nextLink);

  return pendingEvents;
};

export { createOutlookEvent, updateOutlookEvent, deleteOutlookEvent, rsvpOutlookEvent, getPendingOutlookInvites };
