import {
  FASTMAIL_ACCOUNT_REQUESTS_PER_MINUTE,
  GOOGLE_PROJECT_REQUESTS_PER_MINUTE,
  GOOGLE_PUSH_REQUESTS_PER_MINUTE,
  GOOGLE_REQUESTS_PER_MINUTE,
  ICLOUD_ACCOUNT_REQUESTS_PER_MINUTE,
  PROVIDER_INGEST_REQUEST_TIMEOUT_MS,
} from "@keeper.sh/constants";
import { widelog } from "widelogger";
import { measureRedisCommand, measureSegment, recordSegment } from "../telemetry/segments";
import { createLeasedSemaphore } from "./leased-semaphore";
import { flagPacingParkAbortReason } from "./pacing-park";
import type { RedisLeaseClient, SemaphoreLease } from "./leased-semaphore";

const MS_PER_MINUTE = 60_000;
const RETRY_POLL_MS = 100;
const ACQUIRE_RESULT_LENGTH = 2;
const QUEUE_DEPTH_INDEX = 2;
const QUEUE_ENTRY_TTL_MS = 180_000;
const QUEUE_HEAD_GRACE_MS = 15_000;
const QUEUE_POLL_CEILING_MS = 5000;

interface RateLimiterPermit {
  release(): Promise<void>;
}

interface RedisRateLimiter {
  acquire(count: number, signal?: AbortSignal): Promise<void>;
  acquirePermit?(signal?: AbortSignal): Promise<RateLimiterPermit>;
  reportThrottle?(retryAfterMs: number | null): Promise<void>;
  tryAcquirePermit?(): Promise<RateLimiterPermit | null>;
}

interface RedisRateLimiterConfig {
  priority?: boolean;
  requestsPerMinute: number;
}

interface RedisScriptClient {
  eval(script: string, numberOfKeys: number, ...arguments_: string[]): Promise<unknown>;
}

const ACQUIRE_SCRIPT = `
  -- The head is dropped for staying silent while it blocks someone, never for its join score:
  -- eviction by join score would re-queue a still-polling waiter behind every later arrival.
  local function headAfterReaping(queueKey, blockedKey, token, now)
    local head = redis.call('ZRANGE', queueKey, 0, 0)[1]
    if head == nil or head == token then
      return head
    end
    local blockedSince = redis.call('ZSCORE', blockedKey, head)
    if blockedSince == false then
      redis.call('ZADD', blockedKey, now, head)
      redis.call('PEXPIRE', blockedKey, ${QUEUE_ENTRY_TTL_MS})
      return head
    end
    if now - tonumber(blockedSince) >= ${QUEUE_HEAD_GRACE_MS} then
      redis.call('ZREM', queueKey, head)
      redis.call('ZREM', blockedKey, head)
      return redis.call('ZRANGE', queueKey, 0, 0)[1]
    end
    return head
  end

  redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', ARGV[1])
  local current = redis.call('ZCARD', KEYS[1])
  local count = tonumber(ARGV[3])
  local limit = tonumber(ARGV[4])
  local now = tonumber(ARGV[2])
  local token = ARGV[5]

  if token == nil or token == '' then
    if current + count <= limit then
      -- The queue binds newcomers too, or a fresh acquire would take the slot a parked
      -- waiter has been queueing for; the reaping above keeps a gone head from wedging them.
      local freshQueueKey = KEYS[1] .. ':queue'
      local aheadOfUs = headAfterReaping(freshQueueKey, freshQueueKey .. ':blocked', '', now)
      if aheadOfUs ~= nil then
        return {${RETRY_POLL_MS}, current}
      end

      for i = 1, count do
        redis.call('ZADD', KEYS[1], now, now .. ':' .. i .. ':' .. math.random(1000000))
      end
      redis.call('PEXPIRE', KEYS[1], 60000)
      return {0, current}
    end

    local oldest = redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')
    if #oldest >= 2 then
      local oldestScore = tonumber(oldest[2])
      return {oldestScore + 60000 - now, current}
    end

    return {1000, current}
  end

  local queueKey = KEYS[1] .. ':queue'
  local blockedKey = queueKey .. ':blocked'
  local queueTtl = tonumber(ARGV[6])
  local head = headAfterReaping(queueKey, blockedKey, token, now)

  -- This poll is the head's proof of life, whatever it is about to be told.
  if head == token then
    redis.call('ZREM', blockedKey, token)
  end

  local atHead = head == nil or head == token
  local hasRoom = current + count <= limit

  if atHead and hasRoom then
    for i = 1, count do
      redis.call('ZADD', KEYS[1], now, now .. ':' .. i .. ':' .. math.random(1000000))
    end
    redis.call('PEXPIRE', KEYS[1], 60000)
    redis.call('ZREM', queueKey, token)
    return {0, current, redis.call('ZCARD', queueKey)}
  end

  redis.call('ZADD', queueKey, 'NX', now, token)
  redis.call('PEXPIRE', queueKey, queueTtl)
  redis.call('PEXPIRE', blockedKey, queueTtl)
  local depth = redis.call('ZCARD', queueKey)

  -- Refused by the waiter ahead alone: what unblocks this is that waiter's next poll,
  -- not a window slot, so the oldest-entry expiry below would overstate the wait by a minute.
  if hasRoom then
    return {${RETRY_POLL_MS}, current, depth}
  end

  local queuedOldest = redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')
  if #queuedOldest >= 2 then
    return {tonumber(queuedOldest[2]) + 60000 - now, current, depth}
  end

  return {1000, current, depth}
`;

const PRIORITY_ACQUIRE_SCRIPT = `
  redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', ARGV[1])
  local current = redis.call('ZCARD', KEYS[1])
  local count = tonumber(ARGV[3])
  local limit = tonumber(ARGV[4])
  local now = tonumber(ARGV[2])

  if current + count <= limit then
    for i = 1, count do
      redis.call('ZADD', KEYS[1], now, now .. ':' .. i .. ':' .. math.random(1000000))
    end
    redis.call('PEXPIRE', KEYS[1], 60000)
    return {0, current}
  end

  local oldest = redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')
  if #oldest >= 2 then
    return {tonumber(oldest[2]) + 60000 - now, current}
  end

  return {1000, current}
`;

/* KEYS[1] = sorted set key, ARGV[1] = waiter token. */
const LEAVE_QUEUE_SCRIPT = `
  redis.call('ZREM', KEYS[1] .. ':queue', ARGV[1])
  redis.call('ZREM', KEYS[1] .. ':queue:blocked', ARGV[1])
  return 1
`;

interface AcquireDecision {
  occupancy: number;
  queueDepth?: number;
  waitTimeMs: number;
}

const parseAcquireDecision = (raw: unknown): AcquireDecision => {
  if (!Array.isArray(raw) || raw.length < ACQUIRE_RESULT_LENGTH) {
    throw new Error("Rate limiter acquire script returned an unexpected result shape");
  }
  const decision: AcquireDecision = { occupancy: Number(raw[1]), waitTimeMs: Number(raw[0]) };
  if (raw.length > ACQUIRE_RESULT_LENGTH) {
    decision.queueDepth = Number(raw[QUEUE_DEPTH_INDEX]);
  }
  return decision;
};

const sleep = (delayMs: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, delayMs);
  });

/* Parked on the shared window, ahead of the request the permit would authorize. */
const waitForRetry = (delayMs: number, signal?: AbortSignal): Promise<void> => {
  if (!signal) {
    return sleep(delayMs);
  }
  /*
   * No park flag on an already-consumed deadline: it may have been eaten by a provider call
   * that takes no signal, and stamping it would exempt that from ingest backoff.
   */
  if (signal.aborted) {
    return Promise.reject(signal.reason);
  }
  return new Promise((resolve, reject) => {
    const timeoutSignal = AbortSignal.timeout(delayMs);
    const onAbort = (): void => {
      flagPacingParkAbortReason(signal.reason);
      reject(signal.reason);
    };
    const onTimeout = (): void => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    };
    signal.addEventListener("abort", onAbort, { once: true });
    timeoutSignal.addEventListener("abort", onTimeout, { once: true });
  });
};

const resolveAcquireScript = (priority: boolean): string => {
  if (priority) {
    return PRIORITY_ACQUIRE_SCRIPT;
  }
  return ACQUIRE_SCRIPT;
};

const createRedisRateLimiter = (
  redis: RedisScriptClient,
  key: string,
  config: RedisRateLimiterConfig,
): RedisRateLimiter => {
  const { priority = false, requestsPerMinute } = config;
  const script = resolveAcquireScript(priority);

  const acquire = async (count: number, signal?: AbortSignal): Promise<void> => {
    widelog.count("ratelimit.acquire_count", 1);
    const startedAt = performance.now();
    let parked = false;
    let waiterToken = "";
    let joinedQueue = false;
    let granted = false;
    try {
      while (true) {
        signal?.throwIfAborted();
        const now = Date.now();
        const windowStart = now - MS_PER_MINUTE;
        const scriptArguments = [
          key,
          String(windowStart),
          String(now),
          String(count),
          String(requestsPerMinute),
        ];
        if (waiterToken !== "") {
          scriptArguments.push(waiterToken, String(QUEUE_ENTRY_TTL_MS));
          /*
           * Marked before the call, not after: a lost reply still leaves the entry recorded
           * server-side, and only the departure eval can clear it off the head.
           */
          joinedQueue = true;
        }

        const { occupancy, queueDepth, waitTimeMs } = parseAcquireDecision(
          await measureRedisCommand(() => redis.eval(script, 1, ...scriptArguments)),
        );
        widelog.max("ratelimit.window_occupancy_max", occupancy);
        if (typeof queueDepth === "number") {
          widelog.max("ratelimit.queue_depth_max", queueDepth);
        }

        if (waitTimeMs <= 0) {
          granted = true;
          return;
        }

        widelog.count("ratelimit.throttled_count", 1);
        if (!parked) {
          parked = true;
          /* Only a parked acquire names its key: an unthrottled one waited on nothing. */
          widelog.set("wait.rate_limiter_key", key);
          if (!priority) {
            waiterToken = crypto.randomUUID();
          }
        }

        const sleepMs = Math.max(RETRY_POLL_MS, Math.min(waitTimeMs, QUEUE_POLL_CEILING_MS));
        await waitForRetry(sleepMs, signal);
      }
    } finally {
      if (joinedQueue && !granted) {
        await redis
          .eval(LEAVE_QUEUE_SCRIPT, 1, key, waiterToken)
          .catch(() => null);
      }
      recordSegment("wait.rate_limiter_ms", performance.now() - startedAt);
    }
  };

  return { acquire };
};

type GoogleRateLimitLane = "ingest" | "push";

const GOOGLE_LANE_REQUESTS_PER_MINUTE: Record<GoogleRateLimitLane, number> = {
  ingest: GOOGLE_REQUESTS_PER_MINUTE,
  push: GOOGLE_PUSH_REQUESTS_PER_MINUTE,
};

/*
 * One key for both lanes: Google's quota is per user however it is spent, so separate keys
 * would let the two jobs together sail past the real limit.
 */
const createGoogleUserRateLimiter = (
  redis: RedisScriptClient,
  userId: string,
  lane: GoogleRateLimitLane,
): RedisRateLimiter => createRedisRateLimiter(
  redis,
  `ratelimit:${userId}:google`,
  { requestsPerMinute: GOOGLE_LANE_REQUESTS_PER_MINUTE[lane] },
);

const GOOGLE_PROJECT_RATE_LIMIT_KEY = "ratelimit:google:project";
const GOOGLE_BACKGROUND_SHARE_OF_PROJECT = 0.9;
const GOOGLE_INTERACTIVE_MAX_WAIT_MS = 5000;

class GoogleProjectBudgetExhaustedError extends Error {
  constructor() {
    super("Google Calendar's request quota for Keeper.sh is used up for this minute. Try again shortly.");
    this.name = "GoogleProjectBudgetExhaustedError";
  }
}

const resolveGoogleProjectRequestsPerMinute = (configured?: number): number | null => {
  if (configured === 0) {
    return null;
  }
  if (typeof configured === "number" && Number.isFinite(configured) && configured > 0) {
    return configured;
  }
  return GOOGLE_PROJECT_REQUESTS_PER_MINUTE;
};

const withGoogleProjectBudget = (
  redis: RedisScriptClient,
  userLimiter: RedisRateLimiter,
  configuredRequestsPerMinute?: number,
): RedisRateLimiter => {
  const requestsPerMinute = resolveGoogleProjectRequestsPerMinute(configuredRequestsPerMinute);
  if (requestsPerMinute === null) {
    return userLimiter;
  }
  const projectLimiter = createRedisRateLimiter(redis, GOOGLE_PROJECT_RATE_LIMIT_KEY, {
    requestsPerMinute: Math.max(1, Math.floor(requestsPerMinute * GOOGLE_BACKGROUND_SHARE_OF_PROJECT)),
  });
  return {
    acquire: async (count, signal) => {
      await userLimiter.acquire(count, signal);
      await projectLimiter.acquire(count, signal);
    },
  };
};

const combineSignals = (deadline: AbortSignal, signal?: AbortSignal): AbortSignal => {
  if (!signal) {
    return deadline;
  }
  return AbortSignal.any([signal, deadline]);
};

interface GoogleInteractiveRateLimiterOptions {
  maxWaitMs?: number;
}

const createGoogleInteractiveRateLimiter = (
  redis: RedisScriptClient,
  configuredRequestsPerMinute?: number,
  options?: GoogleInteractiveRateLimiterOptions,
): RedisRateLimiter | null => {
  const requestsPerMinute = resolveGoogleProjectRequestsPerMinute(configuredRequestsPerMinute);
  if (requestsPerMinute === null) {
    return null;
  }
  const projectLimiter = createRedisRateLimiter(redis, GOOGLE_PROJECT_RATE_LIMIT_KEY, {
    priority: true,
    requestsPerMinute,
  });
  return {
    acquire: async (count, signal) => {
      const deadline = AbortSignal.timeout(options?.maxWaitMs ?? GOOGLE_INTERACTIVE_MAX_WAIT_MS);
      try {
        await projectLimiter.acquire(count, combineSignals(deadline, signal));
      } catch (error) {
        if (deadline.aborted && !signal?.aborted) {
          throw new GoogleProjectBudgetExhaustedError();
        }
        throw error;
      }
    },
  };
};

const CALDAV_ACCOUNT_REQUESTS_PER_MINUTE = 240;

const toCalDAVAccountRateLimitKey = (accountId: string): string => `ratelimit:caldav-account:${accountId}`;

const createCalDAVAccountRateLimiter = (
  redis: RedisScriptClient,
  accountId: string,
  requestsPerMinute: number = CALDAV_ACCOUNT_REQUESTS_PER_MINUTE,
): RedisRateLimiter => createRedisRateLimiter(
  redis,
  toCalDAVAccountRateLimitKey(accountId),
  { requestsPerMinute },
);

const HOST_REQUESTS_PER_MINUTE = 600;

interface HostRateLimiterOptions {
  requestsPerMinute?: number;
}

const createHostRateLimiter = (
  redis: RedisScriptClient,
  host: string,
  options?: HostRateLimiterOptions,
): RedisRateLimiter => createRedisRateLimiter(
  redis,
  `ratelimit:host:${host}`,
  { requestsPerMinute: options?.requestsPerMinute ?? HOST_REQUESTS_PER_MINUTE },
);

/*
 * Graph allows four concurrent requests per app and mailbox, counting each sub-request of
 * a JSON batch on its own (https://learn.microsoft.com/graph/throttling-limits#outlook-service-limits,
 * https://learn.microsoft.com/graph/throttling#throttling-and-batching). Import and
 * destination writes share this one budget, kept one under the ceiling.
 */
const OUTLOOK_ACCOUNT_CONCURRENCY = 3;
const OUTLOOK_LEASE_MARGIN_MS = 30_000;
const OUTLOOK_LEASE_TTL_MS = PROVIDER_INGEST_REQUEST_TIMEOUT_MS + OUTLOOK_LEASE_MARGIN_MS;

interface OutlookAccountSemaphore {
  acquireLease(signal?: AbortSignal): Promise<SemaphoreLease>;
  release(lease: SemaphoreLease): Promise<void>;
  tryAcquireLease(): Promise<SemaphoreLease | null>;
}

const createOutlookAccountSemaphore = (
  redis: RedisLeaseClient,
  accountId: string,
): OutlookAccountSemaphore => {
  const semaphore = createLeasedSemaphore(redis, {
    capacity: OUTLOOK_ACCOUNT_CONCURRENCY,
    ttlMs: OUTLOOK_LEASE_TTL_MS,
  });
  const key = `outlook:account:${accountId}`;

  return {
    acquireLease: (signal?: AbortSignal) => semaphore.acquireLease(key, signal),
    release: (lease: SemaphoreLease) => semaphore.release(lease),
    tryAcquireLease: () => semaphore.tryAcquireLease(key),
  };
};

interface AccountGateWaiter {
  resolve: () => void;
  settled: boolean;
}

interface AccountGate {
  active: number;
  waiters: AccountGateWaiter[];
}

const outlookAccountGates = new Map<string, AccountGate>();

const resolveAccountGate = (accountId: string): AccountGate => {
  const existing = outlookAccountGates.get(accountId);
  if (existing) {
    return existing;
  }
  const gate: AccountGate = { active: 0, waiters: [] };
  outlookAccountGates.set(accountId, gate);
  return gate;
};

const enterAccountGate = (accountId: string, signal?: AbortSignal): Promise<void> => {
  const gate = resolveAccountGate(accountId);
  if (gate.active < OUTLOOK_ACCOUNT_CONCURRENCY) {
    gate.active += 1;
    return Promise.resolve();
  }
  if (signal?.aborted) {
    return Promise.reject(signal.reason);
  }
  return new Promise<void>((resolve, reject) => {
    const waiter: AccountGateWaiter = { resolve, settled: false };
    gate.waiters.push(waiter);
    signal?.addEventListener("abort", () => {
      if (waiter.settled) {
        return;
      }
      waiter.settled = true;
      flagPacingParkAbortReason(signal.reason);
      reject(signal.reason);
    }, { once: true });
  });
};

const tryEnterAccountGate = (accountId: string): boolean => {
  const gate = resolveAccountGate(accountId);
  if (gate.active >= OUTLOOK_ACCOUNT_CONCURRENCY || gate.waiters.length > 0) {
    return false;
  }
  gate.active += 1;
  return true;
};

const leaveAccountGate = (accountId: string): void => {
  const gate = resolveAccountGate(accountId);
  while (gate.waiters.length > 0) {
    const waiter = gate.waiters.shift();
    if (waiter && !waiter.settled) {
      waiter.settled = true;
      waiter.resolve();
      return;
    }
  }
  gate.active -= 1;
  if (gate.active <= 0 && gate.waiters.length === 0) {
    outlookAccountGates.delete(accountId);
  }
};

const createOutlookRequestLimiter = (
  semaphore: OutlookAccountSemaphore,
  accountId: string,
): RedisRateLimiter => {
  const toPermit = (lease: SemaphoreLease): RateLimiterPermit => {
    let released = false;
    const release = async (): Promise<void> => {
      if (released) {
        return;
      }
      released = true;
      leaveAccountGate(accountId);
      await semaphore.release(lease).catch((error: unknown) => {
        widelog.errorFields(error, { retriable: true, slug: "outlook-lease-release-failed" });
      });
    };
    return { release };
  };

  const takePermit = async (signal?: AbortSignal): Promise<RateLimiterPermit> => {
    await enterAccountGate(accountId, signal);
    const lease = await semaphore.acquireLease(signal).catch((error: unknown) => {
      leaveAccountGate(accountId);
      throw error;
    });
    return toPermit(lease);
  };

  const tryAcquirePermit = async (): Promise<RateLimiterPermit | null> => {
    if (!tryEnterAccountGate(accountId)) {
      return null;
    }
    const lease = await semaphore.tryAcquireLease().catch((error: unknown) => {
      leaveAccountGate(accountId);
      throw error;
    });
    if (lease === null) {
      leaveAccountGate(accountId);
      return null;
    }
    return toPermit(lease);
  };

  const acquirePermit = (signal?: AbortSignal): Promise<RateLimiterPermit> =>
    measureSegment("wait.rate_limiter_ms", () => takePermit(signal));

  const acquire = async (_count: number, signal?: AbortSignal): Promise<void> => {
    await acquirePermit(signal);
  };

  return { acquire, acquirePermit, tryAcquirePermit };
};

const createOutlookAccountRequestLimiter = (
  redis: RedisLeaseClient,
  accountId: string,
): RedisRateLimiter =>
  createOutlookRequestLimiter(createOutlookAccountSemaphore(redis, accountId), accountId);

export {
  createGoogleUserRateLimiter,
  CALDAV_ACCOUNT_REQUESTS_PER_MINUTE,
  FASTMAIL_ACCOUNT_REQUESTS_PER_MINUTE,
  ICLOUD_ACCOUNT_REQUESTS_PER_MINUTE,
  createCalDAVAccountRateLimiter,
  toCalDAVAccountRateLimitKey,
  createHostRateLimiter,
  createOutlookAccountRequestLimiter,
  createOutlookAccountSemaphore,
  createOutlookRequestLimiter,
  createRedisRateLimiter,
  createGoogleInteractiveRateLimiter,
  GoogleProjectBudgetExhaustedError,
  resolveGoogleProjectRequestsPerMinute,
  withGoogleProjectBudget,
};
export type {
  GoogleRateLimitLane,
  HostRateLimiterOptions,
  OutlookAccountSemaphore,
  RateLimiterPermit,
  RedisRateLimiter,
  RedisRateLimiterConfig,
  RedisScriptClient,
};
