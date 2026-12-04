import type { RateLimiterPermit, RedisRateLimiter } from "./redis-rate-limiter";

/*
 * Waits for one permit and takes up to `wanted` without waiting for more, so two holders
 * can never each sit on part of the budget waiting for the rest.
 */
const acquireMailboxPermits = async (
  limiter: RedisRateLimiter | undefined,
  wanted: number,
  signal?: AbortSignal,
): Promise<RateLimiterPermit[]> => {
  if (!limiter?.acquirePermit) {
    return [];
  }
  const permits = [await limiter.acquirePermit(signal)];
  while (permits.length < wanted && limiter.tryAcquirePermit) {
    const permit = await limiter.tryAcquirePermit();
    if (!permit) {
      break;
    }
    permits.push(permit);
  }
  return permits;
};

const releaseMailboxPermits = async (permits: RateLimiterPermit[]): Promise<void> => {
  await Promise.all(permits.map((permit) => permit.release()));
};

const withMailboxPermit = async <TResult>(
  limiter: RedisRateLimiter | undefined,
  work: () => Promise<TResult>,
  signal?: AbortSignal,
): Promise<TResult> => {
  const permits = await acquireMailboxPermits(limiter, 1, signal);
  try {
    return await work();
  } finally {
    await releaseMailboxPermits(permits);
  }
};

export { acquireMailboxPermits, releaseMailboxPermits, withMailboxPermit };
