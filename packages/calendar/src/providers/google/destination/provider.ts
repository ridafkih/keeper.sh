import { generateDeterministicEventUid, isKeeperEvent } from "../../../core/events/identity";
import { ensureValidToken } from "../../../core/oauth/ensure-valid-token";
import type { TokenState, TokenRefresher } from "../../../core/oauth/ensure-valid-token";
import type { RedisRateLimiter } from "../../../core/utils/redis-rate-limiter";
import type {
  DeleteResult,
  ListRemoteEventsOptions,
  MaterializedSyncableEvent,
  PushEchoComparison,
  PushResult,
  RemoteEvent,
  StoredMirrorState,
} from "../../../core/types";
import {
  googleApiErrorSchema,
  googleEventListSchema,
  googleEventSchema,
} from "@keeper.sh/data-schemas";
import type { GoogleEvent } from "@keeper.sh/data-schemas";
import { HTTP_STATUS, PROVIDER_PUSH_REQUEST_TIMEOUT_MS } from "@keeper.sh/constants";
import { fetchWithTimeout } from "../../../core/utils/fetch-with-timeout";
import {
  GOOGLE_CALENDAR_API,
  GOOGLE_CALENDAR_MAX_RESULTS,
  GOOGLE_CONFERENCE_DATA_VERSION,
  GONE_STATUS,
} from "../shared/api";
import { withBackoff } from "../../../core/utils/backoff";
import { executeBatchChunked } from "../shared/batch";
import {
  GoogleCalendarApiError,
  isRateLimitApiError,
  isWriteAccessDeniedApiError,
  parseGoogleApiErrorFromBody,
} from "../shared/errors";
import { isConferenceDataRejection, withoutConferenceData } from "./conference-data";
import type { BatchSubRequest, BatchSubResponse } from "../shared/batch";
import { parseEventTime } from "../shared/date-time";
import { stripConferenceRegion } from "./conference-block";
import { normalizeGoogleEvent } from "./normalize-event";
import { serializeGoogleEvent } from "./serialize-event";
import {
  createEditableEventContentSnapshot,
  fingerprintEditableEventContent,
  hashEditableEventContentSnapshot,
} from "../../../core/events/content-hash";
import { comparePushEchoObservations } from "../../../core/events/push-echo";
import type { PushEchoObservation } from "../../../core/events/push-echo";
import { describeStoredMirror } from "../../../core/events/stored-mirror";

interface GoogleSyncProviderConfig {
  accessToken: string;
  refreshToken: string;
  accessTokenExpiresAt: Date;
  externalCalendarId: string;
  calendarId: string;
  userId: string;
  refreshAccessToken?: TokenRefresher;
  rateLimiter?: RedisRateLimiter;
  signal?: AbortSignal;
}

const isDirectEventId = (identifier: string): boolean => !identifier.includes("@");

const extractBatchErrorMessage = (body: unknown, fallbackStatus: number): string => {
  const fallback = `Batch sub-request failed with status ${fallbackStatus}`;
  if (!googleApiErrorSchema.allows(body)) {
    return fallback;
  }
  return googleApiErrorSchema.assert(body).error?.message ?? fallback;
};

const createFailedSubResponseResult = (response: BatchSubResponse): PushResult & DeleteResult => {
  const result = {
    error: extractBatchErrorMessage(response.body, response.statusCode),
    errorType: "GoogleCalendarApiError",
    statusCode: response.statusCode,
    success: false,
  };
  if (isWriteAccessDeniedApiError(response.statusCode, parseGoogleApiErrorFromBody(response.body))) {
    return { ...result, writeAccessDenied: true };
  }
  return result;
};

const GOOGLE_REMOTE_EVENT_LIST_FIELDS = "items(id,iCalUID,start,end,summary,description,location,transparency),nextPageToken";

const parseGoogleAvailability = (
  resource: GoogleEvent,
): MaterializedSyncableEvent["availability"] => {
  if (resource.transparency === "transparent") {
    return "free";
  }
  return "busy";
};

const buildGoogleEchoObservation = (resource: GoogleEvent): PushEchoObservation | null => {
  const startTime = parseEventTime(resource.start);
  const endTime = parseEventTime(resource.end);
  if (!startTime || !endTime) {
    return null;
  }
  return {
    content: createEditableEventContentSnapshot({
      availability: parseGoogleAvailability(resource),
      /* What we sent had its delimiters stripped; a region Google added back is not ours to match. */
      description: stripConferenceRegion(resource.description),
      endTime,
      isAllDay: Boolean(resource.start?.date),
      location: resource.location,
      startTime,
      summary: resource.summary ?? "",
    }),
    endTime,
    startTime,
  };
};

const toGoogleRemoteEvent = (event: GoogleEvent): RemoteEvent | null => {
  if (!event.iCalUID || !isKeeperEvent(event.iCalUID)) {
    return null;
  }
  const observation = buildGoogleEchoObservation(event);
  if (!observation) {
    return null;
  }
  return {
    deleteId: event.id ?? event.iCalUID,
    editableAvailability: parseGoogleAvailability(event),
    editableContent: fingerprintEditableEventContent(observation.content),
    editableContentHash: hashEditableEventContentSnapshot(observation.content),
    endTime: observation.endTime,
    isKeeperEvent: true,
    startTime: observation.startTime,
    supportedAvailabilities: ["busy", "free"],
    uid: event.iCalUID,
  };
};

interface ImportEcho {
  comparison: PushEchoComparison;
  stored?: StoredMirrorState;
}

const readGoogleImportEcho = (sent: GoogleEvent, body: unknown): ImportEcho => {
  if (!googleEventSchema.allows(body)) {
    return { comparison: { comparable: false, reason: "echo-not-parseable" } };
  }
  const echoResource = googleEventSchema.assert(body);
  const echoObservation = buildGoogleEchoObservation(echoResource);
  const sentObservation = buildGoogleEchoObservation(sent);
  if (!echoObservation || !sentObservation) {
    return { comparison: { comparable: false, reason: "echo-times-missing" } };
  }
  return {
    comparison: {
      comparable: true,
      divergence: comparePushEchoObservations(sentObservation, echoObservation),
    },
    stored: describeStoredMirror(echoObservation, parseGoogleAvailability(echoResource)),
  };
};

const getImportedEventId = (body: unknown): string | null => {
  if (typeof body !== "object" || body === null || !("id" in body)) {
    return null;
  }
  if (typeof body.id !== "string" || body.id.length === 0) {
    return null;
  }
  return body.id;
};

const createImportResult = (
  deleteId: string | null,
  remoteId: string,
  statusCode: number,
  echo: ImportEcho,
): PushResult => {
  if (deleteId) {
    return {
      deleteId,
      echo: echo.comparison,
      remoteId,
      success: true,
      ...(echo.stored && { stored: echo.stored }),
    };
  }
  return {
    error: "Google import response is missing the event ID",
    errorType: "GoogleBatchProtocolError",
    statusCode,
    success: false,
  };
};

type DeleteLookupResolution =
  | { kind: "absent" }
  | { eventId: string; kind: "found" }
  | { kind: "failed"; result: DeleteResult };

const resolveDeleteLookup = (response: BatchSubResponse | undefined): DeleteLookupResolution => {
  if (!response) {
    return {
      kind: "failed",
      result: {
        error: "Missing batch response for Google event lookup",
        errorType: "GoogleBatchProtocolError",
        success: false,
      },
    };
  }

  if (response.statusCode < 200 || response.statusCode >= 300) {
    return { kind: "failed", result: createFailedSubResponseResult(response) };
  }

  if (!googleEventListSchema.allows(response.body)) {
    return {
      kind: "failed",
      result: {
        error: "Invalid Google event lookup response",
        errorType: "GoogleBatchProtocolError",
        statusCode: response.statusCode,
        success: false,
      },
    };
  }

  const items = googleEventListSchema.assert(response.body).items ?? [];
  if (items.length === 0) {
    return { kind: "absent" };
  }

  if (items.length !== 1 || !items[0]?.id) {
    let error = `Google event lookup returned ${items.length} matching events`;
    if (items.length === 1) {
      error = "Google event lookup response is missing the event ID";
    }
    return {
      kind: "failed",
      result: {
        error,
        errorType: "GoogleBatchProtocolError",
        statusCode: response.statusCode,
        success: false,
      },
    };
  }

  return { eventId: items[0].id, kind: "found" };
};

const createGoogleSyncProvider = (config: GoogleSyncProviderConfig) => {
  const tokenState: TokenState = {
    accessToken: config.accessToken,
    accessTokenExpiresAt: config.accessTokenExpiresAt,
    refreshToken: config.refreshToken,
  };

  const refreshIfNeeded = async (): Promise<void> => {
    if (config.refreshAccessToken) {
      await ensureValidToken(tokenState, config.refreshAccessToken);
    }
  };

  const eventsPath = `/calendar/v3/calendars/${encodeURIComponent(config.externalCalendarId)}/events`;
  const importPath = `${eventsPath}/import?conferenceDataVersion=${GOOGLE_CONFERENCE_DATA_VERSION}`;

  const conferenceMetrics = { attached: 0, recovered: 0, rejected: 0 };

  const buildImportRequest = (resource: GoogleEvent): BatchSubRequest => ({
    method: "POST",
    path: importPath,
    headers: { "Content-Type": "application/json" },
    body: resource,
  });

  // Writes go through events.import, which upserts by iCalUID: re-pushing an existing event updates it rather than 409ing.
  const buildPushRequest = (
    event: MaterializedSyncableEvent,
  ): { uid: string; resource: GoogleEvent; request: BatchSubRequest } | null => {
    const uid = generateDeterministicEventUid(`${event.id}:${config.externalCalendarId}`);
    const resource = serializeGoogleEvent(event, uid);
    if (!resource) {
      return null;
    }
    if (resource.conferenceData) {
      conferenceMetrics.attached += 1;
    }
    return {
      uid,
      resource,
      request: buildImportRequest(resource),
    };
  };

  interface PendingImport {
    index: number;
    uid: string;
    resource: GoogleEvent;
    batchIndex: number;
  }

  const readImportResponse = (
    entry: PendingImport,
    response: BatchSubResponse | undefined,
  ): PushResult => {
    if (!response) {
      return {
        error: "Missing batch response",
        errorType: "GoogleBatchProtocolError",
        success: false,
      };
    }
    if (response.statusCode >= 200 && response.statusCode < 300) {
      return createImportResult(
        getImportedEventId(response.body),
        entry.uid,
        response.statusCode,
        readGoogleImportEcho(entry.resource, response.body),
      );
    }
    return createFailedSubResponseResult(response);
  };

  const retryConferenceRejections = async (
    pending: PendingImport[],
    responses: BatchSubResponse[],
    results: PushResult[],
  ): Promise<void> => {
    const retries: PendingImport[] = [];
    const retryRequests: BatchSubRequest[] = [];

    for (const entry of pending) {
      const response = responses[entry.batchIndex];
      if (!response || !entry.resource.conferenceData) {
        continue;
      }
      if (!isConferenceDataRejection(
        response.statusCode,
        parseGoogleApiErrorFromBody(response.body),
      )) {
        continue;
      }
      conferenceMetrics.rejected += 1;
      const resource = withoutConferenceData(entry.resource);
      retries.push({ ...entry, batchIndex: retryRequests.length, resource });
      retryRequests.push(buildImportRequest(resource));
    }

    if (retryRequests.length === 0) {
      return;
    }

    const retryResponses = await executeBatchChunked(retryRequests, tokenState.accessToken, { rateLimiter: config.rateLimiter, signal: config.signal, timeoutMs: PROVIDER_PUSH_REQUEST_TIMEOUT_MS });

    for (const entry of retries) {
      const result = readImportResponse(entry, retryResponses[entry.batchIndex]);
      if (!result.success) {
        continue;
      }
      conferenceMetrics.recovered += 1;
      results[entry.index] = result;
    }
  };

  const pushEvents = async (events: MaterializedSyncableEvent[]): Promise<PushResult[]> => {
    await refreshIfNeeded();

    const results: PushResult[] = Array.from({ length: events.length });
    const pending: PendingImport[] = [];
    const requests: BatchSubRequest[] = [];

    for (let index = 0; index < events.length; index++) {
      const event = events[index];
      if (!event) {
        results[index] = { success: true };
        continue;
      }

      const built = buildPushRequest(event);
      if (!built) {
        results[index] = { success: true };
        continue;
      }

      pending.push({
        index,
        uid: built.uid,
        resource: built.resource,
        batchIndex: requests.length,
      });
      requests.push(built.request);
    }

    if (requests.length === 0) {
      return results;
    }

    const responses = await executeBatchChunked(requests, tokenState.accessToken, { rateLimiter: config.rateLimiter, signal: config.signal, timeoutMs: PROVIDER_PUSH_REQUEST_TIMEOUT_MS });

    for (const entry of pending) {
      results[entry.index] = readImportResponse(entry, responses[entry.batchIndex]);
    }

    await retryConferenceRejections(pending, responses, results);

    return results;
  };

  const resolveDeleteRequests = async (
    eventIds: string[],
    results: DeleteResult[],
  ): Promise<{ subRequests: BatchSubRequest[]; indexMap: number[] }> => {
    const directSubRequests: BatchSubRequest[] = [];
    const directIndexMap: number[] = [];
    const lookupIds: string[] = [];
    const lookupOriginalIndices: number[] = [];

    for (let index = 0; index < eventIds.length; index++) {
      const identifier = eventIds[index];
      if (!identifier) {
        results[index] = { success: true };
        continue;
      }

      if (isDirectEventId(identifier)) {
        directIndexMap.push(index);
        directSubRequests.push({
          method: "DELETE",
          path: `${eventsPath}/${encodeURIComponent(identifier)}`,
        });
      } else {
        lookupIds.push(identifier);
        lookupOriginalIndices.push(index);
      }
    }

    if (lookupIds.length === 0) {
      return { subRequests: directSubRequests, indexMap: directIndexMap };
    }

    const findSubRequests: BatchSubRequest[] = lookupIds.map((uid) => ({
      method: "GET",
      path: `${eventsPath}?iCalUID=${encodeURIComponent(uid)}`,
    }));

    const findResponses = await executeBatchChunked(findSubRequests, tokenState.accessToken, { rateLimiter: config.rateLimiter, signal: config.signal, timeoutMs: PROVIDER_PUSH_REQUEST_TIMEOUT_MS });

    for (let findIndex = 0; findIndex < lookupIds.length; findIndex++) {
      const originalIndex = lookupOriginalIndices[findIndex];
      if (typeof originalIndex !== "number") {
        continue;
      }

      const resolution = resolveDeleteLookup(findResponses[findIndex]);
      if (resolution.kind === "failed") {
        results[originalIndex] = resolution.result;
        continue;
      }
      if (resolution.kind === "absent") {
        results[originalIndex] = { success: true };
        continue;
      }

      directIndexMap.push(originalIndex);
      directSubRequests.push({
        method: "DELETE",
        path: `${eventsPath}/${encodeURIComponent(resolution.eventId)}`,
      });
    }

    return { subRequests: directSubRequests, indexMap: directIndexMap };
  };

  const deleteEvents = async (eventIds: string[]): Promise<DeleteResult[]> => {
    await refreshIfNeeded();

    if (eventIds.length === 0) {
      return [];
    }

    const results: DeleteResult[] = Array.from({ length: eventIds.length });
    const { subRequests, indexMap } = await resolveDeleteRequests(eventIds, results);

    if (subRequests.length === 0) {
      return results;
    }

    const deleteResponses = await executeBatchChunked(subRequests, tokenState.accessToken, { rateLimiter: config.rateLimiter, signal: config.signal, timeoutMs: PROVIDER_PUSH_REQUEST_TIMEOUT_MS });

    for (let deleteIndex = 0; deleteIndex < deleteResponses.length; deleteIndex++) {
      const originalIndex = indexMap[deleteIndex];
      if (typeof originalIndex !== "number") {
        continue;
      }

      const deleteResponse = deleteResponses[deleteIndex];
      if (!deleteResponse) {
        results[originalIndex] = {
          error: "Missing batch response",
          errorType: "GoogleBatchProtocolError",
          success: false,
        };
        continue;
      }

      if (deleteResponse.statusCode >= 200 && deleteResponse.statusCode < 300) {
        results[originalIndex] = { success: true };
      } else if (deleteResponse.statusCode === HTTP_STATUS.NOT_FOUND || deleteResponse.statusCode === GONE_STATUS) {
        // 404 (never existed) and 410 (already deleted) both mean the event is gone — the desired end state.
        results[originalIndex] = { success: true };
      } else {
        results[originalIndex] = createFailedSubResponseResult(deleteResponse);
      }
    }

    return results;
  };

  const fetchRemoteEventsPage = async (
    options: ListRemoteEventsOptions,
    pageToken: string | null,
  ): Promise<{
    items: RemoteEvent[];
    nextPageToken: string | null;
  }> => {
    if (config.rateLimiter) {
      await config.rateLimiter.acquire(1, config.signal);
    }

    const url = new URL(
      `calendars/${encodeURIComponent(config.externalCalendarId)}/events`,
      GOOGLE_CALENDAR_API,
    );
    url.searchParams.set("maxResults", String(GOOGLE_CALENDAR_MAX_RESULTS));
    url.searchParams.set("timeMin", options.timeMin.toISOString());
    url.searchParams.set("timeMax", options.timeMax.toISOString());
    url.searchParams.set("fields", GOOGLE_REMOTE_EVENT_LIST_FIELDS);
    if (pageToken) {
      url.searchParams.set("pageToken", pageToken);
    }

    const response = await fetchWithTimeout(
      url,
      {
        headers: { Authorization: `Bearer ${tokenState.accessToken}` },
        method: "GET",
      },
      PROVIDER_PUSH_REQUEST_TIMEOUT_MS,
      config.signal,
    );

    if (!response.ok) {
      const errorBody = await response.text();
      throw new GoogleCalendarApiError(response.status, errorBody);
    }

    const body = await response.json();
    const data = googleEventListSchema.assert(body);

    const items: RemoteEvent[] = [];
    for (const event of data.items ?? []) {
      const remoteEvent = toGoogleRemoteEvent(event);
      if (remoteEvent) {
        items.push(remoteEvent);
      }
    }

    return { items, nextPageToken: data.nextPageToken ?? null };
  };

  const listRemoteEvents = async (
    options: ListRemoteEventsOptions,
  ): Promise<RemoteEvent[]> => {
    await refreshIfNeeded();
    const remoteEvents: RemoteEvent[] = [];
    let pageToken: string | null = null;

    do {
      const currentPageToken: string | null = pageToken;
      const page: { items: RemoteEvent[]; nextPageToken: string | null } = await withBackoff(
        () => fetchRemoteEventsPage(options, currentPageToken),
        {
          signal: config.signal,
          shouldRetry: (error) =>
            error instanceof GoogleCalendarApiError && isRateLimitApiError(error.status, error.apiError),
        },
      );
      remoteEvents.push(...page.items);
      pageToken = page.nextPageToken;
    } while (pageToken);

    return remoteEvents;
  };

  const getRemoteEventsByIds = async (eventIds: string[]): Promise<RemoteEvent[]> => {
    await refreshIfNeeded();

    if (eventIds.length === 0) {
      return [];
    }

    const requests: BatchSubRequest[] = eventIds.map((eventId) => ({
      method: "GET",
      path: `${eventsPath}/${encodeURIComponent(eventId)}`,
    }));

    const responses = await executeBatchChunked(requests, tokenState.accessToken, { rateLimiter: config.rateLimiter, signal: config.signal, timeoutMs: PROVIDER_PUSH_REQUEST_TIMEOUT_MS });

    const remoteEvents: RemoteEvent[] = [];
    for (let index = 0; index < eventIds.length; index++) {
      const response = responses[index];
      if (!response) {
        throw new Error("Missing batch response for Google event lookup");
      }

      if (
        response.statusCode === HTTP_STATUS.NOT_FOUND
        || response.statusCode === GONE_STATUS
      ) {
        continue;
      }

      if (response.statusCode < 200 || response.statusCode >= 300) {
        throw new GoogleCalendarApiError(response.statusCode, JSON.stringify(response.body));
      }

      const remoteEvent = toGoogleRemoteEvent(googleEventSchema.assert(response.body));
      if (remoteEvent) {
        remoteEvents.push(remoteEvent);
      }
    }

    return remoteEvents;
  };

  /* Counts only. A join URL or dial-in PIN identifies a meeting, so none reach a log line. */
  const getSyncDiagnostics = (): Record<string, number> => ({
    "conference.attached": conferenceMetrics.attached,
    "conference.recovered_without_conference": conferenceMetrics.recovered,
    "conference.rejected": conferenceMetrics.rejected,
  });

  return {
    deleteEvents,
    getRemoteEventsByIds,
    getSyncDiagnostics,
    listRemoteEvents,
    normalizeEvent: normalizeGoogleEvent,
    pushEvents,
  };
};

export { createGoogleSyncProvider };
export type { GoogleSyncProviderConfig };
