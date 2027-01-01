import { readProviderThrottle, RecurrenceMaterializationLimitError, RequestTimeoutError } from "@keeper.sh/calendar";
import { isGoogleQuotaExceededError, isGoogleWriteAccessDeniedError } from "@keeper.sh/calendar/google";
import { isDatabaseError } from "@keeper.sh/database";
import { DESTINATION_BACKOFF_FAILURE_SHARE } from "@keeper.sh/constants";

/**
 * Patterns that indicate a destination calendar is fundamentally
 * broken and should be backed off with exponential delay.
 *
 * Add new patterns here as they are observed in production logs.
 */
const BACKOFF_ERROR_PATTERNS: string[] = [
  "Invalid credentials",
  "404 Not Found",
  "cannot find homeUrl",
];

const getErrorMessage = (error: unknown): string => {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
};

const isBackoffEligibleError = (error: unknown): boolean => {
  if (error instanceof RecurrenceMaterializationLimitError) {
    return true;
  }

  // A query error's message inlines the SQL and its bound parameters, so customer data can match the patterns below.
  if (isDatabaseError(error)) {
    return false;
  }

  if (error instanceof RequestTimeoutError) {
    return true;
  }

  const message = getErrorMessage(error);

  for (const pattern of BACKOFF_ERROR_PATTERNS) {
    if (message.includes(pattern)) {
      return true;
    }
  }

  return false;
};

interface DestinationOperationCounts {
  added: number;
  addFailed: number;
  conflictsResolved: number;
  quotaExceeded?: boolean;
  removed: number;
  removeFailed: number;
  savedOperations?: number;
  throttled?: number;
  writeAccessDenied: boolean;
}

/*
 * An operation the provider throttled was never judged by the destination, so it is
 * neither a failure nor a success: Graph asks callers to wait and retry, not to treat
 * the resource as broken (https://learn.microsoft.com/graph/throttling).
 */
const countFailedOperations = (result: DestinationOperationCounts): number =>
  Math.max(0, result.addFailed + result.removeFailed - (result.throttled ?? 0));

const hasNoSuccessfulOperations = (result: DestinationOperationCounts): boolean =>
  result.added === 0
  && result.removed === 0
  && result.conflictsResolved === 0
  && countFailedOperations(result) > 0;

const hasAttemptedOperations = (result: DestinationOperationCounts): boolean =>
  result.added
  + result.removed
  + result.conflictsResolved
  + countFailedOperations(result) > 0;

type DestinationAttemptVerdict = "failed" | "inconclusive" | "not_writable" | "quota_exceeded" | "succeeded";

const resolveFailureShare = (result: DestinationOperationCounts): number => {
  const failed = countFailedOperations(result);
  const attempted = failed + result.added + result.removed + result.conflictsResolved;
  if (attempted === 0) {
    return 0;
  }
  return failed / attempted;
};

const isMostlyFailing = (result: DestinationOperationCounts, failureShare: number): boolean =>
  resolveFailureShare(result) >= failureShare;

const resolveUnsavedVerdict = (result: DestinationOperationCounts): DestinationAttemptVerdict => {
  if (countFailedOperations(result) > 0) {
    return "failed";
  }
  return "inconclusive";
};

// Escalating an unattempted run punishes a healthy destination; clearing lets a broken one oscillate between failureCount 1 and 0 forever.
const resolveDestinationAttemptVerdict = (
  result: DestinationOperationCounts,
  superseded: boolean,
  failureShare: number = DESTINATION_BACKOFF_FAILURE_SHARE,
): DestinationAttemptVerdict => {
  if (result.quotaExceeded) {
    return "quota_exceeded";
  }
  if (!hasAttemptedOperations(result) && (superseded || (result.throttled ?? 0) > 0)) {
    return "inconclusive";
  }
  if (superseded && result.savedOperations === 0 && !hasNoSuccessfulOperations(result)) {
    return resolveUnsavedVerdict(result);
  }
  if (!hasNoSuccessfulOperations(result) && !isMostlyFailing(result, failureShare)) {
    return "succeeded";
  }
  if (result.writeAccessDenied && hasNoSuccessfulOperations(result)) {
    return "not_writable";
  }
  return "failed";
};

const resolveThrownDestinationVerdict = (error: unknown): DestinationAttemptVerdict => {
  if (isGoogleWriteAccessDeniedError(error)) {
    return "not_writable";
  }
  if (isGoogleQuotaExceededError(error)) {
    return "quota_exceeded";
  }
  if (readProviderThrottle(error)) {
    return "inconclusive";
  }
  if (isBackoffEligibleError(error)) {
    return "failed";
  }
  return "inconclusive";
};

export {
  BACKOFF_ERROR_PATTERNS,
  getErrorMessage,
  hasNoSuccessfulOperations,
  isBackoffEligibleError,
  resolveDestinationAttemptVerdict,
  resolveThrownDestinationVerdict,
};
export type { DestinationAttemptVerdict, DestinationOperationCounts };
