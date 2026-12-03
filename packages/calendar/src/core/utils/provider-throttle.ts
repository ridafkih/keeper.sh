import { isAccountThrottledError } from "./adaptive-account-throttle";

/*
 * A provider asked us to slow down. It says nothing about the calendar's health, so it
 * is waited out for as long as the provider asked rather than counted as a failure.
 */
class ProviderThrottledError extends Error {
  public readonly status: number;
  public readonly retryAfterMs: number | null;

  constructor(status: number, retryAfterMs: number | null, message: string) {
    super(message);
    this.name = "ProviderThrottledError";
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

interface ProviderThrottle {
  retryAfterMs: number | null;
}

const MAX_CAUSE_DEPTH = 5;

const readOwnThrottle = (error: unknown, now: number): ProviderThrottle | null => {
  if (error instanceof ProviderThrottledError) {
    return { retryAfterMs: error.retryAfterMs };
  }
  if (isAccountThrottledError(error)) {
    return { retryAfterMs: Math.max(0, error.resumeAt.getTime() - now) };
  }
  return null;
};

const readProviderThrottle = (error: unknown, now: number = Date.now()): ProviderThrottle | null => {
  let current = error;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH && current instanceof Error; depth++) {
    const throttle = readOwnThrottle(current, now);
    if (throttle) {
      return throttle;
    }
    current = current.cause;
  }
  return null;
};

export { ProviderThrottledError, readProviderThrottle };
export type { ProviderThrottle };
