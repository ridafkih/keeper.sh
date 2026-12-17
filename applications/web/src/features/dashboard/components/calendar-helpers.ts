/** 0 = Sunday, 1 = Monday, ... as `Date#getDay`. */
export type WeekStartsOn = 0 | 1 | 2 | 3 | 4 | 5 | 6;
export const WEEK_STARTS_ON: WeekStartsOn = 0;

const GRID_CELLS = 42;

export const WEEK_VIEW_DAYS = 7;

export function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

export function startOfMonth(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), 1);
}

export function addMonths(date: Date, months: number): Date {
  return new Date(date.getFullYear(), date.getMonth() + months, date.getDate());
}

export function addDays(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

/** First day of the calendar week containing `anchor`. */
export function startOfVisibleWeek(anchor: Date, weekStartsOn: WeekStartsOn = WEEK_STARTS_ON): Date {
  return startOfWeek(anchor, weekStartsOn);
}

export function startOfWeek(date: Date, weekStartsOn: WeekStartsOn = WEEK_STARTS_ON): Date {
  const offset = (date.getDay() - weekStartsOn + 7) % 7;
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() - offset);
}

export function isSameMonth(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth();
}

export function isSameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

export function getMonthGridDays(anchor: Date, weekStartsOn: WeekStartsOn = WEEK_STARTS_ON): Date[] {
  const monthStart = startOfMonth(anchor);
  const leadingDays = (monthStart.getDay() - weekStartsOn + 7) % 7;
  const gridStart = new Date(
    monthStart.getFullYear(),
    monthStart.getMonth(),
    monthStart.getDate() - leadingDays,
  );
  return Array.from({ length: GRID_CELLS }, (_, index) => {
    return new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + index);
  });
}

export function getWeekdayLabels(weekStartsOn: WeekStartsOn = WEEK_STARTS_ON): string[] {
  // 2023-01-01 is a Sunday, so it anchors the label sequence.
  return Array.from({ length: 7 }, (_, index) => {
    const day = new Date(2023, 0, 1 + weekStartsOn + index);
    return day.toLocaleDateString("en-US", { weekday: "short" });
  });
}

export const WEEKDAY_LABELS = getWeekdayLabels(WEEK_STARTS_ON);

export function formatMonthTitle(anchor: Date): string {
  return anchor.toLocaleDateString("en-US", { month: "long", year: "numeric" });
}

// Composed by hand: Intl has no day+year-without-month format ("Aug 19 – 25, 2026").
export function formatWeekTitle(anchor: Date, weekStartsOn: WeekStartsOn = WEEK_STARTS_ON): string {
  const start = startOfVisibleWeek(anchor, weekStartsOn);
  const end = addDays(start, WEEK_VIEW_DAYS - 1);
  const startMonth = start.toLocaleDateString("en-US", { month: "short" });
  const endMonth = end.toLocaleDateString("en-US", { month: "short" });

  if (isSameMonth(start, end)) {
    return `${startMonth} ${start.getDate()} – ${end.getDate()}, ${end.getFullYear()}`;
  }
  if (start.getFullYear() === end.getFullYear()) {
    return `${startMonth} ${start.getDate()} – ${endMonth} ${end.getDate()}, ${end.getFullYear()}`;
  }
  return `${startMonth} ${start.getDate()}, ${start.getFullYear()} – ${endMonth} ${end.getDate()}, ${end.getFullYear()}`;
}

const FETCH_WEEKS_BEFORE = 1;
const FETCH_WEEKS = 4;

/** Half-open `[start, end)` quantised to calendar weeks, so a ±7-day page stays inside the previous window while the next loads. */
export function getWeekFetchRange(anchor: Date, weekStartsOn: WeekStartsOn = WEEK_STARTS_ON): { start: Date; end: Date } {
  const start = addDays(startOfVisibleWeek(anchor, weekStartsOn), -FETCH_WEEKS_BEFORE * 7);
  return { start, end: addDays(start, FETCH_WEEKS * 7) };
}

/** Half-open `[start, end)` covering exactly the 6×7 grid's days. */
export function getMonthFetchRange(anchor: Date, weekStartsOn: WeekStartsOn = WEEK_STARTS_ON): { start: Date; end: Date } {
  const days = getMonthGridDays(anchor, weekStartsOn);
  return { start: days[0], end: addDays(days[days.length - 1], 1) };
}

export const HOURS = Array.from({ length: 24 }, (_, hour) => hour);

export const HOUR_HEIGHT = 48;

export function formatHourLabel(hour: number): string {
  return new Date(2023, 0, 1, hour)
    .toLocaleTimeString("en-US", { hour: "numeric" })
    .replace(" ", "")
    .toLowerCase();
}
