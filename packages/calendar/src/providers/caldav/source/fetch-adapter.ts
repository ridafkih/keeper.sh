import type { SourceIngestionPlan } from "../../../core/sync/sync-range";
import type { FetchEventsResult } from "../../../core/sync-engine/ingest";
import type { CalendarDiscoveryCache } from "../shared/discovery-cache";
import type { SafeFetchOptions } from "../../../utils/safe-fetch";
import { isCalDAVEventInSyncWindow, partitionCalDAVSourceEvents } from "./window";
import { CalDAVClient } from "../shared/client";
import { assertUnreadableResourcesIdentified, parseICalCalendarsToRemoteEvents } from "../shared/ics";
import { measureSyncSegment } from "../../../core/telemetry/segments";
import { hashSourceVersion } from "../../../core/source/source-version-store";

interface CalDAVSourceFetcherConfig {
  authMethod?: "basic" | "digest";
  calendarUrl: string;
  serverUrl: string;
  username: string;
  password: string;
  safeFetchOptions?: SafeFetchOptions;
  plan: SourceIngestionPlan;
  onBeforeRequest?: () => Promise<void> | void;
  onThrottle?: (retryAfterMs: number | null) => Promise<void> | void;
  calendarDiscoveryCache?: CalendarDiscoveryCache;
  previousVersion?: string | null;
}

interface CalDAVSourceFetcher {
  fetchEvents: () => Promise<FetchEventsResult>;
}

const createCalDAVSourceFetcher = (config: CalDAVSourceFetcherConfig): CalDAVSourceFetcher => {
  const client = new CalDAVClient({
    authMethod: config.authMethod,
    calendarDiscoveryCache: config.calendarDiscoveryCache,
    credentials: { password: config.password, username: config.username },
    onBeforeRequest: config.onBeforeRequest,
    onThrottle: config.onThrottle,
    serverUrl: config.serverUrl,
  }, config.safeFetchOptions);

  const fetchEvents = async (): Promise<FetchEventsResult> => {
    const { futureRange, historicRange, window: syncWindow } = config.plan;
    const { timeZone: calendarTimeZone, url: calendarUrl } = await client.resolveCalendar(config.calendarUrl);
    /* A server that will not report a tag is read in full, as every server was before. */
    const collectionTag = await client.fetchCollectionTag(calendarUrl).catch(() => null);
    const sourceVersion = collectionTag === null
      ? null
      : hashSourceVersion({
        calendarTimeZone,
        calendarUrl,
        collectionTag,
        timeMax: syncWindow.timeMax.toISOString(),
        timeMin: syncWindow.timeMin.toISOString(),
      });
    if (sourceVersion !== null && sourceVersion === config.previousVersion) {
      return { events: [], syncWindow, unchanged: true };
    }

    const objects = await client.fetchCalendarObjects({
      calendarUrl,
      timeRange: {
        end: syncWindow.timeMax.toISOString(),
        start: syncWindow.timeMin.toISOString(),
      },
    });

    /*
     * An empty body is an unread resource, not an absent one; it must reach the
     * parser to be counted as skipped.
     */
    const { events, outsideSyncWindowCount, resources, selfAuthoredEventCount } = measureSyncSegment(
      "work.transform_ms",
      () => {
        const parsed = parseICalCalendarsToRemoteEvents(
          objects.map(({ data }) => data ?? ""),
          { calendarTimeZone },
        );
        /*
         * Ingestion diffs stored event_states against this fetch, so a missing
         * event means "absent" here. Unreadable resources are passed on by UID
         * and held as stored; one that shows no UID fails the whole pull.
         */
        assertUnreadableResourcesIdentified(parsed);
        return {
          resources: parsed,
          ...partitionCalDAVSourceEvents(parsed.events, syncWindow),
        };
      },
    );

    return {
      events,
      discardedEventCounts: {
        outsideSyncWindow: outsideSyncWindowCount,
        unrepresentable: resources.unrepresentableEventCount,
      },
      selfAuthoredEventCount,
      syncWindow,
      coverage: {
        futureRange,
        historicRange,
        window: syncWindow,
      },
      ...sourceVersion !== null && resources.unreadableEventUids.length === 0 && { sourceVersion },
      skippedResourceCount: resources.skippedResourceCount,
      skippedResourceReasons: resources.skippedResourceReasons,
      ...resources.unreadableEventUids.length > 0 && {
        withheldEventUids: resources.unreadableEventUids,
      },
      ...resources.unsupportedEvents.length > 0 && {
        unsupportedEventUids: resources.unsupportedEvents.map(({ uid }) => uid),
      },
    };
  };

  return { fetchEvents };
};

export { createCalDAVSourceFetcher, isCalDAVEventInSyncWindow };
export type { CalDAVSourceFetcherConfig, CalDAVSourceFetcher };
