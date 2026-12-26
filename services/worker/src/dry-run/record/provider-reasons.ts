const keeperReasons = [
  "account_cooling_down",
  "conflict_foreign_uid",
  "conflict_object_missing",
  "conflict_rewrite_failed",
  "conflict_without_etag",
] as const;

const calDAVPreconditions = [
  "allowed-attendee-scheduling-object-change",
  "allowed-organizer-scheduling-object-change",
  "calendar-collection-location-ok",
  "cannot-modify-protected-property",
  "lock-token-matches-request-uri",
  "lock-token-submitted",
  "max-attendees-per-instance",
  "max-date-time",
  "max-instances",
  "max-resource-size",
  "min-date-time",
  "need-privileges",
  "no-conflicting-lock",
  "no-uid-conflict",
  "number-of-matches-within-limits",
  "quota-not-exceeded",
  "same-organizer-in-all-components",
  "sufficient-disk-space",
  "supported-calendar-component",
  "supported-calendar-data",
  "unique-scheduling-object-resource",
  "valid-calendar-data",
  "valid-calendar-object-resource",
  "valid-sync-token",
  "valid-timezone",
] as const;

const googleReasons = [
  "backendError",
  "calendarLimitExceeded",
  "conditionNotMet",
  "deleted",
  "duplicate",
  "forbidden",
  "forbiddenForNonOrganizer",
  "insufficientPermissions",
  "invalid",
  "notFound",
  "quotaExceeded",
  "rateLimitExceeded",
  "requiredAccessLevel",
  "timeRangeEmpty",
  "userRateLimitExceeded",
] as const;

const providerReasons: ReadonlySet<string> = new Set([
  ...keeperReasons,
  ...calDAVPreconditions,
  ...googleReasons,
]);

export { providerReasons };
