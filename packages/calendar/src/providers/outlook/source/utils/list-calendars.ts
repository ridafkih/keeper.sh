import type { OutlookCalendarListEntry, OutlookCalendarListResponse } from "../types";
import { MICROSOFT_GRAPH_API } from "../../shared/api";
import { isSimpleAuthError } from "../../shared/errors";

const INVALID_RESPONSE_STATUS = 502;

class CalendarListError extends Error {
  public readonly status: number;
  public readonly authRequired: boolean;
  public readonly providerErrorCode: string | null;

  constructor(
    message: string,
    status: number,
    authRequired = false,
    providerErrorCode: string | null = null,
  ) {
    super(message);
    this.name = "CalendarListError";
    this.status = status;
    this.authRequired = authRequired;
    this.providerErrorCode = providerErrorCode;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const readGraphErrorCode = async (response: Response): Promise<string | null> => {
  const body: unknown = await response.json().catch(() => null);
  if (!isRecord(body) || !isRecord(body.error) || typeof body.error.code !== "string") {
    return null;
  }
  return body.error.code;
};

const parseCalendarOwner = (value: unknown): OutlookCalendarListEntry["owner"] | undefined => {
  if (!isRecord(value)) {
    return;
  }

  const owner: OutlookCalendarListEntry["owner"] = {};
  if (typeof value.name === "string") {
    owner.name = value.name;
  }
  if (typeof value.address === "string") {
    owner.address = value.address;
  }

  if (!owner.name && !owner.address) {
    return;
  }
  return owner;
};

const parseCalendarEntry = (value: unknown): OutlookCalendarListEntry | null => {
  if (!isRecord(value)) {
    return null;
  }
  if (typeof value.id !== "string" || typeof value.name !== "string") {
    return null;
  }

  const entry: OutlookCalendarListEntry = {
    id: value.id,
    name: value.name,
  };

  if (typeof value.color === "string") {
    entry.color = value.color;
  }
  if (typeof value.isDefaultCalendar === "boolean") {
    entry.isDefaultCalendar = value.isDefaultCalendar;
  }
  if (typeof value.canEdit === "boolean") {
    entry.canEdit = value.canEdit;
  }

  const owner = parseCalendarOwner(value.owner);
  if (owner) {
    entry.owner = owner;
  }

  return entry;
};

const parseCalendarListResponse = (value: unknown): OutlookCalendarListResponse | null => {
  if (!isRecord(value) || !Array.isArray(value.value)) {
    return null;
  }

  const calendars: OutlookCalendarListEntry[] = [];
  for (const calendar of value.value) {
    const parsedCalendar = parseCalendarEntry(calendar);
    if (!parsedCalendar) {
      return null;
    }
    calendars.push(parsedCalendar);
  }

  const parsedResponse: OutlookCalendarListResponse = { value: calendars };
  if (typeof value["@odata.nextLink"] === "string") {
    parsedResponse["@odata.nextLink"] = value["@odata.nextLink"];
  }
  return parsedResponse;
};

const fetchCalendarPage = async (
  accessToken: string,
  signal: AbortSignal | undefined,
  nextLink?: string,
): Promise<OutlookCalendarListResponse> => {
  let url = new URL(`${MICROSOFT_GRAPH_API}/me/calendars`);
  if (nextLink) {
    url = new URL(nextLink);
  } else {
    url.searchParams.set("$select", "id,name,color,isDefaultCalendar,canEdit,owner");
  }

  const response = await fetch(url.toString(), {
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
    signal,
  });

  if (!response.ok) {
    const authRequired = isSimpleAuthError(response.status);
    throw new CalendarListError(
      `Failed to list calendars: ${response.status}`,
      response.status,
      authRequired,
      await readGraphErrorCode(response),
    );
  }

  const responseBody = await response.json();
  const parsedResponse = parseCalendarListResponse(responseBody);
  if (!parsedResponse) {
    throw new CalendarListError("Invalid calendar list response", INVALID_RESPONSE_STATUS);
  }
  return parsedResponse;
};

/**
 * /me/calendars also returns calendars a colleague has shared or delegated to the account,
 * alongside the account's own. Graph reports each calendar's owner, so anything owned by a
 * different mailbox is excluded on import rather than being imported as if it were the connected
 * account's own calendar. A calendar with no owner info at all is kept (some tenants omit it
 * for the account's own default calendar). A personal Microsoft account signed in with a
 * non-Microsoft address reports its own calendars as owned by outlook_<PUID>@outlook.com,
 * where the PUID is the provider account id, so that address counts as the owner too.
 */
interface CalendarOwnerIdentity {
  ownerEmail: string;
  providerAccountId?: string | null;
}

const toSyntheticOwnerAddress = (providerAccountId: string): string =>
  `outlook_${providerAccountId}@outlook.com`;

const getOwnerAddresses = ({ ownerEmail, providerAccountId }: CalendarOwnerIdentity): Set<string> => {
  const addresses = [ownerEmail];
  if (providerAccountId) {
    addresses.push(toSyntheticOwnerAddress(providerAccountId));
  }
  return new Set(addresses.map((address) => address.toLowerCase()));
};

const isOwnedCalendar = (
  calendar: OutlookCalendarListEntry,
  identity: CalendarOwnerIdentity,
): boolean => {
  const address = calendar.owner?.address;
  if (!address) {
    return true;
  }
  return getOwnerAddresses(identity).has(address.toLowerCase());
};

interface ListUserCalendarsOptions {
  signal?: AbortSignal;
  ownerEmail?: string | null;
  providerAccountId?: string | null;
}

const listUserCalendars = async (
  accessToken: string,
  options?: ListUserCalendarsOptions,
): Promise<OutlookCalendarListEntry[]> => {
  const { signal, ownerEmail, providerAccountId } = options ?? {};
  const calendars: OutlookCalendarListEntry[] = [];
  let response = await fetchCalendarPage(accessToken, signal);
  calendars.push(...response.value);

  while (response["@odata.nextLink"]) {
    signal?.throwIfAborted();
    response = await fetchCalendarPage(accessToken, signal, response["@odata.nextLink"]);
    calendars.push(...response.value);
  }

  if (!ownerEmail) {
    return calendars;
  }

  return calendars.filter((calendar) =>
    isOwnedCalendar(calendar, { ownerEmail, providerAccountId }));
};

export { listUserCalendars, isOwnedCalendar, CalendarListError };
