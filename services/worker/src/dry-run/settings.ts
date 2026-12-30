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

type UnusableSettingsReason =
  | "calendar_ids_unreadable"
  | "enabled_value_unreadable"
  | "encryption_key_missing"
  | "max_rows_unreadable"
  | "nothing_sampled"
  | "sample_rate_unreadable";

type SettingsResolution =
  | { readonly kind: "disabled" }
  | { readonly kind: "unusable"; readonly reason: UnusableSettingsReason }
  | { readonly kind: "usable"; readonly settings: DryRunSettings };

const DEFAULT_MAX_ROWS = 5000;
const SAMPLE_SPACE = 2 ** 32;
const DECIMAL = /^\d*\.?\d+$/;
const POSITIVE_INTEGER = /^[1-9]\d*$/;
const CALENDAR_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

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

const parseCalendarIds = (value: string | undefined): ReadonlySet<string> | null => {
  const calendarIds = (value ?? "")
    .split(",")
    .map((calendarId) => calendarId.trim().toLowerCase())
    .filter((calendarId) => calendarId !== "");
  if (!calendarIds.every((calendarId) => CALENDAR_ID.test(calendarId))) {
    return null;
  }
  return new Set(calendarIds);
};

const resolveDryRunSettings = (environment: DryRunEnvironment): SettingsResolution => {
  const enabled = environment.SYNC_DRY_RUN_ENABLED?.trim() ?? "";
  if (enabled === "" || enabled === "false") {
    return { kind: "disabled" };
  }
  if (environment.SYNC_DRY_RUN_ENABLED !== "true") {
    return { kind: "unusable", reason: "enabled_value_unreadable" };
  }
  if (!environment.ENCRYPTION_KEY) {
    return { kind: "unusable", reason: "encryption_key_missing" };
  }
  const sampleRate = parseSampleRate(environment.SYNC_DRY_RUN_SAMPLE_RATE);
  if (sampleRate === null) {
    return { kind: "unusable", reason: "sample_rate_unreadable" };
  }
  const maxRows = parseMaxRows(environment.SYNC_DRY_RUN_MAX_ROWS);
  if (maxRows === null) {
    return { kind: "unusable", reason: "max_rows_unreadable" };
  }
  const includedCalendarIds = parseCalendarIds(environment.SYNC_DRY_RUN_CALENDAR_IDS);
  if (includedCalendarIds === null) {
    return { kind: "unusable", reason: "calendar_ids_unreadable" };
  }
  if (sampleRate === 0 && includedCalendarIds.size === 0) {
    return { kind: "unusable", reason: "nothing_sampled" };
  }
  return {
    kind: "usable",
    settings: { encryptionKey: environment.ENCRYPTION_KEY, includedCalendarIds, maxRows, sampleRate },
  };
};

const readDryRunSettings = (environment: DryRunEnvironment): DryRunSettings | null => {
  const resolution = resolveDryRunSettings(environment);
  if (resolution.kind !== "usable") {
    return null;
  }
  return resolution.settings;
};

const samplePositionOf = (calendarId: string): number =>
  createHash("sha256").update(`sync-dry-run:${calendarId}`).digest().readUInt32BE(0) / SAMPLE_SPACE;

const isCalendarSampled = (settings: DryRunSettings, calendarId: string): boolean =>
  settings.includedCalendarIds.has(calendarId)
  || samplePositionOf(calendarId) < settings.sampleRate;

export {
  DEFAULT_MAX_ROWS,
  isCalendarSampled,
  readDryRunSettings,
  resolveDryRunSettings,
  samplePositionOf,
};
export type { DryRunEnvironment, DryRunSettings, SettingsResolution, UnusableSettingsReason };
