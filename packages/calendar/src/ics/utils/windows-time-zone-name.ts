import { instantToWallTime } from "./timezone-instant";
import { WINDOWS_TO_IANA } from "./windows-timezones";

const COMPARED_MONTHS = 24;

const hasSameClock = (first: string, second: string, from: Date): boolean =>
  Array.from({ length: COMPARED_MONTHS }, (_value, month) => new Date(Date.UTC(
    from.getUTCFullYear(),
    from.getUTCMonth() + month,
    from.getUTCDate(),
  ))).every((instant) =>
    instantToWallTime(instant, first).getTime() === instantToWallTime(instant, second).getTime());

const findWindowsTimeZoneName = (timeZone: string, from: Date): string | null => {
  const names = Object.entries(WINDOWS_TO_IANA);
  const match = names.find(([, candidate]) => candidate === timeZone)
    ?? names.find(([, candidate]) => hasSameClock(candidate, timeZone, from));
  return match?.[0] ?? null;
};

export { findWindowsTimeZoneName, hasSameClock };
