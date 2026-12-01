import { generateDeterministicEventUid } from "../../../core/events/identity";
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
import { GOOGLE_CALENDAR_API, GOOGLE_CALENDAR_MAX_RESULTS, GONE_STATUS } from "../shared/api";
import { withBackoff } from "../../../core/utils/backoff";
import { executeBatchChunked } from "../shared/batch";
import {
  GoogleCalendarApiError,
  isRateLimitApiError,
  isWriteAccessDeniedApiError,
  parseGoogleApiErrorFromBody,
} from "../shared/errors";
import type { BatchSubRequest, BatchSubResponse } from "../shared/batch";
import { parseEventTime } from "../shared/date-time";
import { resolveIsAllDayEvent } from "../../../core/events/all-day";
import { normalizeGoogleEvent } from "./normalize-event";
import { restoreAllDayOooTimes, serializeGoogleEvent } from "./serialize-event";
import { readKeeperEventUid, toGoogleEventId } from "./ooo-identity";
import {
  createEditableEventContentSnapshot,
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

const readCalendarTimeZone = (body: unknown): string => {
  if (
    typeof body === "object"
    && body !== null
    && "timeZone" in body
    && typeof body.timeZone === "string"
    && body.timeZone.length > 0
  ) {
    return body.timeZone;
  }
  return "";
};

const readSettingValue = (body: unknown): string => {
  if (
    typeof body === "object"
    && body !== null
    && "value" in body
    && typeof body.value === "string"
    && body.value.length > 0
  ) {
    return body.value;
  }
  return "";
};

const hasAllDayOutOfOffice = (events: readonly (MaterializedSyncableEvent | undefined)[]): boolean => {
  for (const event of events) {
    if (event?.availability === "oof" && resolveIsAllDayEvent(event)) {
      return true;
    }
  }
  return false;
};

const pageHasOutOfOffice = (events: readonly GoogleEvent[]): boolean => {
  for (const event of events) {
    if (event.eventType === "outOfOffice") {
      return true;
    }
  }
  return false;
};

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

const parseGoogleAvailability = (
  resource: GoogleEvent,
): MaterializedSyncableEvent["availability"] => {
  if (resource.eventType === "outOfOffice") {
    return "oof";
  }
  if (resource.transparency === "transparent") {
    return "free";
  }
  return "busy";
};

const buildGoogleEchoObservation = (
  resource: GoogleEvent,
  destinationTimeZone = "",
): PushEchoObservation | null => {
  const parsedStart = parseEventTime(resource.start);
  const parsedEnd = parseEventTime(resource.end);
  if (!parsedStart || !parsedEnd) {
    return null;
  }

  let startTime = parsedStart;
  let endTime = parsedEnd;
  let isAllDay = Boolean(resource.start?.date);
  if (resource.eventType === "outOfOffice") {
    const restored = restoreAllDayOooTimes(
      resource.start?.dateTime,
      resource.end?.dateTime,
      parsedStart,
      parsedEnd,
      {
        destinationTimeZone,
        startTimeZone: resource.start?.timeZone,
      },
    );
    ({ startTime, endTime } = restored);
    if (restored.isAllDay) {
      isAllDay = true;
    }
  }

  return {
    content: createEditableEventContentSnapshot({
      availability: parseGoogleAvailability(resource),
      description: resource.description,
      endTime,
      isAllDay,
      location: resource.location,
      startTime,
      summary: resource.summary ?? "",
    }),
    endTime,
    startTime,
  };
};

const toGoogleRemoteEvent = (
  event: GoogleEvent,
  destinationTimeZone = "",
): RemoteEvent | null => {
  const keeperUid = readKeeperEventUid(event);
  if (!keeperUid) {
    return null;
  }
  const observation = buildGoogleEchoObservation(event, destinationTimeZone);
  if (!observation) {
    return null;
  }
  return {
    deleteId: event.id ?? keeperUid,
    editableAvailability: parseGoogleAvailability(event),
    editableContent: observation.content,
    editableContentHash: hashEditableEventContentSnapshot(observation.content),
    endTime: observation.endTime,
    isKeeperEvent: true,
    startTime: observation.startTime,
    supportedAvailabilities: ["busy", "free", "oof"],
    uid: keeperUid,
  };
};

interface ImportEcho {
  comparison: PushEchoComparison;
  stored?: StoredMirrorState;
}

const readGoogleImportEcho = (
  sent: GoogleEvent,
  body: unknown,
  destinationTimeZone = "",
): ImportEcho => {
  if (!googleEventSchema.allows(body)) {
    return { comparison: { comparable: false, reason: "echo-not-parseable" } };
  }
  const echoResource = googleEventSchema.assert(body);
  const echoObservation = buildGoogleEchoObservation(echoResource, destinationTimeZone);
  const sentObservation = buildGoogleEchoObservation(sent, destinationTimeZone);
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
  let cachedDestinationTimeZone = "";
  let hasResolvedDestinationTimeZone = false;

  const fetchGoogleJson = (path: string): Promise<unknown> =>
    withBackoff(async () => {
      if (config.rateLimiter) {
        await config.rateLimiter.acquire(1, config.signal);
      }
      const response = await fetchWithTimeout(
        new URL(path, GOOGLE_CALENDAR_API),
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
      return response.json();
    }, {
      signal: config.signal,
      shouldRetry: (error) =>
        error instanceof GoogleCalendarApiError && isRateLimitApiError(error.status, error.apiError),
    });

  const resolveDestinationTimeZone = async (): Promise<string> => {
    if (hasResolvedDestinationTimeZone) {
      return cachedDestinationTimeZone;
    }

    const calendarId = encodeURIComponent(config.externalCalendarId);
    const sources: { path: string; read: (body: unknown) => string }[] = [
      { path: `calendars/${calendarId}`, read: readCalendarTimeZone },
      { path: `users/me/calendarList/${calendarId}`, read: readCalendarTimeZone },
      { path: "users/me/settings/timezone", read: readSettingValue },
    ];

    let timeZone = "";
    for (const source of sources) {
      if (timeZone) {
        break;
      }
      try {
        timeZone = source.read(await fetchGoogleJson(source.path));
      } catch {
        // Calendar timezone, then calendarList, then the account setting.
      }
    }

    cachedDestinationTimeZone = timeZone;
    hasResolvedDestinationTimeZone = true;
    return timeZone;
  };

  // Default events use events.import (upserts by iCalUID). Out-of-office requires events.insert.
  const buildPushRequest = (
    event: MaterializedSyncableEvent,
    destinationTimeZone?: string,
  ): { uid: string; resource: GoogleEvent; request: BatchSubRequest } | null => {
    const uid = generateDeterministicEventUid(`${event.id}:${config.externalCalendarId}`);
    const resource = serializeGoogleEvent(event, uid, { destinationTimeZone });
    if (!resource) {
      return null;
    }
    const isOutOfOffice = resource.eventType === "outOfOffice";
    let path = `${eventsPath}/import`;
    if (isOutOfOffice) {
      path = eventsPath;
    }
    return {
      uid,
      resource,
      request: {
        method: "POST",
        path,
        headers: { "Content-Type": "application/json" },
        body: resource,
      },
    };
  };

  const pushEvents = async (events: MaterializedSyncableEvent[]): Promise<PushResult[]> => {
    await refreshIfNeeded();

    let destinationTimeZone = "";
    if (hasAllDayOutOfOffice(events)) {
      destinationTimeZone = await resolveDestinationTimeZone();
    }

    const results: PushResult[] = Array.from({ length: events.length });
    const pending: {
      index: number;
      uid: string;
      resource: GoogleEvent;
      batchIndex: number;
    }[] = [];
    const requests: BatchSubRequest[] = [];

    for (let index = 0; index < events.length; index++) {
      const event = events[index];
      if (!event) {
        results[index] = { success: true };
        continue;
      }

      const built = buildPushRequest(event, destinationTimeZone);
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

    const conflictUpdates: {
      batchIndex: number;
      entryIndex: number;
      resource: GoogleEvent;
      uid: string;
    }[] = [];
    const conflictUpdateRequests: BatchSubRequest[] = [];

    for (const entry of pending) {
      const response = responses[entry.batchIndex];
      if (!response) {
        results[entry.index] = {
          error: "Missing batch response",
          errorType: "GoogleBatchProtocolError",
          success: false,
        };
      } else if (response.statusCode >= 200 && response.statusCode < 300) {
        const deleteId = getImportedEventId(response.body);
        results[entry.index] = createImportResult(
          deleteId,
          entry.uid,
          response.statusCode,
          readGoogleImportEcho(entry.resource, response.body, destinationTimeZone),
        );
      } else if (response.statusCode === HTTP_STATUS.CONFLICT && entry.resource.eventType === "outOfOffice") {
        const { id: _ignoredId, ...updateBody } = entry.resource;
        conflictUpdates.push({
          batchIndex: conflictUpdateRequests.length,
          entryIndex: entry.index,
          resource: updateBody,
          uid: entry.uid,
        });
        conflictUpdateRequests.push({
          method: "PUT",
          path: `${eventsPath}/${encodeURIComponent(toGoogleEventId(entry.uid))}`,
          headers: { "Content-Type": "application/json" },
          body: updateBody,
        });
      } else {
        results[entry.index] = createFailedSubResponseResult(response);
      }
    }

    if (conflictUpdateRequests.length > 0) {
      const updateResponses = await executeBatchChunked(
        conflictUpdateRequests,
        tokenState.accessToken,
        { rateLimiter: config.rateLimiter, signal: config.signal, timeoutMs: PROVIDER_PUSH_REQUEST_TIMEOUT_MS },
      );

      for (const update of conflictUpdates) {
        const response = updateResponses[update.batchIndex];
        if (response && response.statusCode >= 200 && response.statusCode < 300) {
          results[update.entryIndex] = createImportResult(
            getImportedEventId(response.body) ?? toGoogleEventId(update.uid),
            update.uid,
            response.statusCode,
            readGoogleImportEcho(update.resource, response.body, destinationTimeZone),
          );
          continue;
        }
        if (!response) {
          results[update.entryIndex] = {
            error: "Missing batch response",
            errorType: "GoogleBatchProtocolError",
            success: false,
          };
          continue;
        }
        results[update.entryIndex] = createFailedSubResponseResult(response);
      }
    }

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
    // Explicit event types: some Google responses omit out-of-office when this is unset.
    url.searchParams.append("eventTypes", "default");
    url.searchParams.append("eventTypes", "outOfOffice");
    url.searchParams.append("eventTypes", "focusTime");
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
    const pageItems = data.items ?? [];
    let destinationTimeZone = "";
    if (pageHasOutOfOffice(pageItems)) {
      destinationTimeZone = await resolveDestinationTimeZone();
    }

    const items: RemoteEvent[] = [];
    for (const event of pageItems) {
      const remoteEvent = toGoogleRemoteEvent(event, destinationTimeZone);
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

  return {
    deleteEvents,
    getRemoteEventsByIds,
    listRemoteEvents,
    normalizeEvent: normalizeGoogleEvent,
    pushEvents,
  };
};

export { createGoogleSyncProvider };
export type { GoogleSyncProviderConfig };
