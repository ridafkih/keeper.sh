import { BYTES_PER_MEBIBYTE, ResponseTooLargeError } from "../../utils/bounded-response";
import { createSafeFetch } from "../../utils/safe-fetch";
import type { SafeFetchOptions } from "../../utils/safe-fetch";
import { coerceCompliantDate } from "../patches/coerce-compliant-date";
import { parseIcsCalendarLenient } from "./lenient-parser";
import { HTTP_STATUS } from "@keeper.sh/constants";

const normalizeCalendarUrl = (url: string): string => {
  if (url.startsWith("webcal://")) {
    return url.replace("webcal://", "https://");
  }

  return url;
};

type CalendarFetchFailureReason =
  | "auth_required"
  | "http_error"
  | "not_found"
  | "not_ical"
  | "partial_response"
  | "too_large"
  | "truncated";

interface CalendarFetchErrorDetails {
  cause?: unknown;
  reason: CalendarFetchFailureReason;
  statusCode?: number;
}

class CalendarFetchError extends Error {
  public readonly statusCode?: number;
  public readonly reason: CalendarFetchFailureReason;
  public readonly authRequired: boolean;

  constructor(message: string, details: CalendarFetchErrorDetails) {
    super(message, { cause: details.cause });
    this.name = "CalendarFetchError";
    this.reason = details.reason;
    this.statusCode = details.statusCode;
    this.authRequired = details.reason === "auth_required";
  }
}

interface ParsedUrl {
  url: string;
  headers: Record<string, string>;
}

const parseUrlWithCredentials = (url: string): ParsedUrl => {
  const parsed = new URL(url);
  const headers: Record<string, string> = {};

  if (parsed.username || parsed.password) {
    const credentials = `${decodeURIComponent(parsed.username)}:${decodeURIComponent(parsed.password)}`;
    headers["Authorization"] = `Basic ${Buffer.from(credentials).toString("base64")}`;
    parsed.username = "";
    parsed.password = "";
  }

  return { headers, url: parsed.toString() };
};

const ICS_USER_AGENT = "Keeper/1.0 (+https://www.keeper.sh)";

const HTTP_STATUS_PARTIAL_CONTENT = 206;
const HTTP_STATUS_NOT_MODIFIED = 304;

const MAX_ICS_FEED_MEBIBYTES = 25;
const MAX_ICS_FEED_BYTES = MAX_ICS_FEED_MEBIBYTES * BYTES_PER_MEBIBYTE;

const CALENDAR_END_PATTERN = /(?:^|[\r\n])END:VCALENDAR[ \t]*(?:[\r\n]|$)/i;

const assertCalendarBodyComplete = (ical: string): void => {
  if (!CALENDAR_END_PATTERN.test(ical)) {
    throw new CalendarFetchError(
      "Calendar feed is truncated: missing END:VCALENDAR terminator.",
      { reason: "truncated" },
    );
  }
};

const readFeedBody = async (response: Response): Promise<string> => {
  try {
    return await response.text();
  } catch (error) {
    if (error instanceof ResponseTooLargeError) {
      throw new CalendarFetchError(
        `Calendar feed is too large. Feeds up to ${MAX_ICS_FEED_MEBIBYTES} MB are supported.`,
        { cause: error, reason: "too_large" },
      );
    }
    throw error;
  }
};

const resolveStatusFailure = (response: Response): CalendarFetchError | null => {
  /* Response.ok covers 206 too, and a range fragment would diff as deletions. */
  if (response.status === HTTP_STATUS_PARTIAL_CONTENT) {
    return new CalendarFetchError(
      "Calendar server returned a partial (206) response; refusing to treat a fragment as the whole feed.",
      { reason: "partial_response", statusCode: response.status },
    );
  }

  if (response.ok) {
    return null;
  }

  if (response.status === HTTP_STATUS.UNAUTHORIZED || response.status === HTTP_STATUS.FORBIDDEN) {
    return new CalendarFetchError(
      "Calendar requires authentication. Use a public URL or include credentials in the URL (https://user:pass@host/path).",
      { reason: "auth_required", statusCode: response.status },
    );
  }

  if (response.status === HTTP_STATUS.NOT_FOUND) {
    return new CalendarFetchError(
      "Calendar not found. Check that the URL is correct.",
      { reason: "not_found", statusCode: response.status },
    );
  }

  return new CalendarFetchError(
    `Failed to fetch calendar (HTTP ${response.status})`,
    { reason: "http_error", statusCode: response.status },
  );
};

interface FeedValidators {
  etag: string | null;
  lastModified: string | null;
}

type RemoteTextResult =
  | { kind: "fetched"; text: string; validators: FeedValidators }
  | { kind: "not-modified" };

const buildConditionalHeaders = (validators: FeedValidators | null): Record<string, string> => {
  const headers: Record<string, string> = {};
  if (validators?.etag) {
    headers["If-None-Match"] = validators.etag;
  }
  if (validators?.lastModified) {
    headers["If-Modified-Since"] = validators.lastModified;
  }
  return headers;
};

const requestRemoteText = async (
  url: string,
  options: SafeFetchOptions | undefined,
  validators: FeedValidators | null,
): Promise<RemoteTextResult> => {
  const { url: cleanUrl, headers } = parseUrlWithCredentials(url);
  const safeFetch = createSafeFetch({ maxResponseBytes: MAX_ICS_FEED_BYTES, ...options });
  const response = await safeFetch(cleanUrl, {
    headers: { "User-Agent": ICS_USER_AGENT, ...buildConditionalHeaders(validators), ...headers },
  });

  if (response.status === HTTP_STATUS_NOT_MODIFIED && validators) {
    await response.body?.cancel();
    return { kind: "not-modified" };
  }

  const statusFailure = resolveStatusFailure(response);
  if (statusFailure) {
    await response.body?.cancel();
    throw statusFailure;
  }

  return {
    kind: "fetched",
    text: await readFeedBody(response),
    validators: {
      etag: response.headers.get("etag"),
      lastModified: response.headers.get("last-modified"),
    },
  };
};

const fetchRemoteText = async (url: string, options?: SafeFetchOptions): Promise<string> => {
  const result = await requestRemoteText(url, options, null);
  if (result.kind !== "fetched") {
    throw new CalendarFetchError("Calendar server answered not modified to an unconditional request.", {
      reason: "http_error",
      statusCode: HTTP_STATUS_NOT_MODIFIED,
    });
  }
  return result.text;
};

const assertValidCalendar = (ical: string): void => {
  assertCalendarBodyComplete(ical);
  const json = parseIcsCalendarLenient({ icsString: ical, patches: [coerceCompliantDate] });
  if (!json.version || !json.prodId) {
    throw new CalendarFetchError(
      "URL does not return a valid iCal file. Make sure the URL points directly to an .ics file.",
      { reason: "not_ical" },
    );
  }
};

type ConditionalCalendarResult =
  | { kind: "fetched"; ical: string; validators: FeedValidators }
  | { kind: "not-modified" };

/*
 * A feed that answers 304 to the validators of the body Keeper last ingested has not
 * changed, so the body is not downloaded again. Without validators this is an ordinary
 * full pull.
 */
const pullRemoteCalendarConditionally = async (
  url: string,
  validators: FeedValidators | null,
  options?: SafeFetchOptions,
): Promise<ConditionalCalendarResult> => {
  const result = await requestRemoteText(normalizeCalendarUrl(url), options, validators);
  if (result.kind === "not-modified") {
    return result;
  }
  assertValidCalendar(result.text);
  return { ical: result.text, kind: "fetched", validators: result.validators };
};

type ParsedCalendarResult = ReturnType<typeof parseIcsCalendarLenient>;

type OutputICal = "ical" | ["ical"];
type OutputJSON = "json" | ["json"];
type OutputICALOrJSON = ["ical", "json"] | ["json", "ical"];

interface JustICal {
  ical: string;
  json?: never;
}
interface JustJSON {
  json: ParsedCalendarResult;
  ical?: never;
}
type ICalOrJSON = Omit<JustICal, "json"> & Omit<JustJSON, "ical">;

const normalizeOutputToArray = (output: OutputJSON | OutputICal | OutputICALOrJSON): string[] => {
  if (typeof output === "string") {
    return [output];
  }
  return output;
};

async function pullRemoteCalendar(output: OutputICal, url: string, options?: SafeFetchOptions): Promise<JustICal>;

async function pullRemoteCalendar(output: OutputJSON, url: string, options?: SafeFetchOptions): Promise<JustJSON>;

async function pullRemoteCalendar(output: OutputICALOrJSON, url: string, options?: SafeFetchOptions): Promise<ICalOrJSON>;

async function pullRemoteCalendar(
  output: OutputJSON | OutputICal | OutputICALOrJSON,
  url: string,
  options?: SafeFetchOptions,
): Promise<JustICal | JustJSON | ICalOrJSON> {
  const outputs = normalizeOutputToArray(output);
  const normalizedUrl = normalizeCalendarUrl(url);
  const ical = await fetchRemoteText(normalizedUrl, options);
  assertCalendarBodyComplete(ical);
  const json = parseIcsCalendarLenient({ icsString: ical, patches: [coerceCompliantDate] });

  if (!json.version || !json.prodId) {
    throw new CalendarFetchError(
      "URL does not return a valid iCal file. Make sure the URL points directly to an .ics file.",
      { reason: "not_ical" },
    );
  }

  if (!outputs.includes("json")) {
    return { ical };
  }

  if (!outputs.includes("ical")) {
    return { json };
  }

  return { ical, json };
}

export { CalendarFetchError, MAX_ICS_FEED_BYTES, pullRemoteCalendar, pullRemoteCalendarConditionally };
export type { CalendarFetchFailureReason, ConditionalCalendarResult, FeedValidators };
