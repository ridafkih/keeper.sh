import type { Fingerprinter, LogFields, LogValue } from "../contract";
import { providerReasons } from "./provider-reasons";

const RECORD_ID = /^[0-9a-f-]{32,64}$/;
const REASON_TOKEN = /^[A-Za-z0-9_.:-]{1,64}$/;
const JOIN_KEY = /^[A-Za-z0-9_.:-]{1,160}$/;
const ERROR_CLASS = /^(?:[A-Z][A-Za-z]{0,60})?(?:Error|Exception)$/;
const OPAQUE_IDENTIFIER = /(?:\d.*){6}/;
const UNLISTED = "unlisted";
const MS_PER_SECOND = 1000;

const matchingOrUnlisted = (value: string, pattern: RegExp): string => {
  if (pattern.test(value)) {
    return value;
  }
  return UNLISTED;
};

const reasonToken = (value: string): string => {
  if (OPAQUE_IDENTIFIER.test(value)) {
    return UNLISTED;
  }
  return matchingOrUnlisted(value, REASON_TOKEN);
};

const errorClassToken = (value: string): string => matchingOrUnlisted(value, ERROR_CLASS);

const failureToken = (reason: string | undefined, errorType: string | undefined): string | null => {
  if (reason && providerReasons.has(reason)) {
    return reason;
  }
  if (errorType) {
    return errorClassToken(errorType);
  }
  if (reason) {
    return UNLISTED;
  }
  return null;
};

const joinKey = (value: string): string => matchingOrUnlisted(value, JOIN_KEY);

const recordId = (value: string, fingerprinter: Fingerprinter): string => {
  if (RECORD_ID.test(value)) {
    return value;
  }
  return fingerprinter.of("id", value);
};

const epochSeconds = (time: Date | null | undefined): number | null => {
  const milliseconds = time?.getTime() ?? Number.NaN;
  if (!Number.isFinite(milliseconds)) {
    return null;
  }
  return Math.trunc(milliseconds / MS_PER_SECOND);
};

const isoInstant = (time: Date | null | undefined): string | null => {
  if (!time || !Number.isFinite(time.getTime())) {
    return null;
  }
  return time.toISOString();
};

const presentFields = (
  fields: Readonly<Record<string, LogValue | null | undefined>>,
): LogFields =>
  Object.fromEntries(
    Object.entries(fields).filter(
      (entry): entry is [string, LogValue] => (entry[1] ?? null) !== null,
    ),
  );

const encodedBytes = (value: unknown): number => Buffer.byteLength(JSON.stringify(value));

export {
  encodedBytes,
  epochSeconds,
  errorClassToken,
  failureToken,
  isoInstant,
  joinKey,
  presentFields,
  reasonToken,
  recordId,
};
