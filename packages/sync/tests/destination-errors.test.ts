import { describe, expect, it } from "vitest";
import { ProviderThrottledError, RecurrenceMaterializationLimitError, RequestTimeoutError } from "@keeper.sh/calendar";
import { GoogleCalendarApiError } from "@keeper.sh/calendar/google";
import {
  hasNoSuccessfulOperations,
  isBackoffEligibleError,
  resolveDestinationAttemptVerdict,
  resolveThrownDestinationVerdict,
} from "../src/destination-errors";

const result = (overrides: Partial<Parameters<typeof hasNoSuccessfulOperations>[0]> = {}) => ({
  added: 0,
  addFailed: 0,
  conflictsResolved: 0,
  removed: 0,
  removeFailed: 0,
  writeAccessDenied: false,
  ...overrides,
});

const WRITER_ACCESS_BODY = JSON.stringify({
  error: {
    code: 403,
    errors: [{ reason: "requiredAccessLevel" }],
    message: "You need to have writer access to this calendar.",
  },
});

const QUOTA_EXCEEDED_BODY = JSON.stringify({
  error: {
    code: 403,
    errors: [{ domain: "usageLimits", reason: "quotaExceeded" }],
    message: "Calendar usage limits exceeded.",
  },
});

const RATE_LIMIT_BODY = JSON.stringify({
  error: { code: 403, errors: [{ reason: "rateLimitExceeded" }], message: "Rate Limit Exceeded" },
});

describe("isBackoffEligibleError", () => {
  it("matches invalid credentials", () => {
    expect(isBackoffEligibleError(new Error("Invalid credentials"))).toBe(true);
  });

  it("matches 404 not found from collection query", () => {
    const message = "Collection query failed: 404 Not Found. Raw response: The requested resource could not be found.";
    expect(isBackoffEligibleError(new Error(message))).toBe(true);
  });

  it("matches cannot find homeUrl", () => {
    expect(isBackoffEligibleError(new Error("cannot find homeUrl"))).toBe(true);
  });

  it("backs off only the destination poisoned by an over-budget recurrence", () => {
    const error = new RecurrenceMaterializationLimitError({
      calendarId: "source-calendar-id",
      eventId: "event-state-id",
      sourceEventUid: "pathological-series",
    }, 10_000);

    expect(isBackoffEligibleError(error)).toBe(true);
  });

  it("backs off a destination whose provider request timed out", () => {
    expect(isBackoffEligibleError(new RequestTimeoutError(30_000))).toBe(true);
  });

  it("does not back off a calendar that refuses writes for missing writer access", () => {
    expect(isBackoffEligibleError(new GoogleCalendarApiError(403, WRITER_ACCESS_BODY))).toBe(false);
  });

  it("does not back off a Google rate limit answered as 403", () => {
    expect(isBackoffEligibleError(new GoogleCalendarApiError(403, RATE_LIMIT_BODY))).toBe(false);
  });

  it("does not match transient 500 errors", () => {
    const message = "Collection query failed: 500 Internal Server Error. Raw response: <html>500</html>";
    expect(isBackoffEligibleError(new Error(message))).toBe(false);
  });

  it("does not match JSON parse errors", () => {
    expect(isBackoffEligibleError(new SyntaxError("Failed to parse JSON"))).toBe(false);
  });

  it("does not match unknown errors", () => {
    expect(isBackoffEligibleError(new Error("something unexpected"))).toBe(false);
  });

  it("handles non-Error values", () => {
    expect(isBackoffEligibleError("Invalid credentials")).toBe(true);
    expect(isBackoffEligibleError("random string")).toBe(false);
  });
});

describe("hasNoSuccessfulOperations", () => {
  it("reports a sync whose every delete failed", () => {
    expect(hasNoSuccessfulOperations(result({ removeFailed: 18 }))).toBe(true);
  });

  it("reports a sync whose every add failed", () => {
    expect(hasNoSuccessfulOperations(result({ addFailed: 4 }))).toBe(true);
  });

  it("does not report a sync that had nothing to do", () => {
    expect(hasNoSuccessfulOperations(result())).toBe(false);
  });

  it("does not report a sync that removed something alongside failures", () => {
    expect(hasNoSuccessfulOperations(result({ removeFailed: 17, removed: 1 }))).toBe(false);
  });

  it("does not report a sync that added something alongside failures", () => {
    expect(hasNoSuccessfulOperations(result({ addFailed: 3, added: 2 }))).toBe(false);
  });

  it("treats a resolved conflict as progress", () => {
    expect(hasNoSuccessfulOperations(result({ addFailed: 1, conflictsResolved: 1 }))).toBe(false);
  });
});

describe("resolveDestinationAttemptVerdict", () => {
  it("fails a run whose every operation failed", () => {
    expect(resolveDestinationAttemptVerdict(result({ addFailed: 3 }), false)).toBe("failed");
  });

  it("succeeds a run that made progress alongside failures", () => {
    expect(resolveDestinationAttemptVerdict(result({ added: 1, addFailed: 3 }), false))
      .toBe("succeeded");
  });

  it("fails a run that made only token progress against a burst of failures", () => {
    expect(resolveDestinationAttemptVerdict(result({ added: 1, addFailed: 149 }), false)).toBe("failed");
  });

  it("fails a mostly failing run at the configured failure share", () => {
    expect(resolveDestinationAttemptVerdict(result({ added: 1, addFailed: 3 }), false, 0.75)).toBe("failed");
    expect(resolveDestinationAttemptVerdict(result({ added: 2, addFailed: 3 }), false, 0.75)).toBe("succeeded");
  });

  it("does not take write access away when some writes in a mostly failing run landed", () => {
    expect(resolveDestinationAttemptVerdict(
      result({ added: 1, addFailed: 99, writeAccessDenied: true }),
      false,
    )).toBe("failed");
  });

  it("succeeds a run that found the destination already in sync", () => {
    expect(resolveDestinationAttemptVerdict(result(), false)).toBe("succeeded");
  });

  it("is inconclusive when supersession stopped the run before any operation", () => {
    expect(resolveDestinationAttemptVerdict(result(), true)).toBe("inconclusive");
  });

  it("still fails a superseded run that attempted operations and failed all of them", () => {
    expect(resolveDestinationAttemptVerdict(result({ removeFailed: 2 }), true)).toBe("failed");
  });

  it("still succeeds a superseded run that pushed something before being cut short", () => {
    expect(resolveDestinationAttemptVerdict(result({ added: 2 }), true)).toBe("succeeded");
  });

  it("finds the calendar not writable when every write was refused for missing writer access", () => {
    expect(resolveDestinationAttemptVerdict(result({ addFailed: 3, writeAccessDenied: true }), false))
      .toBe("not_writable");
  });

  it("succeeds a run that wrote something even though one write was refused for missing writer access", () => {
    expect(resolveDestinationAttemptVerdict(
      result({ added: 1, addFailed: 1, writeAccessDenied: true }),
      false,
    )).toBe("succeeded");
  });
});

describe("a superseded run that saved nothing", () => {
  it("fails when its replacements were deleted but every re-add was refused", () => {
    expect(resolveDestinationAttemptVerdict(
      result({ addFailed: 100, removed: 100, savedOperations: 0 }),
      true,
    )).toBe("failed");
  });

  it("is inconclusive when nothing failed", () => {
    expect(resolveDestinationAttemptVerdict(result({ removed: 50, savedOperations: 0 }), true))
      .toBe("inconclusive");
  });

  it("is inconclusive when the provider only throttled it", () => {
    expect(resolveDestinationAttemptVerdict(
      result({ addFailed: 50, removed: 50, savedOperations: 0, throttled: 50 }),
      true,
    )).toBe("inconclusive");
  });
});

describe("an exhausted provider quota", () => {
  it("outranks operations that landed before it ran out", () => {
    expect(resolveDestinationAttemptVerdict(
      result({ added: 100, addFailed: 1, quotaExceeded: true, savedOperations: 100 }),
      false,
    )).toBe("quota_exceeded");
  });

  it("is recognised when Google refuses a whole request", () => {
    expect(resolveThrownDestinationVerdict(new GoogleCalendarApiError(403, QUOTA_EXCEEDED_BODY)))
      .toBe("quota_exceeded");
  });
});

describe("resolveThrownDestinationVerdict", () => {
  it("finds the calendar not writable when Google refuses a write for missing writer access", () => {
    expect(resolveThrownDestinationVerdict(new GoogleCalendarApiError(403, WRITER_ACCESS_BODY)))
      .toBe("not_writable");
  });

  it("fails a push that timed out", () => {
    expect(resolveThrownDestinationVerdict(new RequestTimeoutError(30_000))).toBe("failed");
  });

  it("is inconclusive about a Google rate limit answered as 403", () => {
    expect(resolveThrownDestinationVerdict(new GoogleCalendarApiError(403, RATE_LIMIT_BODY)))
      .toBe("inconclusive");
  });
});

describe("throttled destination operations", () => {
  it("does not back off a destination whose every write was throttled", () => {
    expect(resolveDestinationAttemptVerdict(result({ addFailed: 30, throttled: 30 }), false))
      .toBe("inconclusive");
  });

  it("judges only the operations the destination answered", () => {
    expect(resolveDestinationAttemptVerdict(result({ added: 10, addFailed: 20, throttled: 20 }), false))
      .toBe("succeeded");
    expect(resolveDestinationAttemptVerdict(result({ addFailed: 30, throttled: 10 }), false))
      .toBe("failed");
  });

  it("does not back off when a whole run is cut short by a throttle", () => {
    expect(resolveThrownDestinationVerdict(new ProviderThrottledError(429, 5000, "MailboxConcurrency")))
      .toBe("inconclusive");
  });
});
