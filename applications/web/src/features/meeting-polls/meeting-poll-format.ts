import type { MeetingPollSlot } from "@keeper.sh/data-schemas";

const MS_PER_MINUTE = 60_000;
const MINUTES_PER_HOUR = 60;

const calendarDateFormatter = new Intl.DateTimeFormat("en-US", {
  day: "numeric",
  month: "short",
  timeZone: "UTC",
  weekday: "short",
});

const formatCalendarDate = (value: string): string =>
  calendarDateFormatter.format(new Date(`${value}T00:00:00Z`));

const formatDateSpan = (firstDate: string, lastDate: string): string => {
  if (firstDate === lastDate) {
    return formatCalendarDate(firstDate);
  }
  return `${formatCalendarDate(firstDate)} to ${formatCalendarDate(lastDate)}`;
};

const formatWallClock = (value: string): string => {
  const [hours = 0, minutes = 0] = value.split(":").map(Number);
  return new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: "UTC" })
    .format(new Date(Date.UTC(2000, 0, 1, hours, minutes)));
};

const formatDuration = (minutes: number): string => {
  const hours = Math.floor(minutes / MINUTES_PER_HOUR);
  const remainder = minutes % MINUTES_PER_HOUR;
  if (hours === 0) {
    return `${remainder} min`;
  }
  if (remainder === 0) {
    return `${hours} h`;
  }
  return `${hours} h ${remainder} min`;
};

const formatSlotDay = (slot: MeetingPollSlot, timeZone: string): string =>
  new Intl.DateTimeFormat("en-US", { day: "numeric", month: "long", timeZone, weekday: "long" })
    .format(new Date(slot.start));

const formatSlotTimes = (slot: MeetingPollSlot, timeZone: string): string => {
  const formatter = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone });
  return `${formatter.format(new Date(slot.start))} to ${formatter.format(new Date(slot.end))}`;
};

const slotLengthMinutes = (slot: MeetingPollSlot): number =>
  Math.round((new Date(slot.end).getTime() - new Date(slot.start).getTime()) / MS_PER_MINUTE);

const formatDeletionDate = (expiresAt: string): string =>
  new Intl.DateTimeFormat("en-US", { day: "numeric", month: "long", year: "numeric" })
    .format(new Date(expiresAt));

const formatNameList = (names: string[]): string => {
  if (names.length <= 2) {
    return names.join(" and ");
  }
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
};

interface SlotDayGroup {
  day: string;
  slots: MeetingPollSlot[];
}

const groupSlotsByDay = (slots: MeetingPollSlot[], timeZone: string): SlotDayGroup[] => {
  const groups: SlotDayGroup[] = [];
  const ordered = [...slots].sort((left, right) => left.start.localeCompare(right.start));
  for (const slot of ordered) {
    const day = formatSlotDay(slot, timeZone);
    const group = groups[groups.length - 1];
    if (group?.day === day) {
      group.slots.push(slot);
      continue;
    }
    groups.push({ day, slots: [slot] });
  }
  return groups;
};

export {
  formatDateSpan,
  formatDeletionDate,
  formatDuration,
  formatNameList,
  formatSlotDay,
  formatSlotTimes,
  formatWallClock,
  groupSlotsByDay,
  slotLengthMinutes,
};
export type { SlotDayGroup };
