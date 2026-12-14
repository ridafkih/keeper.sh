export interface WallClock {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  const cached = formatterCache.get(timeZone);
  if (cached) return cached;

  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  formatterCache.set(timeZone, formatter);
  return formatter;
}

export function isKnownTimeZone(timeZone: string): boolean {
  if (!timeZone.trim()) return false;

  try {
    formatterFor(timeZone);
    return true;
  } catch {
    return false;
  }
}

export function utcToWallClock(instant: Date, timeZone: string): WallClock {
  const parts = Object.fromEntries(
    formatterFor(timeZone)
      .formatToParts(instant)
      .filter((part) => part.type !== "literal")
      .map((part) => [part.type, Number(part.value)]),
  );

  return {
    year: parts.year,
    month: parts.month,
    day: parts.day,
    hour: parts.hour,
    minute: parts.minute,
    second: parts.second,
  };
}

function wallClockAsUtcMilliseconds(wallClock: WallClock): number {
  return Date.UTC(
    wallClock.year,
    wallClock.month - 1,
    wallClock.day,
    wallClock.hour,
    wallClock.minute,
    wallClock.second,
  );
}

function offsetAt(milliseconds: number, timeZone: string): number {
  return wallClockAsUtcMilliseconds(utcToWallClock(new Date(milliseconds), timeZone)) - milliseconds;
}

export function wallClockToUtc(wallClock: WallClock, timeZone: string): Date {
  const naive = wallClockAsUtcMilliseconds(wallClock);
  const firstGuess = naive - offsetAt(naive, timeZone);
  const secondGuess = naive - offsetAt(firstGuess, timeZone);
  return new Date(secondGuess);
}
