import { createHash } from "node:crypto";

interface DryRunEnvironment {
  readonly ENCRYPTION_KEY?: string;
  readonly SYNC_DRY_RUN_CALENDAR_IDS?: string;
  readonly SYNC_DRY_RUN_ENABLED?: string;
  readonly SYNC_DRY_RUN_MAX_ROWS?: string;
  readonly SYNC_DRY_RUN_SAMPLE_RATE?: string;
}

interface DryRunSettings {
  readonly encryptionKey: string;
  readonly includedCalendarIds: ReadonlySet<string>;
  readonly maxRows: number;
  readonly sampleRate: number;
}

const DEFAULT_MAX_ROWS = 5000;
const SAMPLE_SPACE = 2 ** 32;
const DECIMAL = /^\d*\.?\d+$/;
const POSITIVE_INTEGER = /^[1-9]\d*$/;

const parseSampleRate = (value: string | undefined): number | null => {
  const text = value?.trim() ?? "";
  if (text === "") {
    return 0;
  }
  if (!DECIMAL.test(text)) {
    return null;
  }
  const rate = Number(text);
  if (rate > 1) {
    return null;
  }
  return rate;
};

const parseMaxRows = (value: string | undefined): number | null => {
  const text = value?.trim() ?? "";
  if (text === "") {
    return DEFAULT_MAX_ROWS;
  }
  if (!POSITIVE_INTEGER.test(text)) {
    return null;
  }
  return Math.min(Number(text), DEFAULT_MAX_ROWS);
};

const parseCalendarIds = (value: string | undefined): ReadonlySet<string> =>
  new Set(
    (value ?? "")
      .split(",")
      .map((calendarId) => calendarId.trim())
      .filter((calendarId) => calendarId !== ""),
  );

const readDryRunSettings = (environment: DryRunEnvironment): DryRunSettings | null => {
  if (environment.SYNC_DRY_RUN_ENABLED !== "true" || !environment.ENCRYPTION_KEY) {
    return null;
  }
  const sampleRate = parseSampleRate(environment.SYNC_DRY_RUN_SAMPLE_RATE);
  const maxRows = parseMaxRows(environment.SYNC_DRY_RUN_MAX_ROWS);
  if (sampleRate === null || maxRows === null) {
    return null;
  }
  const includedCalendarIds = parseCalendarIds(environment.SYNC_DRY_RUN_CALENDAR_IDS);
  if (sampleRate === 0 && includedCalendarIds.size === 0) {
    return null;
  }
  return { encryptionKey: environment.ENCRYPTION_KEY, includedCalendarIds, maxRows, sampleRate };
};

const samplePositionOf = (calendarId: string): number =>
  createHash("sha256").update(`sync-dry-run:${calendarId}`).digest().readUInt32BE(0) / SAMPLE_SPACE;

const isCalendarSampled = (settings: DryRunSettings, calendarId: string): boolean =>
  settings.includedCalendarIds.has(calendarId)
  || samplePositionOf(calendarId) < settings.sampleRate;

export { DEFAULT_MAX_ROWS, isCalendarSampled, readDryRunSettings, samplePositionOf };
export type { DryRunEnvironment, DryRunSettings };
