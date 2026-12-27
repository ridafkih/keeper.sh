import { array, boolean, number, object, string, union } from "zod/mini";
import type { output as SchemaOutput } from "zod/mini";

const syncSchema = object({
  sourceCalendarId: string(),
  destinationCalendarId: string(),
});

const syncListSchema = union([object({ syncs: array(syncSchema) }), array(syncSchema)]);

const calendarSchema = object({
  id: string(),
  name: string(),
  provider: string(),
  account: string(),
});

const syncTriggerSchema = object({
  triggered: boolean(),
  sourcesRefreshed: number(),
});

type Sync = SchemaOutput<typeof syncSchema>;
type Calendar = SchemaOutput<typeof calendarSchema>;
type SyncTrigger = SchemaOutput<typeof syncTriggerSchema>;

interface CalendarLabel {
  id: string;
  name: string;
  detail: string;
}

interface SyncGroup {
  source: CalendarLabel;
  destinations: CalendarLabel[];
}

const UNKNOWN_CALENDAR_NAME = "Unknown calendar";

const parseSyncs = (payload: unknown): Sync[] | null => {
  const parsed = syncListSchema.safeParse(payload);
  if (!parsed.success) {
    return null;
  }
  if (Array.isArray(parsed.data)) {
    return parsed.data;
  }
  return parsed.data.syncs;
};

const parseCalendars = (payload: unknown): Calendar[] => {
  const parsed = array(calendarSchema).safeParse(payload);
  if (!parsed.success) {
    return [];
  }
  return parsed.data;
};

const parseSyncTrigger = (payload: unknown): SyncTrigger | null => {
  const parsed = syncTriggerSchema.safeParse(payload);
  if (!parsed.success) {
    return null;
  }
  return parsed.data;
};

const labelCalendar = (calendarId: string, calendarsById: Map<string, Calendar>): CalendarLabel => {
  const calendar = calendarsById.get(calendarId);
  if (!calendar) {
    return { detail: calendarId, id: calendarId, name: UNKNOWN_CALENDAR_NAME };
  }
  return { detail: `${calendar.provider} · ${calendar.account}`, id: calendarId, name: calendar.name };
};

const compareByName = (left: CalendarLabel, right: CalendarLabel): number => left.name.localeCompare(right.name);

const groupSyncsBySource = (syncs: Sync[], calendars: Calendar[]): SyncGroup[] => {
  const calendarsById = new Map(calendars.map((calendar) => [calendar.id, calendar]));
  const destinationIdsBySource = new Map<string, string[]>();
  for (const { sourceCalendarId, destinationCalendarId } of syncs) {
    const destinationIds = destinationIdsBySource.get(sourceCalendarId) ?? [];
    destinationIds.push(destinationCalendarId);
    destinationIdsBySource.set(sourceCalendarId, destinationIds);
  }
  return [...destinationIdsBySource.entries()]
    .map(([sourceCalendarId, destinationIds]) => ({
      destinations: destinationIds.map((destinationId) => labelCalendar(destinationId, calendarsById)).toSorted(compareByName),
      source: labelCalendar(sourceCalendarId, calendarsById),
    }))
    .toSorted((left, right) => compareByName(left.source, right.source));
};

const countLabel = (count: number, singular: string, plural: string): string => {
  if (count === 1) {
    return `1 ${singular}`;
  }
  return `${count} ${plural}`;
};

const describeSyncTrigger = ({ sourcesRefreshed }: SyncTrigger): string =>
  `Sync started. ${countLabel(sourcesRefreshed, "source", "sources")} will be checked again.`;

export { countLabel, describeSyncTrigger, groupSyncsBySource, parseCalendars, parseSyncTrigger, parseSyncs };
export type { Calendar, CalendarLabel, Sync, SyncGroup };
