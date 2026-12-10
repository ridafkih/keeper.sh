import { isThrottleStatus, parseRetryAfterMs } from "../../../core/utils/retry-after";
import { ProviderThrottledError } from "../../../core/utils/provider-throttle";

const OUTLOOK_MAX_THROTTLE_RETRIES = 5;

/*
 * Graph reports mailbox throttling as 429 and, for MailboxConcurrency, as 503 with a
 * Retry-After header. Both are transient and the same occurrence succeeds on a retry.
 */
class OutlookThrottledError extends ProviderThrottledError {
  constructor(status: number, retryAfterMs: number | null, message: string) {
    super(status, retryAfterMs, message);
    this.name = "OutlookThrottledError";
  }
}

const isThrottledError = (error: unknown): error is OutlookThrottledError =>
  error instanceof OutlookThrottledError;

const getThrottleRetryDelayMs = (error: unknown): number | null => {
  if (!isThrottledError(error)) {
    return null;
  }
  return error.retryAfterMs;
};

export {
  getThrottleRetryDelayMs,
  isThrottledError,
  isThrottleStatus,
  OUTLOOK_MAX_THROTTLE_RETRIES,
  OutlookThrottledError,
  parseRetryAfterMs,
};
