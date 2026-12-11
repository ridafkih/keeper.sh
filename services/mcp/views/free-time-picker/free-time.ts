import { array, nullable, number, object, string } from "zod/mini";
import type { output as SchemaOutput } from "zod/mini";

const MILLISECONDS_PER_MINUTE = 60_000;

const freeSlotSchema = object({
  start: string(),
  end: string(),
  durationMinutes: number(),
});

const freeTimeSchema = object({
  from: string(),
  to: string(),
  timezone: string(),
  durationMinutes: number(),
  slots: array(freeSlotSchema),
});

const calendarSchema = object({
  id: string(),
  name: string(),
  provider: string(),
  account: string(),
});

const createdEventSchema = object({
  id: string(),
  title: nullable(string()),
  startTime: string(),
  calendarName: string(),
});

type FreeSlot = SchemaOutput<typeof freeSlotSchema>;
type FreeTime = SchemaOutput<typeof freeTimeSchema>;
type Calendar = SchemaOutput<typeof calendarSchema>;
type CreatedEvent = SchemaOutput<typeof createdEventSchema>;

interface SlotChoice {
  key: string;
  slot: FreeSlot;
  startLabel: string;
  freeUntilLabel: string;
}

interface SlotDay {
  key: string;
  label: string;
  choices: SlotChoice[];
}

interface CreateEventRequest {
  calendarId: string;
  title: string;
  slot: FreeSlot;
  durationMinutes: number;
  timezone: string;
}

const parseFreeTime = (payload: unknown): FreeTime | null => {
  const parsed = freeTimeSchema.safeParse(payload);
  if (!parsed.success) {
    return null;
  }
  return parsed.data;
};

const parseCalendars = (payload: unknown): Calendar[] => {
  const parsed = array(calendarSchema).safeParse(payload);
  if (!parsed.success) {
    return [];
  }
  return parsed.data;
};

const parseCreatedEvent = (payload: unknown): CreatedEvent | null => {
  const parsed = createdEventSchema.safeParse(payload);
  if (!parsed.success) {
    return null;
  }
  return parsed.data;
};

const formatDayKey = (instant: Date, timeZone: string): string =>
  new Intl.DateTimeFormat("en-CA", { day: "2-digit", month: "2-digit", timeZone, year: "numeric" }).format(instant);

const formatDayLabel = (instant: Date, timeZone: string): string =>
  new Intl.DateTimeFormat("en-US", { day: "numeric", month: "short", timeZone, weekday: "short" }).format(instant);

const formatTimeLabel = (instant: Date, timeZone: string): string =>
  new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone }).format(instant);

const groupSlotsByDay = (freeTime: FreeTime): SlotDay[] => {
  const days = new Map<string, SlotDay>();
  for (const slot of freeTime.slots) {
    const start = new Date(slot.start);
    const dayKey = formatDayKey(start, freeTime.timezone);
    const day = days.get(dayKey) ?? {
      choices: [],
      key: dayKey,
      label: formatDayLabel(start, freeTime.timezone),
    };
    day.choices.push({
      freeUntilLabel: formatTimeLabel(new Date(slot.end), freeTime.timezone),
      key: slot.start,
      slot,
      startLabel: formatTimeLabel(start, freeTime.timezone),
    });
    days.set(dayKey, day);
  }
  return [...days.values()];
};

const describeSlot = (slot: FreeSlot, timeZone: string): string => {
  const start = new Date(slot.start);
  return `${formatDayLabel(start, timeZone)} at ${formatTimeLabel(start, timeZone)}`;
};

const buildCreateEventArguments = ({ calendarId, title, slot, durationMinutes, timezone }: CreateEventRequest) => {
  const start = new Date(slot.start);
  const end = new Date(start.getTime() + durationMinutes * MILLISECONDS_PER_MINUTE);
  return {
    calendarId,
    endTime: end.toISOString(),
    startTime: start.toISOString(),
    timezone,
    title: title.trim(),
  };
};

export {
  buildCreateEventArguments,
  describeSlot,
  groupSlotsByDay,
  parseCalendars,
  parseCreatedEvent,
  parseFreeTime,
};
export type { Calendar, CreatedEvent, FreeSlot, FreeTime, SlotChoice, SlotDay };
