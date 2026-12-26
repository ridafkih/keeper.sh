# sync-kit learnings ledger

One file, one ledger per package. `@keeper.sh/sync-protocol` is first (entries 1–60); the
`@keeper.sh/sync-ical` ledger follows it (entries `ICAL-I1`–`ICAL-I60`). Sibling packages append their own
section rather than renumbering anyone.

## sync-protocol

Every lesson mined from `packages/calendar`, `packages/sync` and their git history, mapped to the design
element in `@keeper.sh/sync-protocol` that honours it — or marked NOT APPLICABLE with the reason.

Entries 1–33 come from the existing code and its commit history. Entries 34–43 come from provider and RFC
research. Entries 44–49 are the explicit not-applicable set. Entries 50–55 are lessons that belong to
sibling sync-kit packages, recorded here so their absence from the protocol reads as a decision.
Entries 56–60 were added after adversarial review found them missing; 60 is not applicable.

Every **Proved by** citation names a file under `packages/sync-kit/protocol/tests` and the exact test name
inside it, so the ledger can be walked against the suite mechanically.

---

## Adopted

### 1. An empty listing must never mean "the calendar is empty"

**Lesson.** A body that never opened a VCALENDAR, a CalDAV collection where every resource failed to parse,
and a failed HTTP fetch all parsed to zero events, and the snapshot diff read zero events as "delete
everything the user has".
**Learned from.** `packages/calendar/src/ics/utils/parse-ics-calendar.ts`,
`providers/caldav/shared/ics.ts`, `ics/utils/fetch-adapter.ts`; commit `0184ea19` *fix(ics): don't wipe
existing events when remote fetch fails (#383)*; test *"propagates fetch errors instead of returning empty
events"*.
**Honoured by.** `ChangeListing` is a four-member discriminated union. Only `snapshot` carries a
`CoverageWindow`, and only a `snapshot` may be passed to `DeriveSnapshotRemovals`. `partial` and
`cursorLost` declare `coverage?: never` and `removals?: never`, so an unproven read is structurally
incapable of producing a deletion. A read that fails entirely is `Result.ok === false`, never an empty
listing. **Proved by.** `deletion.test-d.ts :: DeriveSnapshotRemovals rejects a partial listing`; `deletion.test-d.ts :: DeriveSnapshotRemovals rejects a cursorLost listing`; `change-listing.test-d.ts :: a partial listing can never carry removals`.

### 2. Deletion authority differs between snapshot and delta sources

**Lesson.** A delta feed reports only changes, so absence means "unchanged"; a snapshot feed re-reports its
whole coverage, so absence means "gone". Carried as an `isDeltaSync` boolean through every diff.
**Learned from.** `core/source/event-diff.ts` (`buildSourceEventStateIdsToRemove`),
`core/sync-engine/ingest.ts` (`getNonRecurringStoredEventIdsOutsideWindow`).
**Honoured by.** The distinction is the `kind` discriminant, not a flag. `delta` carries `removals` and has
no function that accepts it together with `KnownEvents`; `snapshot` carries `coverage` and derives absence
only within it. **Proved by.** `deletion.test-d.ts :: a delta listing cannot express delete-everything-not-listed`; `deletion.test-d.ts :: an outOfScope removal never drives a deletion`.

### 3. A deletion may only be inferred inside a proven coverage window

**Lesson.** Coverage is re-read under lock and only ever narrowed mid-run; a destination with no mapped
sources gets no window at all, or a freshly imported calendar deletes every Keeper-tagged event another row
put there.
**Learned from.** `packages/sync/src/sync-user.ts:218-224, 777-792`; `coverage` on `FetchEventsResult`.
**Honoured by.** `CoverageWindow` is a required, distinctly-shaped field
(`{ covered, calendar }` — deliberately not the same shape as the requested `TimeWindow`)
on `snapshot` and `delta`, absent from `partial` and `cursorLost`. `DeriveSnapshotRemovals` takes **no**
coverage argument at all: the only window in scope is `listing.coverage`, so a caller cannot hand it a
window wider than the one the provider proved. The membership predicate arrives as an argument
(`WindowMembership`, entry 17) rather than being re-implemented per call site. What the types cannot state
is that `listing.scope.calendar`, `listing.coverage.calendar` and `known.calendar` name one calendar —
two values of one type are indistinguishable to the compiler — so that agreement is a named runtime
obligation, `ProviderConformanceSuite.deletionInputsShareOneCalendar`. **Proved by.** `change-listing.test-d.ts :: a snapshot listing cannot omit its coverage window`; `change-listing.test-d.ts :: a requested window is not a proven coverage window`; `deletion.test-d.ts :: the only coverage window a snapshot removal can use is the one the listing proved`.

### 4. An unrepresentable event must be WITHHELD, not filtered out

**Lesson.** Filtering an unparseable VEVENT out of the feed made the diff treat it as absent and delete the
stored state the user still has. Same for a recurrence series over the occurrence budget.
**Learned from.** `ics/utils/fetch-adapter.ts:394-399`, `core/sync-engine/ingest.ts:323-327`,
`core/sync/operations.ts:567-573`; tests `ics-floating-date-telemetry` *"never deletes the stored row of the
event it withholds"*.
**Honoured by.** Every `ChangeListing` variant that carries events carries a required
`withheld: readonly WithheldEvent[]`, and `DeriveSnapshotRemovals` reads its input's `withheld` as present
ids. `cursorLost` declares `withheld?: never` for the same reason it declares `events?: never` — it
observed nothing, so it withheld nothing. Withholding is cheaper to write than filtering. A withheld event
is identified by its UID **or** by the provider's own id: `WithheldIdentity` is a union, so a publisher
that stripped one of the two before deleting still has a legal shape (entry 58) and never has to be
dropped silently. **Proved by.** `deletion.test-d.ts :: withheld ids are part of the deletion-inference input`; `diagnostics.test-d.ts :: a publisher that stripped the UID before deleting still has a withheld shape`.

### 5. One bad event must not stall the whole feed

**Lesson.** A single VEVENT with an hour-based all-day DURATION, a negative DURATION, a THISANDFUTURE
override, `tzone://Microsoft/Custom` or a malformed dateTime threw out of the fetch; nothing was applied,
the delta token never advanced, and the source never converged.
**Learned from.** commit `fdd9ba62` (#634); commit `43292a9f` (#606);
`tests/ics/utils/ics-malformed-vevent-telemetry.test.ts`.
**Honoured by.** Per-event failure is `WithheldEvent` inside a *successful* listing. `ProviderFailure` is
reserved for whole-listing failures. Adapters return `Result`, never throw. **Proved by.** `provider-shape.test-d.ts :: no awaiting method returns a bare value; every one returns a Result`; `provider-failure.test-d.ts :: normalization can refuse an event without throwing or mislabelling it`.

### 6. Every discard needs a counter

**Lesson.** Ingest silently deleted rows with zero telemetry: CalDAV hardcoded `unrepresentable: 0`, ICS
reported nothing, and Keeper's own mirrors were folded into `unrepresentable` so the counter was
permanently non-zero on mirrored calendars.
**Learned from.** commit `fdd9ba62` (#634); `DiscardedSourceEventCounts` in `core/sync-engine/ingest.ts`.
**Honoured by.** `ListingDiagnostics` is a required field on all four listing kinds, with `withheld`,
`selfAuthored` and `unrepresentable` as *separate* `BoundedSample` fields. Required, so every adapter
author must answer the question. **Proved by.** `diagnostics.test-d.ts :: the counters are required, not optional`; `diagnostics.test-d.ts :: selfAuthored and unrepresentable are separate counters`.

### 7. Self-authored events must be recognised at the source read

**Lesson.** Keeper tags its own mirrors (UID suffix, PRODID); without filtering them the mirror is
re-ingested as a source event and echoed around the loop.
**Learned from.** `core/events/identity.ts` (`isKeeperEvent`, `KEEPER_EVENT_SUFFIX`); `selfAuthoredCount`
in all four fetch adapters; `RemoteEvent.isKeeperEvent`.
**Honoured by.** `RemoteEvent` is a union over provenance: `ForeignEvent | OwnEvent | IndeterminateEvent`.
Only `ForeignEvent` is assignable to the write-intent builder type. `selfAuthored` is its own diagnostics
field. **Proved by.** `provenance.test-d.ts :: an OwnEvent is not assignable to a mirror write-intent builder`; `provenance.test-d.ts :: only a ForeignEvent is a mirror source`.

### 8. Echo must be three-state

**Lesson.** A successful push with no echo verdict counts as uncomparable; a zero divergence count that
silently meant "unchecked" hid a real drift class.
**Learned from.** `core/sync-engine/index.ts` (`tallyPushEcho`), `core/events/push-echo.ts`; tests
`push-echo-attribution`, `push-echo-length-attribution`.
**Honoured by.** `EchoVerdict = matched | diverged | notObserved`, required on `created`/`updated`
outcomes, never an optional boolean. **Proved by.** `write-outcome.test-d.ts :: echo is three-state and a boolean is not assignable`; `write-outcome.test-d.ts :: a created outcome must report what the echo showed`.

### 9. A conditional write needs a real precondition and a distinct conflict outcome

**Lesson.** `PushResult { success, remoteId, error }` was too weak; `conflictResolved` had to be bolted on
as a separate counter. CalDAV refuses to recreate an object with no ETag.
**Learned from.** `providers/caldav/destination/provider.ts:120-133`; `PushResult`/`DeleteResult` in
`core/types.ts`.
**Honoured by.** `precondition` is a required field on `update`, `delete` and `retire` intents, typed as
`ObservedPrecondition` (`matchesVersion | matchesFingerprint`) — `absent` is reachable only from `create`,
so "update it whether or not it changed" and "delete whatever is there" are both unspellable, not merely
discouraged. `WriteOutcome.conflict` and `ProviderFailure.conflict` carry the observed precondition, which
for the same reason cannot be `absent`. **Proved by.** `write-intent.test-d.ts :: an update WriteIntent without a precondition does not compile`; `write-intent.test-d.ts :: an update pinned to absent is not expressible`; `write-outcome.test-d.ts :: there is no outcome in which a mismatched precondition succeeded`.

### 10. A replayed create must be a typed no-op

**Lesson.** Mirrors are written under a deterministic UID so a retried push resolves to the same object;
CalDAV re-fetches `${uid}.ics` and returns early on a content-hash match.
**Learned from.** `core/events/identity.ts` (`generateDeterministicEventUid`);
`providers/caldav/destination/provider.ts:90-118`; tests *"re-reads an unchanged feed as no work at all"*.
**Honoured by.** `create` carries a required `idempotencyKey` and a `precondition` pinned to
`{ kind: "absent" }`. `WriteOutcome` has `alreadyExists` and `unchanged` members distinct from `created`.
**Proved by.** `write-intent.test-d.ts :: a create's precondition can only be absent`; `write-intent.test-d.ts :: a create without an idempotencyKey does not compile`.

### 11. Provider identifiers are not interchangeable

**Lesson.** Google's delete endpoint takes the event id, not the iCalUID; mappings that stored the UID cost
a second batch request per delete.
**Learned from.** `core/sync/operations.ts:482-488`; `RemoteEvent { uid, deleteId }`.
**Honoured by.** Every identity in the package is a tagged handle (`{ kind; value }`), not a string alias:
`RemoteEventId`, `DeleteHandle`, `EventUid`, `RemoteVersion`, `Fingerprint`, `IdempotencyKey`, and also
`AccountId`, `CalendarId`, `InstallationId`, `Instant`, `CalendarDate` and `ZoneId`. Delete/retire intents
take a `DeleteHandle`; update takes a `RemoteEventId`; `CalendarKey`'s three members cannot be permuted;
an `Instant` cannot land in a `CalendarDate` field (entry 44). `ProviderId` is the deliberate exception:
it is the literal domain (`"google"`, `"outlook"`) every generic in the package is parameterised over, and
tagging it would forbid `CalendarProvider<"google">`. `KnownEvents.ids` is a
`ReadonlyMap<string, RemoteEventId>` rather than a `ReadonlySet<string>`, so a set of UIDs — which would
match nothing in the listing and therefore delete everything — is not assignable. **Proved by.** `identifiers.test-d.ts :: a RemoteEventId and a DeleteHandle cannot be swapped`; `identifiers.test-d.ts :: an EventUid is not a RemoteEventId`; `identifiers.test-d.ts :: an AccountId is not a CalendarId, and the three parts of a key cannot be permuted`; `identifiers.test-d.ts :: an Instant is not a CalendarDate`.

### 12. A stale cursor forces a full resync and must clear the token

**Lesson.** Advancing a delta token over a dropped payload strands every event it named. Graph tombstones
can omit the deleted event type; a sparse id may name a series master while local state holds only
instances.
**Learned from.** `providers/outlook/source/utils/fetch-events.ts:382-388`;
`providers/google/source/utils/fetch-events.ts:149`; `ingest.ts` flushing `syncToken: null`.
**Honoured by.** `cursorLost` is its own listing kind carrying `events?: never`, `removals?: never`,
`cursor?: never`, `coverage?: never`. **Proved by.** `change-listing.test-d.ts :: a cursorLost listing carries no events, no removals, no cursor and no coverage`.

### 13. A stored-state parse failure must also force a full sync

**Lesson.** When stored rows fail to parse mid-delta the engine flushes the token; diffing against
partially-parsed local state computes bogus removals.
**Learned from.** `core/sync-engine/ingest.ts:298-304`, `core/source/stored-event-state.ts`.
**Honoured by.** `cursorLost` is constructible by the *consumer*, not only returned by the provider — it is
a plain object type with no provider-private fields, so the engine can synthesise it when its own state is
unusable.

### 14. Reconciliation identity must be canonical and complete

**Lesson.** The identity key stringifies recurrence rule, exception dates, duration, timezone,
availability, all-day flag and trimmed text with sorted structured values, because *"does not diff
equivalent recurrence payloads with different key order"* and *"adds and removes when timezone changes"*
were both production bugs.
**Learned from.** `core/source/event-diff.ts` (`buildSourceEventIdentityKey`); `ics/utils/diff-events.ts`;
`tests/ics/utils/diff-events.test.ts`.
**Honoured by.** `EditableContent` is a named sub-shape holding exactly the comparable fields, separate
from provider metadata, and `Fingerprint` is a tagged handle over it. Adding a field to `EditableContent`
is the single edit; nothing else compares events structurally.

### 15. Normalization runs before reconciliation, never in the serializer

**Lesson.** Otherwise the mapping, the content hash and the bytes on the server disagree and the
destination is replaced on every run forever. The rule survives today only as a JSDoc comment on the
provider interface.
**Learned from.** `core/sync-engine/types.ts:9-11`; `providers/google/destination/normalize-event.ts`;
commit `b057d2e0` (#616).
**Honoured by.** `normalize` is a declared phase returning `NormalizedContent<P>`, and `WriteIntent<P>`
accepts nothing else. Unnormalized `EditableContent` cannot reach `write`, and content normalized for one
provider is not assignable to another's write. The comment is deleted because the type says it. **Proved by.**
`write-intent.test-d.ts :: unnormalized EditableContent cannot reach a write`; `write-intent.test-d.ts :: content normalized for one provider cannot be written to another`.

### 16. Providers refuse ranges that RFC 5545 permits, and each refuses a different set

**Lesson.** A timed VEVENT with no DTEND ends at DTSTART (RFC 5545 §3.6.1); Google 400s an empty range,
Graph refuses end-before-start, CalDAV requires DTEND strictly later. Every rejected push recomputed the
same add on every run — one calendar failed ~50 times/hour — because a rejected push records no mapping.
**Learned from.** commit `b057d2e0` (#616); the four diverged `destination/normalize-event.ts` copies.
**Honoured by.** `Capabilities.representableRange` declares `minimumSpanSeconds`, `zeroDuration`,
`invertedRange` and `allDayGrid` as data, so the engine shapes once per destination.
`WriteOutcome.unrepresentable` carries the violated constraint, so a refusal is typed and recordable rather
than a repeating failure. **Proved by.** `capabilities.test-d.ts :: the representable range is a required declaration`; `provider-failure.test-d.ts :: normalization can refuse an event without throwing or mislabelling it`.

### 17. Window membership must be one predicate shared by every layer

**Lesson.** Copies of `overlapsWindow` diverged across six call sites, each judging a range by its end, so
a zero-duration event on `timeMin` was admitted by some layers and dropped by others — a permanent
add/delete cycle.
**Learned from.** commit `b057d2e0` sub-commits; `core/events/time-range.ts`.
**Honoured by.** The protocol owns `TimeWindow`, `CoverageWindow` and the single predicate *signature*
`type WindowMembership = (window: TimeWindow, time: EventTime) => boolean`, and the one place the protocol
expresses windowing — `DeriveSnapshotRemovals` — takes that predicate as an argument rather than implying
one. A caller therefore passes the shared predicate in; it has nowhere to declare a seventh copy.
Duplication, not the rule, was the defect.

### 18. Reauthentication must be first-class and non-ignorable

**Lesson.** Reauth is detected by an `oauthReauthRequired` marker, by string-matching `invalid_grant`, or
by 401/403 on CalDAV/ICS. Retrying it burns quota and never succeeds.
**Learned from.** `core/oauth/error-classification.ts`; `CalendarFetchError.authRequired`;
`BroadcastSyncStatus.needsReauthentication`.
**Honoured by.** `ProviderFailure` has a `reauthRequired` member carrying the `AccountId`. Consumers switch
with `assertNever`, so omitting the branch fails to compile. **Proved by.** `provider-failure.test-d.ts :: a ProviderFailure switch that omits reauthRequired fails to compile`.

### 19. Never classify failures by matching error message substrings

**Lesson.** A database error message inlines the SQL and its bound parameters, so customer data could match
the backoff patterns and put a healthy destination into exponential backoff.
**Learned from.** `packages/sync/src/destination-errors.ts` (`isDatabaseError`, `BACKOFF_ERROR_PATTERNS`).
**Honoured by.** `ProviderFailure` carries a typed `kind` plus structured fields (`status`, `retryAfter`,
`scope`). There is **no** free-text `message` field anywhere in the protocol. Nothing invites
`message.includes(...)`. Adapters log detail through their own telemetry, not through the contract.

### 20. An unattempted run is neither success nor failure

**Lesson.** Escalating backoff on a superseded run punishes a healthy destination; clearing the count lets
a broken one oscillate between 1 and 0 forever. The verdict is three-state.
**Learned from.** `destination-errors.ts` (`resolveDestinationAttemptVerdict`); `destination-backoff-*`
tests.
**Honoured by.** `notAttempted` is a member of **both** `WriteOutcome` and `ProviderFailure`, carrying
`reason: "superseded" | "aborted" | "budgetExhausted"`. **Proved by.** `write-outcome.test-d.ts :: an unattempted run is neither success nor failure`.

### 21. Retries need a ceiling, provider delays need a cap, sleeps must be abortable

**Lesson.** `withBackoff` caps at 5 retries and caps `Retry-After` at 64s; `abortableSleep` rejects
immediately on an already-aborted signal, removes its listener on timeout and clears its timer on abort.
**Learned from.** `core/utils/backoff.ts`, `core/utils/fetch-with-timeout.ts`; tests *"caps the delay at 64
seconds"*, *"aborts during backoff sleep when signal is triggered"*.
**Honoured by.** Providers do not own retries. `OperationContext` carries a required
`signal: AbortSignal`, a required `deadline: Instant` and a required
`RetryBudget { maxAttempts, retryDelayCeilingMs }` with no defaults — a caller cannot forget the ceiling,
and cancellation is no longer the only bound: a socket nobody aborts still has a wall clock to answer to.
The ceiling is named for what it caps, because `ceilingMs` beside `maxAttempts` reads as a call budget and
is not one. `rateLimited` carries `retryAfter` as data rather than inviting a sleep loop.
**Proved by.** `provider-shape.test-d.ts :: OperationContext.signal cannot be omitted or undefined`; `provider-shape.test-d.ts :: an operation cannot be started without a wall-clock deadline`; `provider-shape.test-d.ts :: a RetryBudget without maxAttempts does not compile`.

### 22. Wide-event identifier lists must be a capped sample beside an uncapped count

**Lesson.** An uncapped list pushes the log line past what the pipeline keeps and takes the counters with
it. Sample 20, 2048-char cap, true total adjacent.
**Learned from.** `core/sync-engine/ingest.ts:22-27`; `sync-user.ts:338-344`; test
`ingest-wide-event-list-bounds`.
**Honoured by.** `BoundedSample = { sample: readonly string[]; total: number }` is the only shape any
diagnostic identifier list may take. A bare `string[]` is not assignable, so the count can never be lost
with the list. The cap itself — 20 entries, 2048 characters — is a contract the type states no more than
the `Fingerprint` contract states RFC 8785 (entry 29): a `readonly string[]` cannot carry a length bound.
The cap is enforced where the sample is built, in the sync-kit telemetry package (entry 55's sibling), and
is stated here as prose because pretending otherwise is how a ledger claim becomes false. **Proved by.** `diagnostics.test-d.ts :: an identifier diagnostic is never a bare array`; `diagnostics.test-d.ts :: a bounded sample keeps the total beside the sample it truncated`.

### 23. Quota must be acquired inside the retried operation

**Lesson.** A batch retry re-sends every sub-request and providers charge per attempt. Google's quota is
per user however spent; Outlook throttles per mailbox. Graph reports throttling as 429 and, for
MailboxConcurrency, as 503 with Retry-After.
**Learned from.** `providers/google/shared/batch.ts:229-234`; `core/utils/redis-rate-limiter.ts`;
`providers/outlook/shared/throttle.ts`.
**Honoured by.** `Capabilities.quotaScope` (`perUser | perMailbox | perCollection`) and
`Capabilities.throttleSignals` (`{ status, hasRetryAfter }[]`) are declarative data, so the engine picks a
limiter key with no provider-specific branch. Rate limiting itself is out of scope (see 52).

### 24. Storage bounds and mirror bounds are different windows

**Lesson.** ICS storage is deliberately unbounded; filtering the feed by the sync window would make the
snapshot diff delete every historic event's stored state on the next ingest.
**Learned from.** `ics/utils/fetch-adapter.ts:388-393`; test *"returns events far outside the sync window
so stored history stays unbounded"*.
**Honoured by.** `ListingScope.window` (requested) and `CoverageWindow` (covered) are separate fields with
different shapes. Nothing in the types encourages pre-filtering a snapshot to the requested window.

### 25. Retiring a mirror is not deleting a source event

**Lesson.** A mirror the window no longer covers stops receiving updates; the source event is retained.
Both window edges retire mappings.
**Learned from.** `core/sync/operations.ts:550-556`.
**Honoured by.** `WriteIntent` has separate `delete` (`reason: sourceDeleted | sourceUnmapped`) and
`retire` (`reason: outsideWindow | destinationDisconnected`) members.

### 26. An empty enumeration is not proof that everything was deleted

**Lesson.** Rediscovery suppresses a plan entirely when the provider returned zero calendars but rows
exist, and skips discovered calendars belonging to another account.
**Learned from.** `core/source/calendar-rediscovery.ts:149-150`; commit `877245dc` *scope provider account
identity to the owning user*.
**Honoured by.** `CalendarEnumeration` is the same shape of union: `snapshot` (authoritative) or `partial`
(retires nothing). The retire-deriving signature accepts only the `snapshot` variant. `CalendarKey` is
`{ provider, account, calendar }`, so two accounts' calendars cannot collide. The commit's actual lesson is
narrower and sharper than "add the account to the key": a *provider-issued* account id is unique only
within one Keeper user, which is why the index had to be widened to `(userId, provider, accountId)`.
`CalendarKey.account` is therefore Keeper's own account row id — already user-scoped — and never the
provider's identifier for the mailbox. That is now unforgeable rather than conventional: `AccountId` is a
tagged handle, so the provider-issued string an adapter reads off an API response is not assignable to it,
and only whoever loads the account row can mint one. **Proved by.** `change-listing.test-d.ts :: a partial calendar enumeration cannot retire calendars`; `change-listing.test-d.ts :: a calendar key is a composite that includes the owning account`.

### 27. Ordering must be decided by a stable signature, not feed order

**Lesson.** Revision ties break on the lowest slot signature; a UID whose newest revision is unbuildable
must withhold that UID entirely, because letting the superseded revision win syncs the instance to a time
the publisher already moved away from.
**Learned from.** `ics/utils/parse-ics-events.ts:156-159, 412-415`; `ics-superseded-slot-telemetry`,
`ics-stale-revision-telemetry`, `ics-revision-collapse-telemetry`.
**Honoured by.** Only the second half is honoured here. `RemoteEvent.revision` is required, so "newest
wins" is decidable from the type, and `WithholdReason` includes `supersededRevisionUnbuildable` so a UID is
suppressed rather than downgraded. The tie-break — equal revisions resolved by the lowest slot signature —
is **not** in the protocol and deliberately so: the protocol keys events by the provider's own
`RemoteEventId`, so two same-UID masters at different slots are already two distinct events and no
merge decision arises. The tie-break belongs to the ICS adapter, which is the only reader that collapses
a UID-keyed feed into events; it owns the `parse-ics-events.ts` ordering rule and the tests
*"keeps duplicate UIDs and preserves adversarial time ranges"* and *"does not merge recurring masters that
reuse a UID at different slots"*.

### 28. Our own writes come back on the next poll

**Lesson.** A destination that widened its mirror must not read as a source change.
**Learned from.** `tests/ics/degenerate-range-source-ingest.test.ts`; commit `b057d2e0`.
**Honoured by.** Same as 7, plus `Capabilities.provenanceChannel` — an adapter with no place to store a
marker must declare `"none"`, which forces `IndeterminateEvent`, which the compiler forces the consumer to
handle. The safe answer (do not echo) becomes a compiler-forced decision.

### 29. Change detection must survive key order, Date-vs-string and undefined-vs-null

**Lesson.** Otherwise every poll churns and rewrites the remote.
**Learned from.** `ics/utils/diff-events.ts` (`toStableComparableValue`); *"settles without churning the
surviving row over repeated polls"*.
**Honoured by.** `Fingerprint` is a tagged handle with a stated contract (stable under key reordering,
ISO/Date equivalence, `undefined ≡ absent`). The protocol types it and does not compute it; production
belongs to a sibling package (see 55). An `Instant` is a tagged handle over an RFC 3339 string, so a `Date`
is not assignable anywhere in the contract and the Date-vs-string comparison cannot arise.

### 30. Re-ingesting the same input twice must be no work

**Lesson.** Idempotence is tested explicitly, not assumed.
**Learned from.** `interpret-full-day-recurrence.test.ts`, `degenerate-range-source-ingest.test.ts`,
commit `a7c4be88`.
**Honoured by.** `WriteOutcome.unchanged` and `WriteOutcome.alreadyExists` make "the replay did nothing" a
typed result rather than an inferred one.

### 31. Remote I/O stays outside database transactions

**Lesson.** Telemetry emitted from inside a pooled driver's callback lands on another source's wide event.
**Learned from.** commit `1c5171d2`; `ingest.ts:191-197`.
**Honoured by.** `CalendarProvider` accepts no transaction, no database handle and no logger. Its only
ambient input is `OperationContext { signal, now, retryBudget }`. Persistence is the engine's concern.

### 32. Comments have been used to express what types should

**Lesson.** The `sync-lock` holder-prefix JSDoc is six lines explaining what a naming convention means.
**Learned from.** `packages/sync/src/sync-lock.ts`.
**Honoured by.** The package ships with zero explanatory comments. The one admissible form — an external
constraint with a citation — is reserved for provider quirks like entry 36.

### 33. A `success: boolean` is never enough

**Lesson.** Every boolean result in the existing code grew a second field within months
(`conflictResolved`, `needsReauthentication`, `fullSyncRequired`).
**Learned from.** `core/types.ts` `PushResult`, `DeleteResult`, `BroadcastSyncStatus`.
**Honoured by.** No boolean appears in any outcome or failure type — `ProviderFailure.transport` reports
`disposition: "transient" | "permanent"`, not `retryable: boolean`, so the day it needs to say
*retryable after what* it grows a member rather than a second field. Booleans survive only in
`Capabilities`, where each one is a standing declaration about a provider rather than the result of an
attempt. `Result` is a two-member union and `WriteOutcome`
has nine named members.

### 34. Graph's removal signal is ambiguous

**Lesson.** `calendarView` delta returns `@removed: { reason: "deleted" }` both for events genuinely
deleted inside the range **and** for events outside the range that were added, deleted or updated. A Graph
removal is therefore not proof of deletion.
**Learned from.** <https://learn.microsoft.com/en-us/graph/delta-query-events>.
**Honoured by.** `delta` carries `removals: readonly Removal[]` where
`Removal = { kind: "deleted"; id; uid } | { kind: "outOfScope"; id }`. Only `deleted` is assignable to the
deletion driver. Every adapter must classify — Google pays a small tax for a guard Outlook cannot live
without. `Capabilities.removalsAreAmbiguous` records which providers need the classification. **Proved by.** `deletion.test-d.ts :: an outOfScope removal never drives a deletion`; `deletion.test-d.ts :: a cancellation is deletion evidence in its own right`.

### 35. A post-410 resync carries no tombstones

**Lesson.** After `syncStateNotFound`, Graph's fresh delta cycle returns current state without tombstones
for items removed during the gap; Google's docs say the same for its 410.
**Learned from.** <https://learn.microsoft.com/en-us/graph/delta-query-overview>,
<https://developers.google.com/workspace/calendar/api/guides/sync>.
**Honoured by.** `cursorLost` carries nothing, and recovery is a `snapshot` whose removals are derivable
only within `coverage`. **Proved by.** `deletion.test-d.ts :: DeriveSnapshotRemovals rejects a cursorLost listing`.

### 36. RFC 6578 truncation is a state, not an error

**Lesson.** A truncated `sync-collection` response is 207 with 507 for the request URI and
`DAV:number-of-matches-within-limits`; it is resumed with the same sync-token. Removed members appear as a
`DAV:response` with 404 and no `DAV:propstat`.
**Learned from.** <https://www.rfc-editor.org/rfc/rfc6578.html>.
**Honoured by.** `partial` is exactly this state and carries a `Continuation`. Three independent providers
producing the same shape is the evidence that the four-member union is not over-generalisation. This is
also the archetype for the one admissible comment style: an external constraint with a citation.

### 37. Every provider has a different concurrency token

**Lesson.** Google and Graph use ETag/changeKey with `If-Match` (412 on mismatch); CalDAV uses `If-Match`
for replace and `If-None-Match: *` for create.
**Learned from.** RFC 4791, RFC 9110 §13, Graph and Google event references.
**Honoured by.** `Precondition = matchesVersion | matchesFingerprint | absent`. `absent` maps to
`If-None-Match: *` and to Google's deterministic-id create. `Capabilities.precondition` declares which
kind a provider compares against, and its type is `ObservedPrecondition["kind"]` — derived from the union
itself, so the vocabulary an adapter declares and the preconditions the engine can build are the same set
by construction. There is no separate hand-written list of kinds to drift, and no `"none"`: a provider
that compares nothing has no way to say so, because an unconditional write is the thing this entry exists
to forbid. An optional `etag?: string` is rejected for the same reason: optionality is the hole silent
overwrites arrive through.

### 38. Use provider-native idempotency

**Lesson.** Google accepts a client-supplied event id on `events.insert` and returns 409 on replay; Graph
has a write-once `transactionId`; CalDAV gets it from client-chosen paths plus `If-None-Match: *`.
**Learned from.** <https://developers.google.com/workspace/calendar/api/v3/reference/events/insert>,
<https://learn.microsoft.com/en-us/graph/api/resources/event>.
**Honoured by.** `create.idempotencyKey` is required, and `alreadyExists` is a success outcome, not an
error. The key is a tagged handle because Google's id format is constrained, so the adapter validates it.

### 39. Pagination state is not sync state

**Lesson.** Google returns `nextSyncToken` only on the final page; Graph distinguishes `@odata.nextLink`
from `@odata.deltaLink`. Confusing them silently skips changes.
**Learned from.** Google sync guide; Graph delta overview.
**Honoured by.** `SyncCursor` and `Continuation` are distinct tagged handles, mutually unassignable.
`partial` carries only a `Continuation`; `delta` carries only a `SyncCursor`. **Proved by.** `identifiers.test-d.ts :: a Continuation is not assignable to a SyncCursor and vice versa`; `change-listing.test-d.ts :: a partial listing carries neither a cursor nor a coverage window`.

### 40. A cursor is valid only for the request shape that minted it

**Lesson.** Google rejects an incremental request whose query parameters differ from the original; Graph
bakes `startDateTime`/`endDateTime` into the delta token so widening the window silently does nothing.
This directly threatens the configurable sync-window feature.
**Learned from.** Google sync guide; Graph delta-query-events.
**Honoured by.** `SyncCursor` and `Continuation` both carry a required `scope: ListingScope`. A cursor
cannot exist without the calendar and window it was minted against. The compiler cannot compare two
windows, so the engine-side rule — a widened window discards the cursor and forces a snapshot — is recorded
here as entry 53 and tested where it is implemented. **Proved by.** `change-listing.test-d.ts :: a cursor cannot exist without the scope that minted it`.

### 41. Provider representational limits must be declared, not discovered at write time

**Lesson.** Windows timezone ids, zero-duration events Google refuses, Outlook's VTIMEZONE expectations.
**Learned from.** `outlook-windows-timezone.test.ts`; commits `0111e5de`, `ac6fa18c`, `7c276d8e`,
`b057d2e0`.
**Honoured by.** `Capabilities` is a declarative record; `WriteOutcome.unrepresentable` is a typed refusal
rather than a lossy coercion. Same design element as entry 16.

### 42. Adapters must return failures, not throw them

**Lesson.** A thrown error erases the discriminated union, and reauth ends up in a generic `catch`.
**Learned from.** `core/oauth/error-classification.ts` reconstructing categories from caught errors.
**Honoured by.** Every awaiting method returns `Promise<Result<T>>`. `Result` has no `throw` variant.
**Proved by.** `provider-shape.test-d.ts :: a provider whose write resolves a bare outcome does not satisfy the contract`.

### 43. Provenance may be undetectable, and that must be sayable

**Lesson.** Google offers `extendedProperties.private`, Graph offers extensions — with current reports of
them being dropped silently. An adapter that cannot carry a marker must be able to say so.
**Learned from.** Google extended-properties guide; Graph event resource docs.
**Honoured by.** `Capabilities.provenanceChannel: "extendedProperty" | "uidSuffix" | "none"` and the
`indeterminate` provenance variant, which no write-intent builder accepts. **Proved by.** `provenance.test-d.ts :: an IndeterminateEvent is not assignable either`; `provenance.test-d.ts :: a provenance switch that omits indeterminate fails to compile`.

---

## Not applicable to this package

### 44. All-day anchoring to UTC midnight

Leaving an all-day event on a local-midnight instant, or writing a range not snapped to whole UTC days,
makes the read-back narrower than the write and the mirror is recreated every run
(`interpret-full-day-timed-events.ts`, commits `82799c5b`, `b057d2e0`).
**Not applicable.** Time-representation semantics belong to the calendar model, not the transport contract.
The protocol honours it only structurally: `EventTime` is
`{ kind: "allDay"; startDate; endDateExclusive } | { kind: "timed"; start; end; zone }`, so a DATE and a
DATE-TIME cannot be mixed and `isAllDay: boolean` beside two instants is unrepresentable. That separation
is real rather than nominal now that `Instant` and `CalendarDate` are distinct tagged handles: an RFC 3339
timestamp is not assignable to `startDate`. The anchoring
rule stays with whoever builds the events. `Capabilities.allDay` records which grid a provider expects so
the adapter, not the protocol, applies it.

### 45. DST fold and gap resolution

A wall time plus a zone does not name an instant during a fold, and RFC 5545 cannot say which pass; ts-ics
drops the time of day from a projected VTIMEZONE onset (`resolve-zoned-instants.ts`, `wall-time-*.test.ts`).
**Not applicable.** The protocol carries instants as RFC 3339 UTC strings with the zone alongside as
metadata. It never carries a bare wall time a consumer would have to resolve, so the ambiguity cannot enter
the contract. Resolution stays in `@keeper.sh/calendar`. This is a deliberate non-adoption, not an
omission.

### 46. The CalDAV BOM

`Response.text()` strips a leading UTF-8 BOM while decoding, but CalDAV `calendar-data` arrives as an XML
text node with the BOM intact, turning `BEGIN:VCALENDAR` into an unparseable property line
(`ics/utils/apply-patches.ts`).
**Not applicable.** A byte-level transport quirk with no expression in a type. Recorded because it is the
canonical example of the one admissible comment: an external constraint plus its citation.

### 47. Google's conference block

Google owns the region between its two conference delimiters and deletes its contents on write, so a
mirrored copy carrying no conference strips the region and diverges every run
(`providers/google/destination/conference-block.ts`).
**Not applicable.** A Google-adapter normalization concern. Honoured indirectly by entry 15: normalization
is a declared phase and its output is the only thing hashed and written.

### 48. Windows/CLDR timezone identifier mapping

Outlook requires Windows zone identifiers and Microsoft-shaped observances (`ac6fa18c`, `7c276d8e`).
**Not applicable.** A mapping table belonging to the Outlook adapter. The protocol carries an IANA `ZoneId`
and nothing else; `Capabilities` states the constraint exists (entry 41) without encoding the table.

### 49. Recurrence expansion and occurrence budgets

Materializing a series is expensive and bounded (`core/events/recurrence-materializer.ts`).
**Not applicable as behaviour.** The protocol carries recurrence as an opaque `RecurrencePayload`
(dialect + value + exceptions) and never expands it. Importing `rrule` or `ts-ics` here would leak a
parser's data model into the contract — exactly why today's `EventTimeSlot` cannot be reused across Google
and Graph. The budget itself surfaces only as `WithholdReason.recurrenceBudgetExceeded` (entry 4).

---

## Inherited by sibling sync-kit packages

Recorded so the review does not read their absence from a types-only package as an omission.

### 50. Single-flight coordination

The in-flight entry must be deleted in `finally`, guarded by identity so a later task is not evicted; the
losing waiter must receive the leader's failure rather than hanging; telemetry must not be written inside
the shared body, because only the joining branch runs in the joiner's async context
(`core/oauth/refresh-coordinator.ts`). **Owner:** the sync-kit coalescing package. **Required tests:**
leader throws → follower rejects; leader settles → map entry gone; concurrent calls for one key do not
interleave.

### 51. Lock and lease discipline

Locks are taken in a deterministic global order inside one transaction so a crash releases them, with both
`statement_timeout` and `idle_in_transaction_session_timeout` set; work outside the locked set supersedes
the run rather than acquiring nested locks (`core/source/ingest-lock.ts`, `packages/sync/src/sync-lock.ts`).
**Owner:** the sync-kit lease package. **Required tests:** lease released when the body throws;
deterministic acquisition order; no nested acquisition; renewal blip does not strand a run.

### 52. Rate limiting and backoff

Quota acquired inside the retried operation, `Retry-After` capped, sleeps abortable and timer-clearing
(entries 21, 23). **Owner:** the sync-kit engine. **Required tests:** provable ceiling on every retry path;
abort mid-flight rejects and cleans up; a stub that never resolves still hits a deadline. Timers use
`setTimeout` — `Bun.sleep` is native and `vi.useFakeTimers` cannot patch it, which cost this team real CI
time.

### 53. Cursor invalidation on window change

A widened sync window must discard the stored cursor and force a snapshot (entry 40). **Owner:** the
engine, because it compares the stored `ListingScope` with the requested one. The protocol makes the
comparison possible by requiring `scope` on every cursor.

### 54. Consumer-side full resync

A stored-state parse failure forces `cursorLost` from the consumer side (entry 13). **Owner:** the engine.

### 55. Fingerprint computation

RFC 8785 (JCS) is the standard answer for deterministic JSON: lexicographic key sort by UTF-16 code unit,
whitespace stripped, Ryū number normalisation. `packages/calendar` currently hand-rolls a subset in
`diff-events.ts` *and* depends on `fast-json-stable-stringify` — two implementations of one idea.
**Owner:** a single sibling package. The protocol declares the `Fingerprint` contract (entry 29) and
exports a conformance suite as types; it cannot enforce the contract at compile time and says so.

---

## Added after adversarial review

### 56. A cancelled event is not an absent event

**Lesson.** Google's incremental sync reports a deletion as an event whose `status` is `cancelled`, not as
a separate removals collection, and an ICS feed can carry a cancelled VEVENT inside an otherwise complete
body. The ICS parser turns a cancelled recurrence override into a master exception and drops a cancelled
master together with all of its detached overrides — meaning a cancellation is a first-class input to the
diff, never something to filter out.
**Learned from.** `packages/calendar/tests/ics/utils/parse-ics-events.test.ts` *"turns a cancelled
recurrence override into a master exception"*, *"drops a cancelled master and all of its detached
overrides"*; <https://developers.google.com/workspace/calendar/api/guides/sync>.
**Honoured by.** `Removal` has a third member, `{ kind: "cancelled"; id; uid }`, and both authoritative
listing kinds — `snapshot` as well as `delta` — carry a required `removals`. Before this, a snapshot
containing a cancelled event had no legal encoding: an adapter had to either publish it as a live event
(mirroring a cancellation forever) or filter it out, which entry 4 identifies as the direct cause of a
wrongful deletion. `AuthoritativeRemoval = deleted | cancelled` is what drives a deletion; `outOfScope`
still drives nothing.
**Proved by.** `deletion.test-d.ts :: a cancellation is deletion evidence in its own right`;
`change-listing.test-d.ts :: a cancelled event has somewhere to go in both authoritative listing kinds`.

### 57. A recurring master is wall time plus a zone, and its duration may be nominal

**Lesson.** RFC 5545 durations in weeks and days are *nominal* — added in wall time and re-resolved
through the zone, so a "one day" occurrence is 23 or 25 hours across a DST transition — while hours,
minutes and seconds are exact. A master pinned to two absolute instants with an optional zone cannot be
expanded correctly, and an exact 24-hour duration is indistinguishable from a nominal one-day duration.
**Learned from.** `packages/calendar/src/ics/utils/recurrence-duration.ts`; `parse-ics-events.test.ts`
*"distinguishes exact DTEND duration from nominal DURATION"*; the `wall-time-*` sweeps;
`build-vtimezone.test.ts` *"does not let an old event truncate timezone rules for current and future
events"*.
**Honoured by.** `EditableContent` is a union rather than a record with a nullable `recurrence`. A
recurring event carries a `RecurrenceAnchor` and no `time`; its timed variant requires a non-null `zone`
and an explicit `OccurrenceDuration` (`exact` seconds or `nominal` days), and its all-day variant admits
only a nominal duration. A one-off event carries `time` and no anchor. Entry 45 keeps wall-time
*resolution* out of the protocol; this entry keeps the wall time and zone *in* it, because for a master
they are the payload rather than a derived view.
**Proved by.** `content-time.test-d.ts :: a series cannot be pinned to instants alone`;
`content-time.test-d.ts :: a timed series anchor cannot omit its zone`;
`content-time.test-d.ts :: a nominal duration is not an exact one`.

### 58. A discarded event may be missing the very identifier you would log it by

**Lesson.** Feed publishers strip DTSTART, and sometimes UID, from an event immediately before deleting
it, so the discard telemetry has to count events that cannot be named the usual way.
**Learned from.** `packages/calendar/tests/ics/utils/ics-discard-telemetry.test.ts` *"counts an event the
feed publisher stripped DTSTART from before deleting it"*, *"counts an event the feed publisher stripped
UID from before deleting it"*.
**Honoured by.** `WithheldEvent`'s identity is a union: UID present with the provider id optional, or the
provider id present with the UID explicitly null. Neither is individually required and neither may be
absent at once, so a UID-less discard is constructible and an unidentifiable one is not — an adapter is
never forced into the silent drop of entry 4. `withholdReasons` gains `missingIdentity` and
`unsupportedRecurrenceRange`, the latter for the THISANDFUTURE case entry 5 cites in its own lesson text
but had no reason code for.
**Proved by.** `diagnostics.test-d.ts :: a publisher that stripped the UID before deleting still has a
withheld shape`; `diagnostics.test-d.ts :: a recurrence range an adapter refuses to reinterpret is a named
reason`.

### 59. Discovered access must survive to the write

**Lesson.** Enumeration learns whether a calendar is writable and the fact was then discarded; a write to
a read-only calendar is expressible everywhere downstream.
**Learned from.** Adversarial review of this package's own first draft, where `CalendarRef.access` was
carried through enumeration and then had no consumer; the same shape as entry 26's "discovered, then
discarded" family. No prior commit is cited because the existing engine never attempts a write to a
calendar it enumerated as read-only — the protocol should not be the first place that becomes possible.
**Honoured by.** Every `WriteIntent` variant takes a `WritableCalendar` (`{ key, access: "readWrite" }`),
not a bare `CalendarKey`. Constructing one from a `CalendarRef` requires narrowing `access`, which is a
guard the compiler forces rather than an assertion the author may skip — the package contains no type
assertions, so there is no other way to obtain one.
**Proved by.** `write-intent.test-d.ts :: a calendar we only ever read cannot be written to`.

### 60. Lenient parsing and property-level repair

Publishers ship all-day events without `VALUE=DATE`, EXDATE lists without it, folded property lines, and
8-digit strings that are not real dates; the parser repairs conservatively, leaves compliant feeds
byte-identical, and rejects what it cannot repair
(`ics/utils/lenient-parser.ts`, `ics/utils/apply-patches.ts`, the `coerce-compliant-date` patch).
**Not applicable.** Repair happens strictly below the contract: it is how an adapter turns bytes into a
`RemoteEvent` at all. The protocol's only surface for the outcome is `WithholdReason.unparseable` — what
could not be repaired is withheld, never filtered (entry 4) and never thrown (entry 42). Encoding the
repair rules here would pull one publisher's malformations into every provider's contract, the same
mistake as entry 49.

---
---

# sync-ical learnings ledger

`@keeper.sh/sync-ical` at `packages/sync-kit/ical`: RFC 5545 parsing, canonical projection and hashing.

Entry 60 of the protocol ledger above says lenient parsing happens "strictly below the contract". This is
that place, and this is its ledger. Numbering is prefixed `I` so sibling packages can append without
renumbering anyone. Every entry states the lesson, where it was learned, and the module plus the named test
that honours it — or NOT APPLICABLE with the reason.

`ICAL-I1` through `ICAL-I45` are adopted. `ICAL-I46` through `ICAL-I52` are not applicable and say why.
`ICAL-I53` through `ICAL-I60` are the dependency and process decisions, recorded because "what we rejected"
is a learning that is otherwise lost the moment the branch merges. `ICAL-I61` through `ICAL-I71`, at the
end, are what adversarial review found the entries above claiming and the code not doing; each names the
entry it belongs to. The test id scheme those entries cite — and the `ICAL-O` (overwrite) and `ICAL-L`
(lockup) indexes — is documented in the same closing section.

## Module map referenced below

```
src/text/       bytes → content lines: bom, fold (75 octets), property-line, component-walk, patch, patches/*
src/zone/       identifiers, offsets, wall time, transitions, VTIMEZONE read + synthesis, zone-cache
src/parse/      document → per-VEVENT outcomes: identity, revision order, duration, end-time, floating,
                cancellation, recurrence-support, self-authored, diagnostics
src/canonical/  projection + encoding + hashing + the one window predicate
src/listing/    feed → protocol ChangeListing (snapshot only), present vs usable
src/serialise/  canonical → one VCALENDAR resource per recurrence set
```

## Adopted

### ICAL-I1. An unreadable body is not an empty calendar

**Lesson.** A failed fetch, an unreadable body and a body that never opened a `VCALENDAR` all parsed to zero
events, and the snapshot diff read zero events as "the user deleted everything".
**Learned from.** commit `0184ea19` *fix(ics): don't wipe existing events when remote fetch fails (#383)*;
`ics/utils/parse-ics-calendar.ts`; `ics/utils/fetch-adapter.ts`.
**Honoured by.** `src/parse/parse-calendar.ts` returns `IcsDocument = readable | unreadable`, and
`unreadable` carries no events field at all. `src/listing/project-feed.ts` maps `unreadable` to
`Result.ok === false` (`ProviderFailure.transport`), never to a listing. The only `ChangeListing` this
package can build is `snapshot`, and it is built only from `readable`.
**Proved by.**
`tests/listing/no-wipe.test.ts :: ICAL-O1: a body with no BEGIN:VCALENDAR never produces a listing`;
`tests/listing/no-wipe.test.ts :: ICAL-O1: an HTML error page is refused rather than read as a calendar with no events`;
`tests/listing/no-wipe.test.ts :: ICAL-O2: an empty body is unreadable, not an empty snapshot`;
`tests/listing/no-wipe.test.ts :: ICAL-O2: a truncated response is unreadable rather than an authoritative deletion`;
`tests/listing/no-wipe.test.ts :: ICAL-O3: a well-formed VCALENDAR with zero VEVENTs is an authoritative empty snapshot`.

### ICAL-I2. Per-VEVENT parsing is total

**Lesson.** An all-day `DURATION` expressed in hours, a negative `DURATION` and a `THISANDFUTURE` override
each threw out of the whole parse, so ingest failed before the diff and the feed never converged. On CalDAV
every `href` is merged into one calendar first, so one bad resource took the user's whole collection.
**Learned from.** commit `fdd9ba62` (#634); `parse-ics-events.ts` `resolveEventEndTime`
("Total by design: throwing here would drop the whole calendar, not the one VEVENT").
**Honoured by.** `src/parse/parse-vevent.ts` returns
`VeventOutcome = parsed | withheld | selfAuthored`. No feed value can make it throw: durations are bounded
in `src/parse/duration.ts`, impossible dates and clock times are refused in `src/parse/date-value.ts`, and
years the platform renders outside four digits are read by the widened wall-clock reader in
`src/zone/offset.ts`. The only throw it can raise is `IcsInternalDataError` on a broken invariant of our own
(ICAL-I42). Only `src/parse/parse-calendar.ts` refuses a document, and only a structurally unreadable one
(I1).
**Proved by.**
`tests/parse/per-vevent-isolation.test.ts :: ICAL-I2: ${shape.name} never fails the whole feed`;
`tests/parse/per-vevent-isolation.test.ts :: ICAL-I2: parseVevent is total and has no throw path`;
`tests/parse/hostile-values.test.ts :: ICAL-O45: an absurd nominal duration is withheld, and its healthy sibling survives`;
`tests/parse/hostile-values.test.ts :: ICAL-O45: an absurd exact duration is withheld, and its healthy sibling survives`;
`tests/parse/hostile-values.test.ts :: ICAL-O47: a year outside the four-digit range in a zoned event does not abort the feed`.

### ICAL-I3. Present and usable are different sets

**Lesson.** Every data-loss incident here had one shape: something excluded from writes was also excluded
from presence, so the snapshot diff read it as deleted and destroyed the stored row.
**Learned from.** `ics/utils/fetch-adapter.ts` `unsupportedEventUids`; tests *"never deletes the stored row
of the event it withholds"*, *"applies a real deletion arriving in the same feed"*.
**Honoured by.** `IcsFeedProjection` carries `present: readonly EventIdentity[]` and
`usable: readonly EventIdentity[]` as separate fields, and `src/listing/project-feed.ts` populates the
protocol's `snapshot.withheld` from `present \ usable` — every identity that is present without being
mirrorable, whatever kept it out. That set has three members: a withheld outcome (its own reason), one of
our own mirrors (`reason: "selfAuthored"`, added to the protocol's `withholdReasons` for this), and a slot a
versioned master superseded (`reason: "supersededRevisionUnbuildable"`). Withheld entries carry the precise
identity key as their `RemoteEventId`, so a slot and a master of one UID are distinguishable downstream. The
only present identities absent from `withheld` are the ones named by `events` or by a `cancelled` removal
(ICAL-I9), which the presence test asserts exhaustively.
**Proved by.**
`tests/listing/withheld-is-present.test.ts :: ICAL-O4: a withheld event is present and is never named by a removal`;
`tests/listing/withheld-is-present.test.ts :: ICAL-O4: presence and usability are separate sets, not one filtered list`;
`tests/listing/withheld-is-present.test.ts :: ICAL-O4: the withheld identity is keyed the same way the diagnostics key it`;
`tests/listing/withheld-is-present.test.ts :: ICAL-O5: a real deletion arriving in the same feed as a malformed VEVENT is still applied`;
`tests/listing/present-not-usable.test.ts :: ICAL-O50: two distinct unversioned slots both survive rather than one silently winning`;
`tests/listing/present-not-usable.test.ts :: ICAL-O50: a slot a versioned master supersedes is named on the listing, not merely absent`;
`tests/listing/present-not-usable.test.ts :: ICAL-O51: a cancelled event reaches the listing as a removal, never as a silent absence`;
`tests/listing/present-not-usable.test.ts :: ICAL-O51: every present identity is an event, a removal or a withheld entry`;
`tests/listing/diagnostics-bounds.test.ts :: ICAL-I3: capping the diagnostic sample never caps the presence set`.

### ICAL-I4. Every drop needs a counter, and self-authored is not unrepresentable

**Lesson.** A dropped VEVENT reads downstream as a deletion. Folding Keeper's own mirrors into the
unrepresentable counter left it permanently non-zero on mirrored calendars, so it stopped meaning anything.
**Learned from.** commit `fdd9ba62`; `parse-ics-events.ts` `countDiscardedIcsEvents`;
`ics-discard-telemetry.test.ts`.
**Honoured by.** `src/parse/diagnostics.ts` builds the protocol's `ListingDiagnostics` with `withheld`,
`selfAuthored` and `unrepresentable` as three separate `BoundedSample`s.
**Proved by.**
`tests/parse/self-authored.test.ts :: ICAL-O12: a feed of purely self-authored events yields zero usable events`;
`tests/parse/self-authored.test.ts :: ICAL-O12: the self-authored count matches the event count and is separate from unrepresentable`.

### ICAL-I5. Diagnostics are per-identity and idempotent across polls

**Lesson.** Counting per-VEVENT rather than per-identity made a stable feed report a different number every
run and churned the surviving stored row. This regression has been fixed at least three times.
**Learned from.** tests *"keeps reporting the discard on every later run and never churns the row"*,
*"converges over repeated polls of the same malformed feed"*.
**Honoured by.** Every counter in `src/parse/diagnostics.ts` is a `Set` keyed on
`eventIdentityKey(identity)`, net of identities that still produced a canonical event.
**Proved by.**
`tests/parse/idempotent-diagnostics.test.ts :: ICAL-O22: the second poll reports identical diagnostics`;
`tests/parse/idempotent-diagnostics.test.ts :: ICAL-O22: the second poll produces an empty diff against the first`;
`tests/parse/idempotent-diagnostics.test.ts :: ICAL-I5: diagnostics are keyed on the event identity, not counted per VEVENT occurrence`;
`tests/parse/idempotent-diagnostics.test.ts :: ICAL-I5: repeating the identical malformed VEVENT does not inflate the total`.

### ICAL-I6. Duplicate-UID collision is resolved by a deterministic total order, never by feed order

**Lesson.** An unordered publisher deleted and re-created the stored row on every poll. Revision order is
SEQUENCE, then LAST-MODIFIED, then DTSTAMP, then CREATED, tie-broken on the lowest slot signature.
**Learned from.** `parse-ics-events.ts` `selectGroupRevision` / `isNewerEventRevision`;
`ics-revision-collapse-telemetry`.
**Honoured by.** `src/parse/revision-order.ts` exports `compareEventRevisions`, a pure total-order
comparator whose final tiebreak is the canonical fingerprint itself, so even equal-SEQUENCE,
equal-timestamp duplicates order deterministically. `src/listing/project-feed.ts` is its only caller and is
order-independent by construction (a sort over that comparator, not a scan); the revision race runs *within*
one identity key, so two distinct slots of one UID never race each other (ICAL-I8). A non-integer `SEQUENCE`
is read as absent rather than as `NaN`, because `NaN` compares false against everything and that is how a
stale write slips past a version check. The `RemoteEvent.revision` we export is deliberately the SEQUENCE
alone (0 when the publisher states none): the four-key order is resolved here, inside sync-ical, and the
exported number is only the publisher's own claim.
**Proved by.**
`tests/parse/identity.test.ts :: ICAL-O8: a later versioned master does not resurrect an unversioned slot`;
`tests/parse/identity.test.ts :: ICAL-O8: the two slots are superseded, not merged into the master`;
`tests/parse/revision-order.test.ts :: ICAL-O7: every permutation of the colliding revisions selects the same survivor`;
`tests/parse/revision-order.test.ts :: ICAL-O7: exactly one canonical event survives, so a poll cannot delete and re-create the row`;
`tests/parse/revision-order.test.ts :: ICAL-I6: the tiebreak is the canonical fingerprint, so equal revisions still order totally`.

### ICAL-I7. An unbuildable NEWEST revision withholds its whole UID

**Lesson.** Dropping the unbuildable newest revision let the superseded one win, so the event synced at the
time the publisher had already moved it away from — silently, with no counter.
**Learned from.** commit `fdd9ba62`; `parse-ics-events.ts` `collectStaleRevisions` (line 413).
**Honoured by.** `src/parse/select-revision.ts` collects unbuildable candidates *before* selection and
compares them against the winner; a newer unbuildable candidate yields
`{ kind: "withheld", reason: "supersededRevisionUnbuildable" }` (the protocol's own reason code) for the
whole identity.
**Proved by.**
`tests/parse/stale-revision.test.ts :: ICAL-O6: the UID is withheld rather than reverted to the time the publisher moved it away from`;
`tests/parse/stale-revision.test.ts :: ICAL-O6: no canonical event carries the superseded 09:00 start`;
`tests/parse/stale-revision.test.ts :: ICAL-O6: the withheld UID is still present, so the stored row is not deleted`;
`tests/parse/stale-revision.test.ts :: ICAL-O6: reordering the two revisions in the feed does not let the older one win`.

### ICAL-I8. Identity has three shapes and none of them is the bare UID

**Lesson.** Publishers reuse one UID for genuinely distinct events at different slots. Unversioned events
key on `uid|slot|start|end`, versioned masters on `uid|master`, overrides on `uid|<RECURRENCE-ID instant>`.
A later versioned master supersedes unversioned slots but must not resurrect them.
**Learned from.** `parse-ics-events.ts` `buildEventRevisionIdentity` / `survivesAuthoritativeMaster`; tests
*"does not merge recurring masters that reuse a UID at different slots"*, *"does not resurrect an
unversioned slot beside a later versioned restore"*.
**Honoured by.** `src/parse/identity.ts` exports `EventIdentity` as a three-member discriminated union with
an `as const` kind. The current code sniffs `identity?.includes("|slot|")`; nothing in this package parses a
key string to learn what an identity is.
**Proved by.**
`tests/listing/present-not-usable.test.ts :: ICAL-O50: two distinct unversioned slots both survive rather than one silently winning`;
`tests/listing/present-not-usable.test.ts :: ICAL-O50: a slot a versioned master supersedes is named on the listing, not merely absent`;
`tests/parse/identity.test.ts :: ICAL-O8: a later versioned master does not resurrect an unversioned slot`;
`tests/parse/identity.test.ts :: ICAL-O8: the two slots are superseded, not merged into the master`;
`tests/parse/identity.test.ts :: ICAL-I8: the identity key is derived from the three-member union, never sniffed from a UID string`;
`tests/parse/identity.test.ts :: ICAL-I8: a UID that literally contains the slot separator does not collide with a real slot`.

### ICAL-I9. STATUS:CANCELLED is a first-class input, not a filter

**Lesson.** A cancelled master drops the master and all detached overrides; a cancelled `RECURRENCE-ID`
override must become a master `EXDATE`, or RRULE expansion resurrects the occurrence. A newer revision can
un-cancel.
**Learned from.** `parse-ics-events.ts` `collectCancellationState` / `mergeExceptionDates`; protocol ledger
entry 56.
**Honoured by.** `src/parse/cancellation.ts` is a named pass over the selected revisions producing an
explicit `cancellations` value that `src/canonical/project.ts` consumes; cancellations reach the protocol
listing as `Removal { kind: "cancelled" }`, never as a filtered-out event.
**Proved by.**
`tests/listing/present-not-usable.test.ts :: ICAL-O51: a cancelled event reaches the listing as a removal, never as a silent absence`;
`tests/listing/present-not-usable.test.ts :: ICAL-O51: every present identity is an event, a removal or a withheld entry`;
`tests/parse/cancellation.test.ts :: ICAL-O23: a cancelled RECURRENCE-ID override becomes a master exception at the exact instant`;
`tests/parse/cancellation.test.ts :: ICAL-O23: the cancelled day cannot reappear from an RRULE expansion`;
`tests/parse/cancellation.test.ts :: ICAL-O24: a cancelled master drops its detached overrides`;
`tests/parse/cancellation.test.ts :: ICAL-O24: a newer revision un-cancels the series`;
`tests/parse/cancellation.test.ts :: ICAL-I9: cancellations reach the canonical projection as a value, not as an absence`.

### ICAL-I10. THISANDFUTURE is reported, not reinterpreted

**Lesson.** Applying `RANGE=THISANDFUTURE` as a single-instance override silently changes the meaning of the
series; throwing fails the feed.
**Learned from.** `parse-ics-events.ts` `collectRangedOverrideEvents`.
**Honoured by.** `src/parse/recurrence-support.ts` yields the protocol's
`WithholdReason "unsupportedRecurrenceRange"` for that UID only.
**Proved by.**
`tests/parse/unsupported-recurrence.test.ts :: ICAL-O9: it is reported unsupported rather than applied as a single-instance override`;
`tests/parse/unsupported-recurrence.test.ts :: ICAL-O9: the two healthy events beside it still project`;
`tests/parse/unsupported-recurrence.test.ts :: ICAL-O9: the withheld series UID is present, so its stored row is not deleted`;
`tests/parse/unsupported-recurrence.test.ts :: ICAL-I10: the range override is detected by the property that declares it`.

### ICAL-I11. RDATE must be attributed to the VEVENT that declared it

**Lesson.** A naive line scan leaks an `RDATE` onto the next adjacent event, withholding the wrong UID. A
mismatched `BEGIN`/`END` can hide an event-level `RDATE` inside what looks like a `VTIMEZONE`.
**Learned from.** `ics/utils/validate-recurrence-input.ts`; tests *"does not leak RDATE onto the next event
when components are adjacent"*, *"fails closed when a mismatched component boundary tries to hide event
RDATE"*.
**Honoured by.** `src/text/component-walk.ts` carries a `componentInstancePath` (a unique id per component
*occurrence*) beside the component path, because two sibling VEVENTs share a path. A boundary mismatch is
`unreadable/componentBoundaryMismatch` — it fails closed. Attribution is only half of it: an `RDATE` we
cannot expand would mirror the series short, so `src/parse/parse-vevent.ts` withholds any VEVENT declaring
one, with the protocol reason `unsupportedRecurrenceDates` (added for this), and it is counted like every
other drop (ICAL-I4). `detectEventLevelRecurrenceDates` remains the body-level pre-scan for callers that
want the UIDs before parsing.
**Proved by.**
`tests/text/component-walk.test.ts :: ICAL-O10: an RDATE does not leak onto the next adjacent event`;
`tests/text/component-walk.test.ts :: ICAL-O10: an RDATE inside a VTIMEZONE observance is not attributed to any event`;
`tests/text/component-walk.test.ts :: ICAL-O10: two sibling VEVENTs are distinguished by their component instance path`;
`tests/parse/hostile-values.test.ts :: ICAL-O49: an event-level RDATE is withheld and counted, never mirrored short`.

### ICAL-I12. Identifier lists in diagnostics are a capped sample beside an uncapped count

**Lesson.** A feed publishing `RDATE` on every event produced an unsupported-uid list too large to log,
taking the counters with it.
**Learned from.** test *"keeps the unsupported-uid field loggable when a feed publishes RDATE everywhere"*.
**Honoured by.** The protocol's `BoundedSample` is the only shape any list takes; the cap is
`IcsLimits.maxDiagnosticSample`, a named field on an explicitly-passed limits record.
**Proved by.**
`tests/listing/diagnostics-bounds.test.ts :: ICAL-I12: the identifier list is capped at maxDiagnosticSample`;
`tests/listing/diagnostics-bounds.test.ts :: ICAL-I12: the uncapped total sits beside the capped sample`;
`tests/listing/diagnostics-bounds.test.ts :: ICAL-I12: at the boundary the sample is complete and the total agrees`;
`tests/listing/diagnostics-bounds.test.ts :: ICAL-I12: the sample is stable across two identical polls`;
`tests/parse/idempotent-diagnostics.test.ts :: ICAL-O22: the second poll reports identical diagnostics`;
`tests/parse/idempotent-diagnostics.test.ts :: ICAL-O22: the second poll produces an empty diff against the first`.

### ICAL-I13. Unfold before parsing; re-emit untouched lines byte-for-byte; emit CRLF

**Lesson.** Parsing a folded property line reads a truncated value. Rewriting every line churns the content
hash even when nothing changed. RFC 5545 §3.1 mandates CRLF terminators.
**Learned from.** `ics/utils/apply-patches.ts`; tests *"unfolds RFC 5545 line continuations before parsing
the property line"*, *"preserves the folded form of properties no patch modifies"*, *"accepts LF line
endings and emits CRLF"*.
**Honoured by.** `src/text/patch.ts` groups continuations, unfolds, offers the group to each patch, and
emits the **original** raw lines unless a patch actually changed the params or the value.
**Proved by.** `tests/text/patch.test.ts :: ICAL-I13: lines no patch touches are re-emitted byte for byte`;
`tests/text/patch.test.ts :: ICAL-I13: LF input is accepted and CRLF is emitted`;
`tests/text/patch.test.ts :: ICAL-I13: a folded property is unfolded before the patch sees its value`;
`tests/text/patch.test.ts :: ICAL-I13: a folded property no patch modifies keeps its original folded form`;
`tests/text/patch.test.ts :: ICAL-I13: a patch returning null leaves an earlier patch`;
`tests/text/patch.test.ts :: ICAL-I13: a line without a colon is returned verbatim rather than dropped`;
`tests/text/fold.test.ts :: ICAL-I13: a continuation may begin with SPACE or HTAB, and the whitespace is removed`;
`tests/text/fold.test.ts :: ICAL-I13: a line short enough to stand alone is not folded`.

### ICAL-I14. Folding is measured in UTF-8 octets, not characters

**Lesson.** RFC 5545 §3.1 folds at 75 **octets** and warns explicitly that naive implementations split a
multi-octet sequence. `String.length` folds emoji in half and produces a body that reparses to different
text — a hash change with no semantic change.
**Learned from.** RFC 5545 §3.1; the existing unfolder is octet-agnostic because it never re-folds.
**Honoured by.** `src/text/fold.ts` measures with `TextEncoder` and never splits a code point.
**Proved by.**
`tests/text/fold.test.ts :: ICAL-I14: every emitted line is at most 75 UTF-8 octets, excluding the line break`;
`tests/text/fold.test.ts :: ICAL-I14: folding is measured in octets, not characters, for a multi-byte value`;
`tests/text/fold.test.ts :: ICAL-I14: an astral-plane code point is never split across a fold`;
`tests/text/fold.test.ts :: ICAL-I14: unfold is the exact inverse of fold across an adversarial alphabet`.

### ICAL-I15. Strip the UTF-8 BOM explicitly

**Lesson.** Only the ICS-over-HTTP path is accidentally BOM-safe (`Response.text()` drops it). CalDAV
`calendar-data` arrives as an XML text node with the BOM intact, turning `BEGIN:VCALENDAR` into an
unparseable property line and failing the whole resource.
**Learned from.** `apply-patches.ts` `stripIcsByteOrderMark`; commit `2657805b` (#604).
**Honoured by.** `src/text/byte-order-mark.ts`, called at the very front of `parseIcsDocument`.
**Proved by.**
`tests/text/byte-order-mark.test.ts :: ICAL-I15: the BOM is stripped so BEGIN:VCALENDAR is recognised`;
`tests/text/byte-order-mark.test.ts :: ICAL-I15: a body without a BOM is returned untouched`;
`tests/text/byte-order-mark.test.ts :: ICAL-I15: only a leading BOM is stripped, never one inside a value`;
`tests/text/byte-order-mark.test.ts :: ICAL-I15: a CalDAV calendar-data body carrying a BOM parses as readable`.

### ICAL-I16. Bare 8-digit dates are coerced, with three guards

**Lesson.** Real feeds emit `DTSTART:20260515` with no `VALUE=DATE`. The coercion must fire only when the
property has no parameters (never overwriting a TZID), must reject digit strings that are not real calendar
dates (`20261301`, `20260230` — `Date.UTC` rolls them into a plausible phantom event on the wrong day), and
must handle `EXDATE`'s comma-separated list, refusing mixed lists.
**Learned from.** `ics/patches/coerce-compliant-date.ts`; commit `62d6e8fa` (#392).
**Honoured by.** `src/text/patches/coerce-compliant-date.ts`, ported with all three guards and the
round-trip real-date reconstruction check.
**Proved by.**
`tests/text/patches/coerce-compliant-date.test.ts :: ICAL-O35: a genuine calendar date is coerced to VALUE=DATE and round-trips`;
`tests/text/patches/coerce-compliant-date.test.ts :: ICAL-O35: a 13th month is declined rather than rolled over into a phantom day`;
`tests/text/patches/coerce-compliant-date.test.ts :: ICAL-O35: a 30th of February is declined rather than rolled over into March`;
`tests/text/patches/coerce-compliant-date.test.ts :: ICAL-O35: a leap day that does not exist in that year is declined`;
`tests/text/patches/coerce-compliant-date.test.ts :: ICAL-O35: the VEVENT carrying an impossible date is withheld, never written`;
`tests/text/patches/coerce-compliant-date.test.ts :: ICAL-O36: a property carrying a TZID is never rewritten`;
`tests/text/patches/coerce-compliant-date.test.ts :: ICAL-O36: a property carrying any parameter at all is emitted unchanged`;
`tests/text/patches/coerce-compliant-date.test.ts :: ICAL-O36: a mixed EXDATE list is refused rather than half-coerced`;
`tests/text/patches/coerce-compliant-date.test.ts :: ICAL-O36: an all-date EXDATE list is coerced as one value`;
`tests/text/patches/coerce-compliant-date.test.ts :: ICAL-I16: a value that is already a date-time is left alone`;
`tests/parse/hostile-values.test.ts :: ICAL-O46: an impossible calendar date is refused rather than rolled into the next month`;
`tests/parse/hostile-values.test.ts :: ICAL-O46: an impossible clock time is refused rather than rolled into the next day`.

### ICAL-I17. Windows timezone identifiers map to IANA from the full CLDR table

**Lesson.** Microsoft/Exchange emit `Eastern Standard Time`; Google rejects non-IANA TZIDs outright. A
partial map was shipped first and had to be completed.
**Learned from.** commits `7c276d8e` (#242) then `ac6fa18c` (#244); `normalize-timezone.ts`;
`outlook-windows-timezone.test.ts`.
**Honoured by.** `src/zone/windows-zones.ts` is an `as const` record with a derived union type, applied as
the first rung of resolution at every zone entry point.
**Proved by.**
`tests/zone/windows-zones.test.ts :: ICAL-O30: every mapped IANA name is known to Intl.supportedValuesOf`;
`tests/zone/windows-zones.test.ts :: ICAL-O30: the backward-linked zones the table still carries resolve to live names`;
`tests/zone/windows-zones.test.ts :: ICAL-O29: a Windows identifier never survives into the canonical projection`;
`tests/zone/windows-zones.test.ts :: ICAL-I17: an identifier already in IANA form passes through unchanged`;
`tests/zone/windows-zones.test.ts :: ICAL-I17: an identifier in neither table is reported as unmapped, never guessed`.

### ICAL-I18. Zone resolution is a documented ladder that ends in a refusal

**Lesson.** Feeds legitimately name TZIDs Intl has never heard of: Thunderbird's
`/mozilla.org/<ver>/America/Denver`, Exchange's `Customized Time Zone`. The zone info is in the file —
recover it. But a VTIMEZONE *with* DST transitions must never be flattened onto a fixed offset: half the
year would be an hour wrong, which is worse than reporting the event unsupported.
**Learned from.** `resolve-timezone-identifier.ts`; commit `43292a9f` (#606).
**Honoured by.** `src/zone/resolve-zone-identifier.ts` returns
`ZoneResolution = resolved(via: rung) | unsupported(reason)`, with the rungs as an `as const` tuple:
`ianaDirect`, `windowsCldr`, `embeddedIanaSegment`, `declaredFixedOffset`. `Etc/GMT±N` sign inversion is the
one place an admissible comment cites its source (POSIX sign convention, tzdata `etcetera`).
**Proved by.**
`tests/zone/resolve-identifier.test.ts :: ICAL-I18: an IANA identifier resolves on the first rung`;
`tests/zone/resolve-identifier.test.ts :: ICAL-I18: a Windows identifier resolves through the CLDR table`;
`tests/zone/resolve-identifier.test.ts :: ICAL-I18: a tzurl-style identifier resolves through its embedded IANA segment`;
`tests/zone/resolve-identifier.test.ts :: ICAL-I18: an unknown TZID whose declared block never changes offset resolves to that offset`;
`tests/zone/resolve-identifier.test.ts :: ICAL-O28: a VTIMEZONE that changes offset is refused rather than flattened`;
`tests/zone/resolve-identifier.test.ts :: ICAL-O28: the ladder ends in a typed refusal, never in a guessed zone`.

### ICAL-I19. Where the platform knows the zone, IANA rules decide the instant

**Lesson.** The single most important correctness rule in the package. ts-ics projects a VTIMEZONE
observance carrying an RRULE by expanding the rule and **drops the time of day from the onset** — every
projected transition applies from local midnight instead of the observance DTSTART hour. A wall time in the
hours before a transition lands on the wrong side. Because Keeper reads its own CalDAV writes back, the
mirrored event looked moved and was deleted and re-created every run, forever.
**Learned from.** `resolve-zoned-instants.ts` header; commit `b057d2e0`.
**Honoured by.** `src/zone/authority.ts`: where the TZID names a zone the platform knows **and** the
declared VTIMEZONE uses a projected (RRULE) observance, IANA decides. A VTIMEZONE with no RRULE states every
onset outright and stays authoritative, as RFC 5545 §3.6.5 intends.
**Proved by.**
`tests/zone/observance-authority.test.ts :: ICAL-O26: a wall time in the hour before a projected transition takes the instant IANA names`;
`tests/zone/observance-authority.test.ts :: ICAL-O26: the time of day survives the RRULE onset rather than being dropped`;
`tests/zone/observance-authority.test.ts :: ICAL-O27: an explicit observance set with no projection stays authoritative`;
`tests/zone/observance-authority.test.ts :: ICAL-I19: IANA is authoritative for a zone the platform knows whose block projects`;
`tests/zone/observance-authority.test.ts :: ICAL-I19: an explicit observance set is authoritative even for a zone IANA knows`;
`tests/zone/observance-authority.test.ts :: ICAL-I19: with no declared block at all, IANA decides`.

### ICAL-I20. Wall-time resolution has exactly three cases, and each has a fixed rule

**Lesson.** Unique is trivial; a **fold** chooses the EARLIER instant; a **gap** shifts forward by the size
of the transition. Anything else throws. Both fold and gap are arbitrary choices — unpinned, the hash flaps.
**Learned from.** `timezone-instant.ts` `wallTimeToInstant`; `zoned-instant-resolution.test.ts`.
**Honoured by.** `src/zone/wall-time.ts` returns
`WallTimeResolution = unique | fold | gap`, so which branch fired is data and a hash change is
attributable — not a `Date` whose provenance is lost.
**Proved by.**
`tests/zone/wall-time.test.ts :: ICAL-I20: a wall time the zone renders once resolves uniquely`;
`tests/zone/wall-time.test.ts :: ICAL-I20: a fall-back hour resolves to the earlier instant and names the one it discarded`;
`tests/zone/wall-time.test.ts :: ICAL-I20: a spring-forward gap shifts forward by the size of the gap that removed it`;
`tests/zone/wall-time.test.ts :: ICAL-I20: a half-hour gap in Lord Howe shifts by thirty minutes, not by an hour`;
`tests/zone/wall-time.test.ts :: ICAL-I20: an instant rendered to wall time and back returns the instant that rendered it`;
`tests/zone/sweeps/instant-roundtrip.test.ts :: ICAL-I20: every instant resolves back to itself or to an earlier instant, never a later one`;
`tests/zone/sweeps/fold-earlier-instant.test.ts :: ICAL-I20: the fold resolves to the earlier of the two instants and names the discarded one`;
`tests/zone/sweeps/gap-shift-forward.test.ts :: ICAL-I20: the gap shifts forward by the size of the transition that removed it`.

### ICAL-I21. The two-probe premise is falsifiable, and it is tested

**Lesson.** Resolution uses the offsets one day before and one day after because no IANA zone transitions
twice within two days. That premise is asserted, not assumed. The two-probe form replaced a 13-sample sweep
costing ~19µs per DTSTART with one costing ~2.8µs, verified against the sweep over 415k wall times spanning
every transition of all 445 IANA zones 2015–2032 plus the ragged historical half of tzdata back to 1925.
**Learned from.** commit `b057d2e0`; `wall-time-bracket-premise.test.ts`, `wall-time-zone-sweep-*`.
**Honoured by.** `src/zone/wall-time.ts` keeps the two-probe form. The premise ships as an executable
specification.
**Proved by.**
`tests/zone/sweeps/bracket-premise.test.ts :: ICAL-I21: no IANA zone transitions twice within two days`.

### ICAL-I22. Offsets are whole minutes, and the emitter cannot say otherwise

**Lesson.** Offsets are not always whole hours, and historically not always whole minutes (LMT). RFC 5545's
common `UTC-OFFSET` form cannot express seconds.
**Learned from.** `wall-time-zone-sweep-whole-minute-offsets.test.ts`,
`wall-time-historical-differential.test.ts`.
**Honoured by.** `src/zone/offset.ts` `formatUtcOffset` emits `±HHMM`; a sub-minute offset is a typed
refusal (`ZoneRefusal "subMinuteOffset"`), never a silent truncation.
**Proved by.** `tests/zone/offset.test.ts :: ICAL-I22: a positive offset is formatted as +HHMM`;
`tests/zone/offset.test.ts :: ICAL-I22: a negative offset is formatted as -HHMM`;
`tests/zone/offset.test.ts :: ICAL-I22: zero is formatted as a positive offset`;
`tests/zone/offset.test.ts :: ICAL-I22: a quarter-hour offset survives, because minutes are not rounded to hours`;
`tests/zone/offset.test.ts :: ICAL-I22: a sub-minute offset is refused rather than truncated into a wrong offset`;
`tests/zone/offset.test.ts :: ICAL-I22: every offset the zone layer reports is a whole number of minutes`;
`tests/zone/resolve-identifier.test.ts :: ICAL-I22: a declared sub-minute offset is refused rather than truncated`;
`tests/zone/sweeps/whole-minute-offsets.test.ts :: ICAL-I22: every reported offset is a whole number of minutes`.

### ICAL-I23. DURATION has nominal units and exact units

**Lesson.** Weeks and days are NOMINAL — walk the wall clock, so they survive a DST transition as the same
local time. Hours, minutes and seconds are EXACT. Adding `P1D` as 86_400_000 ms across a DST boundary lands
an hour off, and an exact 24-hour duration is not the same value as a nominal one-day duration.
**Learned from.** `recurrence-duration.ts` `addIcsDuration`; test *"distinguishes exact DTEND duration from
nominal DURATION"*.
**Honoured by.** `src/parse/duration.ts` splits the two and routes the nominal part through wall-clock
conversion in the event's zone. The protocol's `OccurrenceDuration = exact | nominal` carries the
distinction into the canonical form, so it cannot be flattened downstream. The RFC's combined `P1DT2H` form
is refused for the same reason rather than summed into seconds: it is both units at once, and flattening it
is exactly the DST-boundary bug above. Magnitudes are bounded (`maxRepresentableDays`), because an
unbounded `P200000000D` used to reach `Date` arithmetic and throw `RangeError` out of the whole feed.
**Proved by.**
`tests/parse/hostile-values.test.ts :: ICAL-O45: an absurd nominal duration is withheld, and its healthy sibling survives`;
`tests/parse/hostile-values.test.ts :: ICAL-O45: an absurd exact duration is withheld, and its healthy sibling survives`;
`tests/parse/duration.test.ts :: ICAL-I23: a day-based duration is nominal, so it survives a DST boundary as wall clock`;
`tests/parse/duration.test.ts :: ICAL-I23: an hour-based duration is exact, measured in seconds on the instant line`;
`tests/parse/duration.test.ts :: ICAL-I23: a mixed nominal and exact duration is not silently flattened to one of them`.

### ICAL-I24. RFC 5545 §3.6.1 end-time defaults, and unbuildable means dropped-and-counted

**Lesson.** A DATE-valued DTSTART with no DTEND/DURATION ends one day later; a timed DTSTART with no DTEND
ends AT its DTSTART — a zero-duration event is legal source data, not corruption. An all-day event with an
hour-based DURATION, and any negative DURATION, are unbuildable.
**Learned from.** `parse-ics-events.ts` `resolveEventEndTime`; commit `b057d2e0` (#616).
**Honoured by.** `src/parse/end-time.ts` returns `EndTimeResolution = resolved | unbuildable(reason)`.
Each default is a named test citing its RFC clause in the test name rather than in a comment.
**Proved by.**
`tests/parse/hostile-values.test.ts :: ICAL-O45: an absurd nominal duration is withheld, and its healthy sibling survives`;
`tests/parse/hostile-values.test.ts :: ICAL-O45: an absurd exact duration is withheld, and its healthy sibling survives`;
`tests/parse/duration.test.ts :: ICAL-I24: a negative duration is refused rather than repaired into a zero-length event`;
`tests/parse/duration.test.ts :: ICAL-I24: a syntactically invalid duration is refused, never guessed`;
`tests/parse/end-time.test.ts :: ICAL-I24: a date-only DTSTART with no DTEND and no DURATION lasts exactly one day`;
`tests/parse/end-time.test.ts :: ICAL-I24: a date-time DTSTART with no DTEND and no DURATION is zero length, not a guessed hour`;
`tests/parse/end-time.test.ts :: ICAL-I24: a DTEND before DTSTART is unbuildable, never repaired into a plausible range`;
`tests/parse/end-time.test.ts :: ICAL-I24: an all-day DTSTART with an hour-based DURATION is unbuildable`.

### ICAL-I25. Degenerate ranges are preserved, and one predicate judges every window

**Lesson.** Zero-duration and inverted ranges are legal in ICS; the range the feed states is kept. Four
diverged copies of `end > windowStart` each independently dropped such events, causing permanent add/delete
cycles.
**Learned from.** commit `b057d2e0` (#616); `core/events/time-range.ts` `overlapsTimeWindow`.
**Honoured by.** `src/canonical/window.ts` exports exactly one predicate, typed
`satisfies WindowMembership` against the protocol. The package contains no second copy. Provider-side
widening belongs to the destination packages and never feeds back into the fingerprint.
**Proved by.**
`tests/canonical/provider-roundtrip.test.ts :: ICAL-O16: a destination widening a degenerate range does not change the source fingerprint`;
`tests/canonical/window.test.ts :: ICAL-I25: a degenerate zero-length event inside the window is a member`;
`tests/canonical/window.test.ts :: ICAL-I25: an event straddling the window start is a member`;
`tests/canonical/window.test.ts :: ICAL-I25: an event entirely before the window is not a member`;
`tests/canonical/window.test.ts :: ICAL-I25: an all-day event is judged on its exclusive end date`;
`tests/canonical/window.test.ts :: ICAL-I25: an event touching only the exclusive window end is not a member`.
**The edges, as main judges them.** An event with length is a member when it ends after the window start and
starts before the window end, so one that ends exactly at the start is out. An event with no length, or an
inverted one, is judged on its start alone: a member from the window start up to, not including, its end.

### ICAL-I26. All-day is a pair of UTC midnights

**Lesson.** Every destination reads an all-day instant as UTC midnight. An all-day range not on the UTC day
grid reads back narrower than it was written, so the mirror is judged changed on every run — a delete and
re-create per event per run, forever, on all three providers. A local-midnight-to-local-midnight timed event
interpreted as all-day must be re-anchored onto UTC midnight of the *local* calendar day and must drop the
originating timezone, or expansion walks its wall clock and re-introduces DST drift.
**Learned from.** commit `82799c5b` (#602); `interpret-full-day-timed-events.ts`.
**Honoured by.** The protocol's `EventTime` already makes all-day a separate variant carrying
`CalendarDate`s and no zone, so a timezone cannot leak into an all-day fingerprint.
`src/canonical/all-day.ts` owns the re-anchor, and `src/parse/parse-vevent.ts` calls it on exactly the
events `src/parse/event-time.ts` reclassifies — the resolution reports the zone it reclassified out of
(`fullDayZone`), so EXDATE and RECURRENCE-ID move with DTSTART instead of being left on the instants the
publisher stated. `src/parse/event-time.ts` performs the recognition itself: a timed range that starts and ends on
local midnight in its own stated zone is read as the pair of calendar dates it names, so an all-day event
authored in a zone ahead of UTC hashes as the UTC day grid the destination will read back.
**Proved by.**
`tests/canonical/provider-roundtrip.test.ts :: ICAL-O15: an all-day event a provider re-emits on the UTC day grid hashes identically`;
`tests/canonical/provider-roundtrip.test.ts :: ICAL-O15: an all-day event authored in a zone ahead of UTC hashes as a pair of UTC midnights`;
`tests/canonical/anchoring.test.ts :: ICAL-O58: a range reclassified as all-day moves its cancelled days with its DTSTART`;
`tests/canonical/anchoring.test.ts :: ICAL-O58: the reanchored cancellation is the same value on a re-poll`.

### ICAL-I27. Re-anchoring moves the whole recurrence identity set together

**Lesson.** `EXDATE`, `RECURRENCE-ID` and `RRULE UNTIL` are matched by exact instant. Moving DTSTART and
leaving them behind silently un-cancels a cancelled day or detaches an override from the slot it replaces.
**Learned from.** `interpret-full-day-timed-events.ts`; tests *"keeps a cancelled day cancelled"*, *"lets a
detached instance replace the day it was moved from"*, *"stops on the day the series says it stops"*.
**Honoured by.** `src/canonical/all-day.ts` exposes one function taking the whole `RecurrenceIdentitySet`
and returning a new one; there is no exported way to move DTSTART alone. The type makes the partial move
unrepresentable rather than merely discouraged, and `src/parse/parse-vevent.ts` is the caller that uses it
on the live path (ICAL-I26) — a helper nothing calls proves nothing.
**Proved by.**
`tests/canonical/reanchor.test-d.ts :: ICAL-O25: DTSTART cannot be moved without its recurrence identities`;
`tests/canonical/reanchor.test-d.ts :: ICAL-I27: the re-anchored value is the whole set, never a bare instant`;
`tests/canonical/reanchor.test.ts :: ICAL-O25: a cancelled day stays cancelled in a zone ahead of UTC`;
`tests/canonical/reanchor.test.ts :: ICAL-O25: a detached instance still replaces the day it was moved from`;
`tests/canonical/reanchor.test.ts :: ICAL-O25: UNTIL moves with the series, so it stops on the day the series says it stops`;
`tests/canonical/reanchor.test.ts :: ICAL-O25: a zone behind UTC re-anchors onto the UTC midnight of its own local day`;
`tests/canonical/reanchor.test.ts :: ICAL-I27: re-anchoring twice is a fixed point, so a second poll does not shift the series`;
`tests/canonical/reanchor.test.ts :: ICAL-I27: a series with no exceptions, overrides or UNTIL is re-anchored without inventing any`;
`tests/canonical/anchoring.test.ts :: ICAL-O58: a range reclassified as all-day moves its cancelled days with its DTSTART`;
`tests/canonical/anchoring.test.ts :: ICAL-O58: the reanchored cancellation is the same value on a re-poll`.

### ICAL-I28. Floating values are anchored by a stated precedence, never guessed

**Lesson.** Floating `DTSTART`/`DTEND`/`EXDATE`/`RDATE`/`RECURRENCE-ID` and `RRULE UNTIL` anchor to the TZID
on the event's own DTSTART first, then `X-WR-TIMEZONE`; with no zone context at all the event is reported
unsupported. Because a TZID parameter applies to every value on a property, a mixed multi-value `EXDATE`
(some floating, some Z-suffixed) must be split across two lines rather than reinterpreting the absolute
entries. An all-day series is exempt: a DATE DTSTART makes a date-time UNTIL a date comparison anyway.
**Learned from.** commit `43292a9f` (#606); `fetch-adapter.ts` `normalizeFloatingDateProperty`.
**Honoured by.** `src/parse/floating.ts` applies one precedence function per *value* — including the
`RRULE UNTIL`, which `src/canonical/recurrence-rule.ts` canonicalises through an `UntilAnchor` the parser
supplies rather than by stamping a bare `Z` on a wall clock (an all-day series keeps the plain `Z`, per the
exemption above) — with per-VEVENT failure isolation — a `RangeError` inside one block is attributed to that UID and the block is emitted
unchanged, so an unanchorable event reports rather than ending the pass.
`src/text/patches/split-mixed-exdate.ts` performs the line split in the patch layer where all leniency
lives.
**Proved by.**
`tests/parse/floating.test.ts :: ICAL-O32: only the floating entries of a mixed multi-value EXDATE are resolved`;
`tests/parse/floating.test.ts :: ICAL-O32: the mixed property is split across two lines rather than rewritten as one`;
`tests/parse/floating.test.ts :: ICAL-O33: a floating EXDATE with no zone context is unsupported, not guessed`;
`tests/parse/floating.test.ts :: ICAL-O34: a TZID-qualified value ignores a contradicting X-WR-TIMEZONE`;
`tests/parse/floating.test.ts :: ICAL-I28: X-WR-TIMEZONE anchors a genuinely floating value when the event states no TZID`;
`tests/parse/floating.test.ts :: ICAL-I28: floating anchoring is isolated per VEVENT, so one event`;
`tests/canonical/anchoring.test.ts :: ICAL-O56: a floating UNTIL is anchored to the series zone, not stamped as UTC`.

### ICAL-I29. X-WR-TIMEZONE never overrides an explicit TZID

**Lesson.** Parsers that let the calendar-level `X-WR-TIMEZONE` win over a VTIMEZONE-qualified value put
every event an hour early for half the year. This is the most commonly reported iCalendar parsing defect
across implementations, and it is the same class of bug as ICAL-I19.
**Learned from.** `u01jmg3/ics-parser#245` *"With X-WR-TIMEZONE set wrong time is returned"*;
`ical4j#230`; corroborated by the precedence already encoded in `fetch-adapter.ts`.
**Honoured by.** `X-WR-TIMEZONE` is the **second** rung of `src/parse/floating.ts` and applies only to
values that carry no zone of their own. It is never consulted for a TZID-qualified value.
**Proved by.**
`tests/parse/floating.test.ts :: ICAL-O34: a TZID-qualified value ignores a contradicting X-WR-TIMEZONE`.

### ICAL-I30. A referenced-but-undefined TZID gets a synthesised VTIMEZONE

**Lesson.** Without one, ts-ics falls back to reading the wall-clock value as if it were the UTC instant —
wrong on the wrong side of every DST transition. The synthesised block must keep the identifier the
properties actually reference (a Windows name included), or nothing links to it.
**Learned from.** `synthesize-vtimezones.ts`; commit `2657805b` (#604).
**Honoured by.** `src/zone/synthesize-vtimezones.ts` runs before the strict parse; the generated observances
describe the *resolved* IANA zone while the emitted `TZID` is the *referenced* string. Its reference year is
the earliest year the body's own dated properties name, never a constant: a block projected from a fixed
year would not cover a feed of 2019 events, and an event whose DTSTART precedes every observance resolves
against the wrong offset or falls through entirely.
**Proved by.**
`tests/serialise/write-fidelity.test.ts :: ICAL-O52: the VTIMEZONE covers the year the event itself occurs in`;
`tests/zone/synthesize-vtimezones.test.ts :: ICAL-I30: a VTIMEZONE is synthesised under the referenced identifier`;
`tests/zone/synthesize-vtimezones.test.ts :: ICAL-I30: the event`;
`tests/zone/synthesize-vtimezones.test.ts :: ICAL-I30: a document that already defines the zone is returned unchanged`;
`tests/zone/synthesize-vtimezones.test.ts :: ICAL-I30: synthesising twice is a fixed point`;
`tests/zone/synthesize-vtimezones.test.ts :: ICAL-I30: a referenced identifier that resolves to nothing is left alone rather than invented`.

### ICAL-I31. VTIMEZONE synthesis is validate-then-emit, and its cache is passed in

**Lesson.** An annual RRULE is emitted only after validating that the full projection (reference year − 1
through max(reference, current) + 100) groups into exactly two stable patterns occurring in every year.
Africa/Casablanca's moving Ramadan transitions must fall back to explicit per-transition observances. A
baseline STANDARD observance is always emitted (commit `cecd4024` exists because it was once dropped). A
projection keyed on an old event must not truncate rules for current and future events. Southern-hemisphere
direction and non-hour transition sizes (Lord Howe's 30 minutes) must survive. Outlook needs the RRULE form
to render at all, which is the only reason to attempt it.
**Learned from.** `build-vtimezone.ts`; commits `cecd4024` (#420), `0111e5de` (#423).
**Honoured by.** `src/zone/build-vtimezone.ts` ports the validation gate whole. Its cache is **not**
module-level mutable state: `createZoneCache()` returns a cache the caller passes in, satisfying the
package's no-module-side-effects rule; both the wall-clock and the weekday formatter are memoised in it,
since `Intl.DateTimeFormat` construction dominates the projection. `IcsLimits.zoneProjectionYears` bounds
the projection, and `findZoneTransitions` clamps any window a caller hands it to the same bound. An
identifier that does not normalise returns `{ kind: "unresolvableZone" }` and the serialiser refuses the
write (`constraint: "zoneIdentifier"`); it is never silently projected as UTC, which would emit
plausible-looking observances for the wrong zone. A weekday the platform renders outside the table throws
`IcsInternalDataError` rather than defaulting to Sunday, which would write the wrong `BYDAY`.
**Proved by.**
`tests/serialise/write-fidelity.test.ts :: ICAL-O53: a Windows identifier is written as the same zone the VTIMEZONE declares`;
`tests/serialise/write-fidelity.test.ts :: ICAL-O53: an identifier we cannot resolve refuses the write instead of substituting UTC`;
`tests/limits/vtimezone-validation-bounds.test.ts :: ICAL-L8: Morocco`;
`tests/limits/vtimezone-validation-bounds.test.ts :: ICAL-L8: exactly zoneProjectionYears are projected, not more and not adaptively widened`;
`tests/limits/vtimezone-validation-bounds.test.ts :: ICAL-L8: a narrower ceiling projects fewer years, so the bound is the named limit`;
`tests/limits/vtimezone-validation-bounds.test.ts :: ICAL-L8: the validate-then-emit loop terminates inside a scheduler tick`;
`tests/limits/vtimezone-validation-bounds.test.ts :: ICAL-L8: a zone whose rule does stabilise still emits an annual rule under the same ceiling`;
`tests/zone/cache-memoisation.test.ts :: ICAL-L9: a second projection for the same zone and reference year does no further Intl work`;
`tests/zone/cache-memoisation.test.ts :: ICAL-L9: a different reference year is a different memo entry, not a stale hit`;
`tests/zone/cache-memoisation.test.ts :: ICAL-L9: the weekday formatter is memoised too, so a second projection builds none`;
`tests/zone/cache-memoisation.test.ts :: ICAL-L9: the formatter for a zone is constructed once across many wall-time resolutions`;
`tests/zone/cache-memoisation.test.ts :: ICAL-I31: two caches are isolated, so one caller cannot poison another`;
`tests/zone/cache-memoisation.test.ts :: ICAL-I31: the cache is created by createZoneCache and never shared at module level`;
`tests/zone/build-vtimezone.test.ts :: ICAL-I31: a stable annual rule is emitted only after the full projection round-trips`;
`tests/zone/build-vtimezone.test.ts :: ICAL-I31: a southern-hemisphere zone keeps its transition direction`;
`tests/zone/build-vtimezone.test.ts :: ICAL-I31: a non-hour transition size survives synthesis`;
`tests/zone/build-vtimezone.test.ts :: ICAL-I31: a fixed-offset zone emits one baseline STANDARD observance and no rule`;
`tests/zone/build-vtimezone.test.ts :: ICAL-I31: a Windows identifier is normalised before the zone is projected`;
`tests/zone/build-vtimezone.test.ts :: ICAL-O44: an identifier we cannot resolve refuses, rather than silently projecting UTC`;
`tests/zone/build-vtimezone.test.ts :: ICAL-I31: an old reference year does not truncate the rules current events need`.

### ICAL-I32. The second pass of a fall-back hour is written in UTC

**Lesson.** A wall clock repeats an hour at a fall-back transition and RFC 5545 has no way to say which pass
is meant. An instant in the second pass cannot survive being written as a local time — the read-back moves
it to the first pass and the mirror churns.
**Learned from.** `build-zoned-date.ts` (round-trip check before emitting `local`).
**Honoured by.** `src/serialise/zoned-date.ts` round-trips its own output before choosing a representation:
if `resolveWallTime(instantToWallTime(x)) !== x`, it emits UTC. The choice is returned as
`ZonedDateRendering = localWithTzid | utc`, so it is inspectable rather than implied.
**Proved by.**
`tests/serialise/zoned-date.test.ts :: ICAL-O31: the first pass keeps its TZID and local wall time`;
`tests/serialise/zoned-date.test.ts :: ICAL-O31: the second pass is written in UTC, because a TZID rendering would move it`;
`tests/serialise/zoned-date.test.ts :: ICAL-O31: serialise then parse returns the same instant for both passes`;
`tests/serialise/zoned-date.test.ts :: ICAL-I32: an unambiguous instant is written with its TZID rather than flattened to UTC`;
`tests/serialise/zoned-date.test.ts :: ICAL-I32: the writer round-trips its own output before choosing the rendering`.

### ICAL-I33. The content hash is computed over a canonical form, never over object key order

**Lesson.** Two structurally identical recurrence payloads with different key order produced a diff,
deleting and re-creating the event.
**Learned from.** `core/events/content-hash.ts`; `diff-events.ts` `toStableComparableValue`.
**Honoured by.** `src/canonical/encode.ts` defines the canonical form outright: a fixed field **order**
(`canonicalFieldOrder`, an `as const` tuple, so adding a field is a compile-time decision), instants as
RFC 3339 UTC, exception dates sorted and deduplicated, absent collapsed to one sentinel, text normalised
(CRLF→LF, trimmed), joined with a separator no value can contain. The sort and the dedupe live in the
encoder itself, not only in the parser, so a `CanonicalEvent` rehydrated by `parseStoredCanonicalEvent`
hashes the same as one freshly parsed. `src/canonical/hash.ts` hashes the UTF-8 bytes. The field map is
built through `satisfies Record<(typeof canonicalFieldOrder)[number], string>`, so a new field cannot be
silently omitted from the hash.
**Proved by.**
`tests/canonical/hash-invariance.test.ts :: ICAL-O18: VEVENT order does not change the set of fingerprints`;
`tests/canonical/hash-invariance.test.ts :: ICAL-O18: exception-date order does not change the fingerprint`;
`tests/canonical/hash-invariance.test.ts :: ICAL-O18: a duplicated exception date does not change the fingerprint`;
`tests/canonical/hash-invariance.test.ts :: ICAL-O18: object key order in a stored canonical event does not change the fingerprint`;
`tests/canonical/hash-invariance.test.ts :: ICAL-I33: the encoding is one field per canonical slot, with a separator no value can contain`;
`tests/canonical/hash-pins.test.ts :: ICAL-O43: the timed reference event hashes to a sha256 digest of the pinned length`;
`tests/canonical/hash-pins.test.ts :: ICAL-O43: the all-day reference event hashes to a different pinned digest`;
`tests/canonical/hash-pins.test.ts :: ICAL-O43: the feed content hash is sha256 of the body and is stable across calls`.

### ICAL-I34. The hash excludes exactly what providers rewrite

**Lesson.** Providers normalise what we write. RFC 4791 §5.3.4 goes further: a strong ETag MUST NOT be
returned when the server rewrote the data, so an ETag round-trip cannot answer "did my write land
unchanged" — only a semantic hash can. Google and iCloud routinely rewrite DTSTAMP, SEQUENCE and property
order.
**Learned from.** RFC 4791 §5.3.4; `core/events/push-echo.ts` `isSameSerializedSecond`; commit `b057d2e0`.
**Honoured by.** The canonical projection excludes `DTSTAMP`, `SEQUENCE`, `PRODID`, `VERSION`, `CALSCALE`,
`CREATED`, `LAST-MODIFIED`, property and parameter ordering, line folding, and our own `X-` provenance
stamp. `SEQUENCE` is used for revision **ordering** (ICAL-I6) and kept out of the **content** hash; those
are two jobs and conflating them causes both echo-writes and stale-revision overwrites.
**Proved by.**
`tests/canonical/provider-roundtrip.test.ts :: ICAL-O14: ${rewrite.name} does not change the fingerprint`;
`tests/canonical/provider-roundtrip.test.ts :: ICAL-O17: sub-second precision a provider truncated does not change the fingerprint`;
`tests/canonical/rfc7986.test.ts :: ICAL-O42: adding ${decoration.split(`;
`tests/canonical/anchoring.test.ts :: ICAL-O57: the canonical rule is stable when a provider reorders a BYDAY list`.

### ICAL-I35. RFC 7986 decoration is not content

**Lesson.** `COLOR`, `IMAGE` and `CONFERENCE` (RFC 7986) are carried by some publishers and dropped by
Google's own ICS export, which stays on RFC 5545. A hash that includes them is a hash that changes when a
provider round-trips the event.
**Learned from.** RFC 7986 §5.9; Google Calendar's documented omission of COLOR from ICS export.
**Honoured by.** `canonicalFieldOrder` is a closed tuple; RFC 7986 properties are not in it. Google's
conference block remains a destination-adapter normalization concern (protocol ledger entry 47).
**Proved by.** `tests/canonical/rfc7986.test.ts :: ICAL-O42: adding ${decoration.split(`;
`tests/canonical/rfc7986.test.ts :: ICAL-I35: all three decorations together still hash as the undecorated event`.

### ICAL-I36. Descriptions are projected to plain text exactly once

**Lesson.** A second pass reads escaped entities (`Set &lt;timeout&gt;30&lt;/timeout&gt;`) as markup and
deletes the sentence — an unrecoverable content loss on a real calendar. Deep nesting must not throw either:
a throwing projection costs the calendar its mirror.
**Learned from.** `core/events/plain-text-description.ts`.
**Honoured by.** `src/canonical/plain-text.ts` is idempotent by construction and bounded by
`IcsLimits.maxDescriptionDepth`. Two details make the idempotence hold at the bound rather than only below
it: markup retained past the depth limit is escaped, so a second pass has no `<` left to strip, and the
double-encoding pass unwraps exactly one layer (`&amp;lt;` → `&lt;`) instead of decoding entities outright,
so it cannot un-escape what the first pass escaped.
**Proved by.**
`tests/canonical/plain-text.test.ts :: ICAL-L10: a 50k-deep tag nest returns a value instead of throwing or recursing`;
`tests/canonical/plain-text.test.ts :: ICAL-L10: maxDescriptionDepth is the bound that stopped it, not an incidental one`;
`tests/canonical/plain-text.test.ts :: ICAL-L10: the projection is idempotent, so a re-poll cannot re-strip the same text`;
`tests/canonical/plain-text.test.ts :: ICAL-L10: a nest deeper than the bound strips the same on a re-poll`;
`tests/canonical/plain-text.test.ts :: ICAL-I36: an entity is decoded exactly once, never twice`;
`tests/canonical/plain-text.test.ts :: ICAL-I36: plain text with no markup is returned unchanged`;
`tests/canonical/plain-text.test.ts :: ICAL-L10: the depth bomb completes well inside a scheduler tick`.

### ICAL-I37. Our own events are never echoed back

**Lesson.** Keeper-authored events carry a deterministic UID suffix and must be skipped at parse and counted
separately — but they must still be *present* (ICAL-I3), or skipping them deletes them.
**Learned from.** `core/events/identity.ts`; `parse-ics-events.ts` `isKeeperEvent`.
**Honoured by.** `src/parse/self-authored.ts` is a named predicate over the `X-` stamp and the UID suffix,
taking the `InstallationId` as an argument. The predicate runs on **every** VEVENT; the policy decides what
becomes of the answer, never whether the question is asked. Under `"exclude"` the event is a `selfAuthored`
outcome — present, counted, and carried onto `listing.withheld` (ICAL-I3) so the diff cannot delete our own
mirror. Under `"includeForRoundTrip"` it is emitted with `provenance: { kind: "ours", installation }`, the
shape the protocol models for exactly this; laundering it to `foreign` would hand the caller back its own
write as a source event. `src/serialise/serialise-resource.ts` writes the `X-KEEPER-INSTALLATION` stamp the
predicate looks for, so the recognition does not depend on the caller choosing our UID convention. The
provenance stamp is excluded from the fingerprint (ICAL-I34), so a provider that strips or preserves it
hashes the same either way.
**Proved by.**
`tests/serialise/write-fidelity.test.ts :: ICAL-O55: a resource we write is recognised as ours when it comes back in a feed`;
`tests/parse/self-authored.test.ts :: ICAL-O12: a feed of purely self-authored events yields zero usable events`;
`tests/parse/self-authored.test.ts :: ICAL-O12: the self-authored count matches the event count and is separate from unrepresentable`;
`tests/parse/self-authored.test.ts :: ICAL-O13: a self-authored event is still present, so the next diff cannot delete our own mirror`;
`tests/parse/self-authored.test.ts :: ICAL-O13: a foreign event beside ours is usable, so the skip is not a whole-feed refusal`;
`tests/parse/self-authored.test.ts :: ICAL-I37: another installation`;
`tests/parse/self-authored.test.ts :: ICAL-O13: a self-authored event is named on the listing a deletion is derived from`;
`tests/parse/self-authored.test.ts :: ICAL-I37: an event carrying our provenance is emitted as ours, never laundered into foreign`;
`tests/parse/self-authored.test.ts :: ICAL-I37: includeForRoundTrip makes our own events usable without changing presence`.

### ICAL-I38. Unchanged still reparses

**Lesson.** The unchanged short-circuit must not skip projection: `fetch-adapter` deliberately reparses
unchanged snapshot content so stored-state validation can recover from a bad previous write. Otherwise a
corrupt stored row can never heal.
**Learned from.** commit `a7c4be88` (#366); `create-snapshot.ts`.
**Honoured by.** Two distinct, distinctly-named hashes: `feedContentHash(body)` over the raw bytes, and
`canonicalEventFingerprint(event)` over the projection. `freshness: "changed" | "unchanged"` is a **field on
the result**, not an early return.
**Proved by.**
`tests/listing/unchanged.test.ts :: ICAL-O38: an unchanged body still yields the full projection`;
`tests/listing/unchanged.test.ts :: ICAL-O38: freshness is a field beside a complete listing, never an early return`;
`tests/listing/unchanged.test.ts :: ICAL-I38: the feed content hash and the canonical event fingerprint are different jobs`.

### ICAL-I39. The whole feed is retained; windowing is the caller's problem

**Lesson.** Filtering by the sync window inside the source adapter makes the snapshot diff delete the stored
state of every historic event on the next ingest, which is why the existing adapter's
`outsideSyncWindow` count is deliberately zero.
**Learned from.** `fetch-adapter.ts`; test *"returns events far outside the sync window so stored history
stays unbounded"*.
**Honoured by.** No entry point takes a sync window. The snapshot's `CoverageWindow` is built by
`coverageForWholeFeed(calendar)` and states that an ICS body is a complete statement of its collection. The
protocol has no "unbounded" coverage value, so the window is stated as the sentinel range
1800-01-01..2400-01-01 — wide enough that no calendar we mirror falls outside it, and erring in the safe
direction if one ever did (an event outside a declared coverage window is never deleted, protocol entry 3).
**Proved by.**
`tests/listing/no-window-argument.test-d.ts :: ICAL-O39: projectIcsFeed takes one request and nothing that could narrow the feed`;
`tests/listing/no-window-argument.test-d.ts :: ICAL-I39: coverageForWholeFeed is not parameterised by a window`;
`tests/listing/coverage.test.ts :: ICAL-O39: a 1998 event survives parsing even though the scope window starts in 2026`;
`tests/listing/coverage.test.ts :: ICAL-O39: coverage is the whole feed, so a snapshot diff can never infer a historic deletion`.

### ICAL-I40. Recurring events are one master plus RECURRENCE-ID overrides in one resource

**Lesson.** Emitting each override as a standalone VEVENT with a fresh UID made clients render **both** the
RRULE-expanded occurrence and the override — a visible duplicate on the user's calendar. CalDAV mandates the
same thing from the other direction: RFC 4791 §4.1 requires every component sharing a UID to live in one
calendar object resource, permits only one component type plus VTIMEZONEs, and forbids `METHOD`; violations
surface as `no-uid-conflict` and `valid-calendar-object-resource`.
**Learned from.** commit `71ac9ee1` (#387); RFC 4791 §4.1.
**Honoured by.** `serialiseCalendarResource` takes a `RecurrenceSet { master, overrides }` — a *set*, not a
component — so a caller physically cannot split a series across resources or mix two UIDs. There is no
`METHOD` field anywhere in the type.
**Proved by.**
`tests/serialise/resource.test.ts :: ICAL-O37: an override carrying a different UID is refused, never written`;
`tests/serialise/resource.test.ts :: ICAL-O37: an unrepresentable master is refused with a typed constraint`;
`tests/serialise/resource.test.ts :: ICAL-I40: a master with no overrides is still one resource`;
`tests/serialise/resource.test-d.ts :: ICAL-O37: the writer takes a recurrence set, not a component list`;
`tests/serialise/resource.test-d.ts :: ICAL-I40: a set names exactly one master and its overrides`.

### ICAL-I41. The fixture corpus is the canonicalisation regression net

**Lesson.** A corpus of real provider feeds (Google holidays, gov.uk, Hebcal, Meetup with VTIMEZONE+RRULE,
Outlook/Exchange Windows timezones, CalendarLabs, university feeds) is checked in, and every one is asserted
to parse **and** to produce an empty diff when re-diffed against its own parse output.
**Learned from.** `packages/fixtures/ics/*`; `ics-fixtures.test.ts`.
**Honoured by.** `@keeper.sh/fixtures` is a devDependency and the sweep is
parse → fingerprint → serialise → reparse → fingerprint, asserted equal per fixture.
**Proved by.**
`tests/fixtures/roundtrip.test.ts :: ICAL-O21: parse then serialise then parse is a fixed point for ${source.id}`;
`tests/fixtures/roundtrip.test.ts :: ICAL-I41: the corpus is non-empty and every fixture yields at least one canonical event`.

### ICAL-I42. Internal data fails loud; feed data fails soft

**Lesson.** A stored JSON recurrence payload that failed validation fell back to `null`, silently degrading a
recurring event into a one-off VEVENT — exactly the bug the change was meant to fix. One bad row failing the
endpoint loudly is preferable to wrong output.
**Learned from.** commit `71ac9ee1` (#387) sub-commit *"throw on invalid stored ICS recurrence/exception
data"*; user memory *fail loud on internal data*.
**Honoured by.** The two policies are distinguished by the function's **input type**, not by a flag:
`parseVevent(component: VeventComponent, …)` (external, total, never throws) versus
`parseStoredCanonicalEvent(value: unknown): CanonicalEvent` (internal, throws `IcsInternalDataError`).
**Proved by.**
`tests/parse/hostile-values.test.ts :: ICAL-O45: an absurd nominal duration is withheld, and its healthy sibling survives`;
`tests/parse/hostile-values.test.ts :: ICAL-O45: an absurd exact duration is withheld, and its healthy sibling survives`;
`tests/parse/hostile-values.test.ts :: ICAL-O46: an impossible calendar date is refused rather than rolled into the next month`;
`tests/parse/hostile-values.test.ts :: ICAL-O46: an impossible clock time is refused rather than rolled into the next day`;
`tests/parse/hostile-values.test.ts :: ICAL-O47: a year outside the four-digit range in a zoned event does not abort the feed`;
`tests/parse/hostile-values.test.ts :: ICAL-O48: a non-numeric SEQUENCE never reaches the listing as a NaN revision`;
`tests/canonical/stored-event.test.ts :: ICAL-O41: ${payload.name} throws rather than degrading to a one-off`;
`tests/canonical/stored-event.test.ts :: ICAL-O41: the same malformation arriving from a feed is withheld and never throws`;
`tests/canonical/stored-event.test.ts :: ICAL-I42: the policy split is by input type, never by a leniency flag`.

### ICAL-I43. Unbounded work is this package's form of the missing ceiling

**Lesson.** The product has repeatedly shipped hangs. A pure parser cannot deadlock, but it can wedge: a
million-EXDATE VEVENT, a fold bomb, a `COUNT=2000000000` rule, a 400-year zone projection. The binary-search
transition finder is already bounded (log of the window) and must not regress to a linear scan.
**Learned from.** `timezone-instant.ts` `findTransitionInstant`; the brief's lockup obsession; commit
`1c5171d2`.
**Honoured by.** Every input-driven loop is bounded by a named field on `IcsLimits`, which arrives as an
argument. Exceeding a bound is a typed outcome — `unreadable/limitExceeded` at the document level,
`withheld/recurrenceBudgetExceeded` at the event level — never a slow success. The bound names state what
they bound: `maxComponentDepth` is the nesting depth of the open-component stack, which is what the walker
actually checks. `findZoneTransitions` clamps a caller-supplied window to `zoneProjectionYears` rather than
trusting it, so the ceiling is enforced rather than conventional.
**Proved by.**
`tests/limits/transition-search-ceiling.test.ts :: ICAL-L6: the search makes O(log window) probes per transition, not O(window)`;
`tests/limits/transition-search-ceiling.test.ts :: ICAL-L6: doubling the window does not square the probe count`;
`tests/limits/transition-search-ceiling.test.ts :: ICAL-L6: a fixed-offset zone finds no transitions and still terminates`;
`tests/limits/transition-search-ceiling.test.ts :: ICAL-L6: the whole projection window is searched inside a scheduler tick`;
`tests/limits/transition-search-ceiling.test.ts :: ICAL-L6: a caller-supplied window wider than the projection ceiling is clamped, not scanned`;
`tests/limits/exdate-flood.test.ts :: ICAL-L3: more EXDATEs than maxExceptionDates yields a single withheld outcome, not an expansion`;
`tests/limits/exdate-flood.test.ts :: ICAL-L3: the withheld event is not a silent drop, so its stored row survives`;
`tests/limits/exdate-flood.test.ts :: ICAL-L3: both healthy events beside it still project`;
`tests/limits/exdate-flood.test.ts :: ICAL-L3: an event exactly at the ceiling is still built`;
`tests/limits/exdate-flood.test.ts :: ICAL-L3: the flood is refused inside the ingest budget rather than consuming it`;
`tests/limits/oversized-body.test.ts :: ICAL-L2: a body one octet over maxBytes is refused`;
`tests/limits/oversized-body.test.ts :: ICAL-L2: a body exactly at maxBytes is not refused for size`;
`tests/limits/oversized-body.test.ts :: ICAL-L2: the size check happens before the unfolding pass, so the work is bounded by the check`;
`tests/limits/oversized-body.test.ts :: ICAL-L2: the refusal reaches the caller as a failed Result, never as an empty snapshot`;
`tests/limits/oversized-body.test.ts :: ICAL-L2: the refusal is synchronous and arms no timer`;
`tests/limits/oversized-body.test.ts :: ICAL-L2: octets, not characters, decide the limit`;
`tests/limits/fold-bomb.test.ts :: ICAL-L4: more continuations than maxContentLines terminates with a refusal`;
`tests/limits/fold-bomb.test.ts :: ICAL-L4: the document refuses rather than completing the parse`;
`tests/limits/fold-bomb.test.ts :: ICAL-L4: a body just under the ceiling still unfolds`;
`tests/limits/fold-bomb.test.ts :: ICAL-L4: the unfold is linear in the number of lines, not quadratic`;
`tests/limits/fold-bomb.test.ts :: ICAL-L4: a body that is small on the wire but folds enormously is still refused`;
`tests/limits/component-nesting.test.ts :: ICAL-L5: nesting deeper than maxComponentDepth is refused`;
`tests/limits/component-nesting.test.ts :: ICAL-L5: the document refuses rather than overflowing the stack`;
`tests/limits/component-nesting.test.ts :: ICAL-L5: the walker never recurses, so the bound is structural rather than incidental`;
`tests/limits/component-nesting.test.ts :: ICAL-L5: nesting at the ceiling is walked without refusal`;
`tests/limits/component-nesting.test.ts :: ICAL-L5: the deep refusal returns inside a scheduler tick`;
`tests/limits/vtimezone-validation-bounds.test.ts :: ICAL-L8: Morocco`;
`tests/limits/vtimezone-validation-bounds.test.ts :: ICAL-L8: exactly zoneProjectionYears are projected, not more and not adaptively widened`;
`tests/limits/vtimezone-validation-bounds.test.ts :: ICAL-L8: a narrower ceiling projects fewer years, so the bound is the named limit`;
`tests/limits/vtimezone-validation-bounds.test.ts :: ICAL-L8: the validate-then-emit loop terminates inside a scheduler tick`;
`tests/limits/vtimezone-validation-bounds.test.ts :: ICAL-L8: a zone whose rule does stabilise still emits an annual rule under the same ceiling`;
`tests/limits/wall-time-probe-count.test.ts :: ICAL-L7: ${zone} resolves with at most two probes plus two verifications`;
`tests/limits/wall-time-probe-count.test.ts :: ICAL-L7: resolving a thousand wall times does not grow the per-resolution probe count`;
`tests/limits/wall-time-probe-count.test.ts :: ICAL-L7: a full feed`.

### ICAL-I44. Never `Bun.sleep`, and split the sweeps one test per file

**Lesson.** `Bun.sleep` is a native primitive `vi.useFakeTimers` cannot patch; polling sleeps had to be
rewritten onto `setTimeout`. Heavy sweep suites had to be split one-test-per-file so vitest could
parallelise them.
**Learned from.** commit `e39851df` *perf(ci): cut the test critical path (#808)*; commit `34dc5079`.
**Honoured by.** No `Bun.sleep` in `src/` or `tests/`; `tests/zone/sweeps/` is one test per file from the
start; the sweeps run against a fixed adversarial zone list (Australia/Lord_Howe, Pacific/Chatham,
Asia/Kathmandu, Africa/Casablanca, America/St_Johns, Pacific/Apia, Australia/Adelaide, Antarctica/Troll)
plus a seeded sample of the full tzdb, not the whole cross-product.
**Proved by.**
`tests/hygiene/no-bun-sleep.test.ts :: ICAL-L11: no file under src references the unfakeable sleep primitive`;
`tests/hygiene/no-bun-sleep.test.ts :: ICAL-L11: no file under tests references the unfakeable sleep primitive`;
`tests/hygiene/no-bun-sleep.test.ts :: ICAL-L11: the top-level entry point is synchronous, so no timing path exists to fake`;
`tests/hygiene/sweeps-are-split.test.ts :: ICAL-L12: every file under tests/zone/sweeps declares exactly one test`;
`tests/hygiene/sweeps-are-split.test.ts :: ICAL-L12: each sweep builds its own zone cache, so workers cannot share or poison state`.

### ICAL-I45. The ambient timezone is never read

**Lesson.** `packages/calendar`'s test script pins `TZ=UTC`; without it, wall-time tests pass or fail
depending on the developer's machine. The pin should be belt-and-braces, not load-bearing.
**Learned from.** `packages/calendar/package.json`.
**Honoured by.** Every zone-sensitive function takes an explicit `ZoneId`. The test script is
`TZ=UTC bun x --bun vitest run`, and one suite re-runs the projection under a non-UTC ambient zone.
**Proved by.** `tests/zone/wall-time.test.ts :: ICAL-I45: the resolution never reads the ambient timezone`;
`tests/zone/ambient-timezone.test.ts :: ICAL-I45: the projection is identical under UTC and under a zone fourteen hours ahead`;
`tests/zone/ambient-timezone.test.ts :: ICAL-I45: the projection is identical under a zone behind UTC`;
`tests/zone/ambient-timezone.test.ts :: ICAL-I45: the projection is non-empty, so the comparison is not vacuous`.

---

## Not applicable to sync-ical

### ICAL-I46. Deadlines, merged abort signals and lock release on throw

Every outbound await needs a deadline and a composed abort signal; listeners must be cleaned up when one
signal fires; `RequestTimeoutError` is distinguished from a caller abort by asking the timeout signal
itself, because both surface as the same `DOMException`
(`core/utils/fetch-with-timeout.ts`, `core/oauth/refresh-coordinator.ts`, commit `1c5171d2`).
**Not applicable.** sync-ical is pure and synchronous: it takes strings and values and returns values. It
performs no I/O, holds no lock, coalesces nothing, retries nothing and awaits nothing. Rather than invent an
async surface to satisfy the lockup brief, the guarantee is enforced structurally — no export is `async` or
returns a thenable, asserted by `ICAL-L1`. Deadlines and lease discipline belong to `sync-protocol`'s
`OperationContext` and to the sync-kit engine (protocol ledger entries 21, 50–52).
**Re-open condition.** If any streaming or incremental parse API is added here, it must take an
`AbortSignal`, must reject mid-flight, and this entry moves to Adopted. `ICAL-L1` is the tripwire that makes
that impossible to do quietly.

### ICAL-I47. Redirect ceilings and Authorization withholding

`MAX_REDIRECTS = 10`, and the `Authorization` header is withheld on a cross-origin redirect
(`utils/safe-fetch.ts`).
**Not applicable.** Transport belongs to a different sync-kit package. sync-ical parses text it is handed.
Recorded so the transport package inherits the lesson rather than rediscovering it.

### ICAL-I48. Rate limiting, backoff and quota scope

Quota acquired inside the retried operation; `Retry-After` capped; sleeps abortable.
**Not applicable.** Engine concern (protocol ledger entries 21, 23, 52). No network call exists here.

### ICAL-I49. Preconditions and typed conflicts on write

An update or delete without a precondition must be unspellable, and a stale precondition must yield a typed
conflict rather than a silent overwrite.
**Not applicable as a type here — honoured as an input.** The protocol already makes it unspellable
(`ObservedPrecondition` on `update`/`delete`/`retire`, ledger entry 9). What sync-ical owes that design is
the value `matchesFingerprint` compares: a fingerprint stable across a provider round trip (ICAL-I34). A
fingerprint that flapped would turn every conditional write into a spurious conflict, which is why
`tests/canonical/provider-roundtrip.test.ts` is listed as an overwrite test rather than a hashing test.

### ICAL-I50. Deletion authority, coverage windows and cursor semantics

RFC 6578 truncation, Google's 410, Graph's `@odata.deltaLink` versus `@odata.nextLink`, and the rule that
absence proves nothing outside a proven coverage window.
**Not applicable as behaviour.** sync-ical never sees a token and can only ever return `snapshot`. What it
must not do is offer an API that lets a caller confuse a partial read with a complete one — hence I1 and
I39, and the type test `tests/listing/listing-kind.test-d.ts :: ICAL-O40: a partial, cursorLost or delta
listing is not assignable to the projection`.

### ICAL-I51. Recurrence expansion

Materializing a series is expensive and bounded.
**Not applicable.** sync-ical hashes the recurrence **rule as written** (canonicalised: uppercase parts,
fixed part order, `UNTIL` normalised to UTC `Z` per RFC 5545 §3.3.10) and never expands it. Hashing an
expansion would inherit every expander's defects and every tzdb update — the hash would change under the
product's feet on a tzdata release with no calendar having changed.

### ICAL-I52. Destination representability

Google refuses a zero-duration event; Graph refuses end-before-start; CalDAV requires a strictly later
DTEND.
**Not applicable.** The canonical hash is computed over the **source** projection only; destination-side
widening is a different package and must not feed back (ICAL-I25). The protocol carries the constraint as
`Capabilities.representableRange` and the refusal as `WriteOutcome.unrepresentable`.

---

## Dependencies taken and rejected

### ICAL-I53. Rejected: ts-ics, because we now own the reader

The plan was to keep ts-ics (`^2.4.6`, latest as of 2026-08) for the encode/decode layer and own every
semantic above it. The implementation did not: `src/text/fold.ts`, `src/text/property-line.ts`,
`src/text/component-walk.ts` and `src/parse/parse-calendar.ts` are the reader, and they exist because the
lessons above demand things a strict reader will not do — attribute a property to a component *instance*
(ICAL-I11), fail closed on a boundary mismatch, re-emit untouched lines byte-for-byte through the patch
layer (ICAL-I13), and never throw for one bad VEVENT (ICAL-I2). With the reader owned, the dependency was
dead weight that a reader would nonetheless take as the description of the parse layer, so it is gone from
`package.json`. Nothing in `src/` or `tests/` imports it.

### ICAL-I54. Rejected: ical.js

The most complete implementation (libical's successor, Thunderbird's engine) and its `RecurExpansion` is
better than ours. Rejected because it brings a parallel timezone service and object model — a second source
of zone truth that can disagree with Intl, making the fingerprint depend on which path resolved the
instant — and because it would not fix ICAL-I19 while invalidating every existing patch fixture.

### ICAL-I55. Rejected: node-ical, rrule as a runtime dependency, rSchedule

node-ical bundles fetching and its own timezone handling — precisely the coupling this package exists to
avoid. rrule.js has long-standing UNTIL/DST defects (jkbrzt/rrule #65, #253, #452, #453, #480, #550:
series shifting an hour after a transition, `Invalid Date` for some zone strings) and stays confined to
`core/events/recurrence-materializer.ts` where it already lives; it never touches the hashing path.
rSchedule has a better timezone story but is effectively unmaintained and drags in luxon.

### ICAL-I56. Rejected: Temporal and temporal-polyfill

Temporal reached Stage 4 in March 2026 and ships in Chrome 144 / Firefox 139 / Node 26, but
`bun -e 'typeof Temporal'` prints `undefined` on this repo's Bun 1.3.14 — re-verified on 2026-08-15, not
taken on trust from the previous phase. The polyfill is ~50KB and ships its own view of zone rules that can
disagree with Intl. The Intl two-probe path is verified against 415k wall times and is ~7x faster than the
sweep it replaced. **Revisit only when** Bun ships Temporal natively **and** a sweep proves Temporal and
Intl name the same instant for every transition in the tzdb; `ZonedDateTime` disambiguation `"earlier"` and
`"compatible"` already match the fold and gap rules of ICAL-I20.

### ICAL-I57. Rejected: RFC 8785 (JCS) and fast-json-stable-stringify

JCS is designed for cross-language JSON interop and drags in ECMAScript number-serialisation rules this
package does not need; `packages/calendar` currently hand-rolls a subset **and** depends on
`fast-json-stable-stringify`, which is two implementations of one idea. sync-ical defines its own canonical
form instead (ICAL-I33) — a closed field-order tuple is a stronger guarantee than a key sort, because it
turns "someone added a field and forgot the hash" from a silent behaviour change into a compile error.

### ICAL-I58. Taken: Bun.CryptoHasher. Rejected: Bun.hash and crypto.subtle

`new Bun.CryptoHasher("sha256").update(x).digest("hex")` is synchronous, hardware-accelerated via BoringSSL,
already the repo idiom, and — decisively — lets every export stay synchronous, which is what makes ICAL-L1
enforceable. `crypto.subtle.digest` is Web-standard but async and would force the whole projection API into
promises for no benefit. `Bun.hash` (wyhash/xxHash3/rapidhash) is much faster but non-cryptographic and
seed/version-sensitive: a digest that changed across a Bun upgrade would re-sync every event in the product.
A test pins known digests so a runtime swap is caught rather than deployed.
**Proved by.**
`tests/canonical/hash-pins.test.ts :: ICAL-I58: the digest matches Bun.CryptoHasher sha256, so a primitive swap is visible here`.

### ICAL-I59. Rejected: fast-check

Property tests are driven by hand-rolled seeded permutations, matching the deterministic sweeps the repo
already writes. A generator library would add a devDependency and non-reproducible failures for marginal
gain over enumerating all permutations of a small feed, which is what the invariance tests actually need.

### ICAL-I60. Process

`bun install` in the worktree first. Tests run as `TZ=UTC bun x --bun vitest run` — never bare `bun test`,
which is the wrong runner and produces bogus *"vi.hoisted is not a function"* errors. turbo caches, so the
only real verdict is `bunx turbo run test lint types --force`. oxlint runs with the restriction category on:
no console, no ternaries anywhere, `eqeqeq`. No defect claim without a test that fails first — static reads
of this code have been wrong repeatedly.


## The test id scheme

Every test in this package is named `ICAL-<series><n>: <what it proves>`, and the "Proved by" lines above
cite that exact string, so the ledger can be walked against the suite by grep.

- `ICAL-I<n>` — the entry of this ledger the test honours, one for one.
- `ICAL-O<n>` — an **overwrite** obligation: a write, a deletion or a fingerprint that must not move. Each
  one fails before its guard exists; several of them below were written red against this implementation.
- `ICAL-L<n>` — a **lockup** obligation: a bound, a ceiling, or the absence of a timer or a promise.

### ICAL-O index — the overwrite family

- `ICAL-O1` (2) — tests/listing/no-wipe.test.ts — a body with no BEGIN:VCALENDAR never produces a listing
- `ICAL-O2` (2) — tests/listing/no-wipe.test.ts — an empty body is unreadable, not an empty snapshot
- `ICAL-O3` (1) — tests/listing/no-wipe.test.ts — a well-formed VCALENDAR with zero VEVENTs is an authoritative empty snapshot
- `ICAL-O4` (3) — tests/listing/withheld-is-present.test.ts — a withheld event is present and is never named by a removal
- `ICAL-O5` (1) — tests/listing/withheld-is-present.test.ts — a real deletion arriving in the same feed as a malformed VEVENT is still applied
- `ICAL-O6` (4) — tests/parse/stale-revision.test.ts — the UID is withheld rather than reverted to the time the publisher moved it away from
- `ICAL-O7` (2) — tests/parse/revision-order.test.ts — every permutation of the colliding revisions selects the same survivor
- `ICAL-O8` (2) — tests/parse/identity.test.ts — a later versioned master does not resurrect an unversioned slot
- `ICAL-O9` (3) — tests/parse/unsupported-recurrence.test.ts — it is reported unsupported rather than applied as a single-instance override
- `ICAL-O10` (3) — tests/text/component-walk.test.ts — an RDATE does not leak onto the next adjacent event
- `ICAL-O11` (3) — tests/text/component-walk.test.ts — a mismatched component boundary fails closed
- `ICAL-O12` (2) — tests/parse/self-authored.test.ts — a feed of purely self-authored events yields zero usable events
- `ICAL-O13` (3) — tests/parse/self-authored.test.ts — a self-authored event is still present, so the next diff cannot delete our own mirror
- `ICAL-O14` (1) — tests/canonical/provider-roundtrip.test.ts — ${rewrite.name} does not change the fingerprint
- `ICAL-O15` (2) — tests/canonical/provider-roundtrip.test.ts — an all-day event a provider re-emits on the UTC day grid hashes identically
- `ICAL-O16` (1) — tests/canonical/provider-roundtrip.test.ts — a destination widening a degenerate range does not change the source fingerprint
- `ICAL-O17` (1) — tests/canonical/provider-roundtrip.test.ts — sub-second precision a provider truncated does not change the fingerprint
- `ICAL-O18` (4) — tests/canonical/hash-invariance.test.ts — VEVENT order does not change the set of fingerprints
- `ICAL-O19` (2) — tests/canonical/hash-sensitivity.test.ts — changing ${mutation.name} moves the fingerprint
- `ICAL-O20` (1) — tests/canonical/hash-invariance.test.ts — hashing the canonical form twice is a fixed point through serialise and reparse
- `ICAL-O21` (1) — tests/fixtures/roundtrip.test.ts — parse then serialise then parse is a fixed point for ${source.id}
- `ICAL-O22` (2) — tests/parse/idempotent-diagnostics.test.ts — the second poll reports identical diagnostics
- `ICAL-O23` (2) — tests/parse/cancellation.test.ts — a cancelled RECURRENCE-ID override becomes a master exception at the exact instant
- `ICAL-O24` (2) — tests/parse/cancellation.test.ts — a cancelled master drops its detached overrides
- `ICAL-O25` (5) — tests/canonical/reanchor.test-d.ts, tests/canonical/reanchor.test.ts — DTSTART cannot be moved without its recurrence identities
- `ICAL-O26` (2) — tests/zone/observance-authority.test.ts — a wall time in the hour before a projected transition takes the instant IANA names
- `ICAL-O27` (1) — tests/zone/observance-authority.test.ts — an explicit observance set with no projection stays authoritative
- `ICAL-O28` (2) — tests/zone/resolve-identifier.test.ts — a VTIMEZONE that changes offset is refused rather than flattened
- `ICAL-O29` (1) — tests/zone/windows-zones.test.ts — a Windows identifier never survives into the canonical projection
- `ICAL-O30` (2) — tests/zone/windows-zones.test.ts — every mapped IANA name is known to Intl.supportedValuesOf
- `ICAL-O31` (3) — tests/serialise/zoned-date.test.ts — the first pass keeps its TZID and local wall time
- `ICAL-O32` (2) — tests/parse/floating.test.ts — only the floating entries of a mixed multi-value EXDATE are resolved
- `ICAL-O33` (1) — tests/parse/floating.test.ts — a floating EXDATE with no zone context is unsupported, not guessed
- `ICAL-O34` (1) — tests/parse/floating.test.ts — a TZID-qualified value ignores a contradicting X-WR-TIMEZONE
- `ICAL-O35` (5) — tests/text/patches/coerce-compliant-date.test.ts — a genuine calendar date is coerced to VALUE=DATE and round-trips
- `ICAL-O36` (4) — tests/text/patches/coerce-compliant-date.test.ts — a property carrying a TZID is never rewritten
- `ICAL-O37` (3) — tests/serialise/resource.test.ts, tests/serialise/resource.test-d.ts — an override carrying a different UID is refused, never written
- `ICAL-O38` (2) — tests/listing/unchanged.test.ts — an unchanged body still yields the full projection
- `ICAL-O39` (3) — tests/listing/no-window-argument.test-d.ts, tests/listing/coverage.test.ts — projectIcsFeed takes one request and nothing that could narrow the feed
- `ICAL-O40` (3) — tests/listing/listing-kind.test-d.ts — the projection
- `ICAL-O41` (2) — tests/canonical/stored-event.test.ts — ${payload.name} throws rather than degrading to a one-off
- `ICAL-O42` (1) — tests/canonical/rfc7986.test.ts — adding ${decoration.split(
- `ICAL-O43` (3) — tests/canonical/hash-pins.test.ts — the timed reference event hashes to a sha256 digest of the pinned length
- `ICAL-O44` (1) — tests/zone/build-vtimezone.test.ts — an identifier we cannot resolve refuses, rather than silently projecting UTC
- `ICAL-O45` (2) — tests/parse/hostile-values.test.ts — an absurd nominal duration is withheld, and its healthy sibling survives
- `ICAL-O46` (2) — tests/parse/hostile-values.test.ts — an impossible calendar date is refused rather than rolled into the next month
- `ICAL-O47` (1) — tests/parse/hostile-values.test.ts — a year outside the four-digit range in a zoned event does not abort the feed
- `ICAL-O48` (1) — tests/parse/hostile-values.test.ts — a non-numeric SEQUENCE never reaches the listing as a NaN revision
- `ICAL-O49` (1) — tests/parse/hostile-values.test.ts — an event-level RDATE is withheld and counted, never mirrored short
- `ICAL-O50` (2) — tests/listing/present-not-usable.test.ts — two distinct unversioned slots both survive rather than one silently winning
- `ICAL-O51` (2) — tests/listing/present-not-usable.test.ts — a cancelled event reaches the listing as a removal, never as a silent absence
- `ICAL-O52` (1) — tests/serialise/write-fidelity.test.ts — the VTIMEZONE covers the year the event itself occurs in
- `ICAL-O53` (2) — tests/serialise/write-fidelity.test.ts — a Windows identifier is written as the same zone the VTIMEZONE declares
- `ICAL-O54` (1) — tests/serialise/write-fidelity.test.ts — an all-day EXDATE is written as a DATE value, matching its DTSTART
- `ICAL-O55` (1) — tests/serialise/write-fidelity.test.ts — a resource we write is recognised as ours when it comes back in a feed
- `ICAL-O56` (1) — tests/canonical/anchoring.test.ts — a floating UNTIL is anchored to the series zone, not stamped as UTC
- `ICAL-O57` (1) — tests/canonical/anchoring.test.ts — the canonical rule is stable when a provider reorders a BYDAY list
- `ICAL-O58` (2) — tests/canonical/anchoring.test.ts — a range reclassified as all-day moves its cancelled days with its DTSTART

### ICAL-L index — the lockup family

- `ICAL-L1` (4) — tests/hygiene/purity.test.ts — no export is declared async
- `ICAL-L2` (6) — tests/limits/oversized-body.test.ts — a body one octet over maxBytes is refused
- `ICAL-L3` (5) — tests/limits/exdate-flood.test.ts — more EXDATEs than maxExceptionDates yields a single withheld outcome, not an expansion
- `ICAL-L4` (5) — tests/limits/fold-bomb.test.ts — more continuations than maxContentLines terminates with a refusal
- `ICAL-L5` (5) — tests/limits/component-nesting.test.ts — nesting deeper than maxComponentDepth is refused
- `ICAL-L6` (5) — tests/limits/transition-search-ceiling.test.ts — the search makes O(log window) probes per transition, not O(window)
- `ICAL-L7` (3) — tests/limits/wall-time-probe-count.test.ts — ${zone} resolves with at most two probes plus two verifications
- `ICAL-L8` (5) — tests/limits/vtimezone-validation-bounds.test.ts — Morocco
- `ICAL-L9` (4) — tests/zone/cache-memoisation.test.ts — a second projection for the same zone and reference year does no further Intl work
- `ICAL-L10` (5) — tests/canonical/plain-text.test.ts — a 50k-deep tag nest returns a value instead of throwing or recursing
- `ICAL-L11` (3) — tests/hygiene/no-bun-sleep.test.ts — no file under src references the unfakeable sleep primitive
- `ICAL-L12` (2) — tests/hygiene/sweeps-are-split.test.ts — every file under tests/zone/sweeps declares exactly one test

## Added after review

The three review lenses that read this package found guards the entries above claimed and the code did not
have. Each one is recorded here with the entry it belongs to, so the claim and the code agree.

### ICAL-I61. A policy decides what to do with an answer, never whether to ask the question

Provenance recognition was gated behind `selfAuthored === "exclude"`, so under `includeForRoundTrip` our own
VEVENTs were emitted stamped `{ kind: "foreign" }` — the protocol's `ours` arm existed and nothing could
reach it. Belongs to ICAL-I37. Proved by
`tests/parse/self-authored.test.ts :: ICAL-I37: an event carrying our provenance is emitted as ours, never
laundered into foreign`.

### ICAL-I62. Everything present must be sayable on the listing itself, not on a field beside it

`IcsFeedProjection.present` is a sync-ical field; `DeriveSnapshotRemovals` only ever sees the
`ChangeListing`. Anything present but not in `events`, `removals` or `withheld` therefore reads as deleted no
matter what `present` says. Self-authored events, superseded slots and cancelled events all sat in that gap.
Belongs to ICAL-I3 and ICAL-I9; it is why `withholdReasons` gained `selfAuthored` and `Removal`s of kind
`cancelled` are now emitted. Proved by the four `ICAL-O50`/`ICAL-O51` tests and
`tests/parse/self-authored.test.ts :: ICAL-O13: a self-authored event is named on the listing a deletion is
derived from`.

### ICAL-I63. A revision race must run inside one identity, never across two

Every non-override event of a UID went into one race and only the last survived, so two genuinely distinct
unversioned slots collapsed to one — the loser silently gone. Belongs to ICAL-I8 and ICAL-I6: masters race
masters, slots race only the same slot key, and a versioned master supersedes slots without deleting them.
Proved by `tests/listing/present-not-usable.test.ts :: ICAL-O50: two distinct unversioned slots both survive
rather than one silently winning`.

### ICAL-I64. A feed value must never reach arithmetic that can throw

`DURATION:P200000000D` and `DURATION:PT999999999999H` reached `Date` arithmetic and threw `RangeError` out of
`projectIcsFeed`, taking every healthy sibling with them; a year outside 1000–9999 did the same through the
`sv-SE` wall-clock reader. Belongs to ICAL-I2 and ICAL-I43. Proved by `ICAL-O45` and `ICAL-O47`.

### ICAL-I65. Rolling over an impossible value is a wrong write, not leniency

`DTSTART:20260231T120000Z` became 3 March and `...T250000Z` became the next day, because the DATE-TIME branch
fed `Date.UTC` unchecked while the DATE branch guarded itself. The event was then mirrored at a time the
publisher never stated. Belongs to ICAL-I16, which had only covered half the value space. Proved by
`ICAL-O46`.

### ICAL-I66. A magic reference year is a wrong VTIMEZONE

Both the serialiser and the synthesiser projected observances from a hardcoded 2026, so a 2019 event was
written beside a VTIMEZONE whose observances did not cover its own DTSTART. Belongs to ICAL-I30 and
ICAL-I31. Proved by `ICAL-O52`.

### ICAL-I67. The TZID we write must be the TZID we declare

`DTSTART;TZID=W. Europe Standard Time` was written beside `BEGIN:VTIMEZONE / TZID:Europe/Berlin` — a dangling
reference in a resource we PUT to a real calendar — and an unresolvable identifier silently became UTC.
Belongs to ICAL-I17 and ICAL-I31. Proved by the two `ICAL-O53` tests.

### ICAL-I68. A value type must match the property it excepts

All-day series wrote `EXDATE:20260312T000000Z` against a `VALUE=DATE` DTSTART. RFC 5545 §3.8.5.1 requires the
value types to match, and providers commonly ignore a mismatched EXDATE, so cancelled days resurrect on the
mirror. Belongs to ICAL-I26. Proved by `ICAL-O54`.

### ICAL-I69. We must be able to recognise our own writes

`serialiseCalendarResource` never emitted the `X-KEEPER-INSTALLATION` stamp `isSelfAuthored` looks for, even
though it was handed the `InstallationId`, so a resource we wrote came back as a foreign event unless the
caller happened to use our UID convention. Belongs to ICAL-I37. Proved by `ICAL-O55`.

### ICAL-I70. A canonical value is only canonical if the provider's rewrite of it is too

A floating `UNTIL` was stamped `Z` rather than anchored to the series zone — a two-hour-longer series written
back to the destination, not merely a hash artefact — and `BYDAY=MO,TU` hashed differently from
`BYDAY=TU,MO`, which is precisely the reordering ICAL-I34 says providers perform. Belongs to ICAL-I28 and
ICAL-I34. Proved by `ICAL-O56` and `ICAL-O57`.

### ICAL-I71. Refusing a legal-but-ambiguous input is not the same as parsing it wrong

Review asked for the RFC's combined `P1DT2H` duration to be accepted. It is refused, deliberately: it is one
nominal unit and one exact unit in a single value, and `OccurrenceDuration` models exactly that distinction
because flattening it lands an hour off across a DST boundary (ICAL-I23). The event is withheld with a
reason and counted, which is the outcome this ledger asks for, not a silent wrong time.


---

# sync-reconcile learnings ledger

`@keeper.sh/sync-reconcile` at `packages/sync-kit/reconcile`: pure planning. One function,
`planReconciliation(observed, known, mappings, policy) -> Plan`. No I/O, no clock, no provider, no database,
no `await`. This is the package that decides whether an event disappears from a real calendar, so the
overwrite obligations concentrate here and the lockup obligations are almost entirely structural.

Numbering is prefixed `RECON-` so it appends to the protocol (1–71) and sync-ical (`ICAL-I1`–`ICAL-I71`)
ledgers above without renumbering anyone. `RECON-I1`–`RECON-I44` are adopted. `RECON-I45`–`RECON-I54` are
not applicable and say why. `RECON-I55`–`RECON-I62` are the dependency and process decisions. The module
map, the public API and the `RECON-O` / `RECON-L` test indexes are the closing sections.

Every **Proved by** line names a file under `packages/sync-kit/reconcile/tests` and the exact test name
inside it, so the ledger can be walked against the suite by grep. This document is written **before** the
implementation: it is the specification the implementation and the review are held to.

## Module map

```
src/index.ts                        the public surface and nothing else
src/errors.ts                       ReconcileInternalDataError — our own broken invariants only
src/policy.ts                       ReconciliationPolicy, PlanLimits, defaultPlanLimits,
                                    defaultWindowMembership (the ONLY import of sync-ical in src/)
src/coverage.ts                     ProvenCoverage (unproven | proven), per-axis, per-source-calendar;
                                    insideProvenCoverage
src/identity/source-identity.ts     SourceIdentity + sourceIdentityKey — the one key builder, NUL-joined
src/identity/calendar-key.ts        calendarKeyString — NUL-joined provider/account/calendar
src/identity/fingerprints.ts        SourceFingerprint and MirrorFingerprint wrappers; sameSource, sameMirror
src/state/observed.ts               ObservedState = sourceOnly | bothSides
src/state/known.ts                  KnownState, KnownEvent, CorruptKnownRow
src/state/mappings.ts               Mapping, MappingSet and its two indexes
src/state/dedupe.ts                 at most one observed item per identity, chosen by revision order
src/presence/presence-basis.ts      the PRESENCE basis — withheld items included
src/presence/write-basis.ts         the WRITE basis — withheld items excluded
src/presence/authority.ts           ListingAuthority: what a listing kind may claim (whole scope, named
                                    removals only, nothing) — the one gate on every deletion path
src/presence/removals.ts            the exhaustive switch over listing.kind -> authoritative removals
src/plan/plan.ts                    Plan, PlannedWrite, Tombstone, Unresolved, Conflict, CursorDecision
src/plan/plan-reconciliation.ts     the entry point: guard clauses, no nesting, no else-after-return
src/plan/echo.ts                    the provenance guard, applied before anything else
src/plan/writes.ts                  create / update / replace derivation, each carrying its precondition
src/plan/tombstones.ts              the two deletion causes, each gated on its own window
src/plan/conflicts.ts               precondition divergence -> a typed, classified Conflict
src/plan/reassignment.ts            occurrence re-identification, bounded pairing
src/plan/cursor.ts                  advance | hold | reset, decided independently of the writes
src/plan/order.ts                   the total order over writes: instant, then retire-before-write, then key
src/plan/diagnostics.ts             BoundedSample builders capped by count AND bytes
```

## Public API

```ts
const planReconciliation = (
  observed: ObservedState,
  known: KnownState,
  mappings: MappingSet,
  policy: ReconciliationPolicy,
): Plan
```

Synchronous, total, and pure. Everything else the package exports is a type, an `as const` reason set, or a
named pure helper (`sourceIdentityKey`, `calendarKeyString`, `insideProvenCoverage`, `comparePlannedWrites`,
`sourceFingerprintOf`, `mirrorFingerprintOf`, `defaultPlanLimits`, `defaultWindowMembership`).

---

## Adopted

### RECON-I1. An empty or failed listing is not an authoritative empty calendar

**Lesson.** The ICS fetch adapter caught its own failure and returned `{ events: [] }`; ingest read that as
"the source has zero events" and deleted every stored row for the calendar. "Listed and empty", "unchanged"
and "failed/unknown" must be three different values, never one empty array.
**Learned from.** commit `0184ea19` *fix(ics): don't wipe existing events when remote fetch fails (#383)*;
`packages/calendar/src/ics/utils/fetch-adapter.ts`; tests *"does not delete stored source events when the
fetch throws"*, *"propagates fetch errors instead of returning empty events"*.
**Honoured by.** `sync-protocol` already made this a type: `ChangeListing` is
`snapshot | delta | partial | cursorLost`, and only `snapshot` and `delta` carry a `coverage` field at all —
`partial` and `cursorLost` declare `coverage?: never`. `src/presence/removals.ts` reaches
`listing.coverage` on exactly two arms, so a tombstone derived from a `partial` listing does not typecheck.
A failure never becomes a listing: it is `Result.ok === false`, which never reaches `planReconciliation`.
**Proved by.**
`tests/deletion/no-wipe.test.ts :: RECON-O1: a partial listing omitting every known event tombstones none of them`;
`tests/deletion/no-wipe.test.ts :: RECON-O1: a partial listing whose scope is not the mirror window still retires nothing`;
`tests/deletion/no-wipe.test.ts :: RECON-O2: a cursorLost listing whose scope is not the mirror window retires nothing either`;
`tests/deletion/listing-kind.test-d.ts :: RECON-I1: a partial listing declares no coverage and no removals`.

### RECON-I2. Absence implies deletion only for a snapshot; a delta deletes only what it names

**Lesson.** For a delta listing, removal is computed only from explicitly reported deleted/cancelled ids; an
event merely absent from a delta page is untouched. RFC 6578 says the same thing normatively — only a
resource reported with `404` is a confirmed deletion, and §3.6 lets a server truncate the report while
returning a still-valid sync token, so absence in that response is indistinguishable from omission.
**Learned from.** `packages/calendar/src/core/source/event-diff.ts` `buildSourceEventStateIdsToRemove`
(`isDeltaSync` branch); RFC 6578 §3.6, §3.8; Google's sync guide (`410 GONE` invalidates a token); Graph's
`event: delta` (`410 resyncRequired`).
**Honoured by.** `src/presence/removals.ts` is the switch the brief mandates, exhaustive via
`assertNever`: `delta` -> `listing.removals` narrowed to `AuthoritativeRemoval` (`deleted | cancelled`, never
`outOfScope`); `snapshot` -> `absentWithinCoverage(listing, known, policy)`; `partial` and `cursorLost` ->
`[]`. There is no set-difference path anywhere else in the package. An `outOfScope` removal is **not**
silently discarded, which is what RECON-I29 would forbid: it is carried on the basis as
`outOfScope: readonly RemoteEventId[]` and surfaces as `Unresolved{ reason: "removalOutOfScope" }` — the
provider told us it stopped listing the event, which is not a claim that the event stopped existing.
**Proved by.**
`tests/deletion/delta-authority.test.ts :: RECON-O3: a delta naming every known event does remove every one of them`;
`tests/deletion/delta-authority.test.ts :: RECON-O3: one cancelled occurrence retires only the occurrence it names`;
`tests/deletion/delta-authority.test.ts :: RECON-O3: an outOfScope removal is not an authoritative deletion`;
`tests/deletion/removals-switch.test.ts :: RECON-I2: every listing kind is answered, none falls through`.

### RECON-I3. Deletion is never inferred outside a PROVEN coverage window, and the proof is per source

**Lesson.** Reconciliation carried `authoritativeWindow: SyncWindow | null` plus per-source windows; `null`
meant "coverage unverified" and suppressed every inferred delete. A mapping inside the requested window but
outside its own source's verified coverage was skipped entirely — neither deleted nor re-added.
**Learned from.** `packages/calendar/src/core/sync/operations.ts` `getSourceAuthoritativeWindow`,
`isInsideSourceAuthoritativeWindow`; tests *"does not reconcile a mapping inside the requested window but
outside source coverage"*, *"does not re-add an event whose mapping sits between recorded coverage and the
requested edge"*.
**Honoured by.** `ProvenCoverage` is a union, not a nullable: `{ kind: "unproven" }` has no window fields to
read. The policy carries `coverageBySource: ReadonlyMap<string, ProvenCoverage>` keyed by
`calendarKeyString`, so coverage is per source calendar. A mapping whose source has `unproven` coverage, or
whose time falls outside proven coverage, becomes `Unresolved{ reason: "outsideProvenCoverage" }` — never a
tombstone and never a rewrite.
**Proved by.**
`tests/coverage/proven-coverage.test.ts :: RECON-O4: the identical inputs under proven coverage tombstone exactly one`;
`tests/coverage/proven-coverage.test.ts :: RECON-O5: an event in the gap between recorded coverage and the requested edge is neither deleted nor re-added`;
`tests/coverage/proven-coverage.test.ts :: RECON-O4: the same absence is reported as unresolved rather than silently dropped`;
`tests/coverage/proven-coverage.test-d.ts :: RECON-I3: the unproven arm carries no windows to read by accident`.

### RECON-I4. Coverage is per axis — historic and future are separate ranges

**Lesson.** A narrow destination must not prune a shared source baseline, and a wide future range must not
leak into the historic axis. The engine needed `coverage { historicRange, futureRange, window }` to stop it.
**Learned from.** `packages/calendar/src/core/sync-engine/ingest.ts` coverage shape; tests *"does not let a
narrow destination prune the shared source baseline"*, *"does not let a wide future range leak into the
historic axis"*.
**Honoured by.** `ProvenCoverage.proven` carries `historic: TimeWindow` and `future: TimeWindow` as two
fields, not one min/max pair, and `insideProvenCoverage` requires membership of the axis the event's own
instant falls on. The planner never unions coverage across sources or destinations.
**Proved by.**
`tests/coverage/axes.test.ts :: RECON-O6: proving only the future axis deletes only the future absence`;
`tests/coverage/axes.test.ts :: RECON-O6: the historic absence is reported unresolved, not silently ignored`;
`tests/coverage/axes.test.ts :: RECON-O6: the historic absence is reported unresolved, not silently ignored`.

### RECON-I5. The requested window and the proven window are different windows with different powers

**Lesson.** Both edges of the *requested* window legitimately retire a mirror — the source event is retained
in our own store, so retiring narrows scope rather than losing data. Absence-based deletion is gated on the
*authoritative* window instead. Confusing the two is how mass deletion happens.
**Learned from.** `operations.ts` `buildRemoveOperations` (`outsideCleanupWindow` vs
`insideAuthoritativeWindow`); tests *"does not remove mapped events from before the sync window"*, *"a window
that moves between runs"*, `degenerate-range-sliding-window-convergence.test.ts`.
**Honoured by.** `ReconciliationPolicy.mirrorWindow: TimeWindow` and `policy.coverageBySource` are separate
named fields of different types. The two causes are distinct members of `tombstoneCauses`:
`outsideMirrorWindow` (requested-window-gated, retires the mirror, keeps our row) and `absentFromSnapshot`
(coverage-gated). A reviewer can see which rule fired from the plan alone.
**Proved by.**
`tests/deletion/two-windows.test.ts :: RECON-O7: an event inside proven coverage but outside the mirror window retires the mirror`;
`tests/deletion/two-windows.test.ts :: RECON-O7: the source baseline row is never dropped by a mirror-window retirement`;
`tests/deletion/two-windows.test.ts :: RECON-O7: no identity ever carries both an absence cause and a window cause`.

### RECON-I6. Presence and writability are two different sets

**Lesson.** Ingestion filtered withheld uids out of the insert basis but computed removals against the
*unfiltered* feed. Getting this wrong mass-deletes a stalled series and mass-re-adds it the moment the window
moves. Every data-loss incident in this codebase had that one shape.
**Learned from.** `ingest.ts` (*"Removal is computed against the unfiltered fetch"*);
`ReconciliationScope.withheldSourceEventStateIds`; tests *"never deletes the stored row of the event it
withholds"*, *"settles: an unsupported uid is never inserted and never deleted"*.
**Honoured by.** Two modules with two names: `src/presence/presence-basis.ts` builds the identity set that
counts as present (observed events **plus** `listing.withheld`), and `src/presence/write-basis.ts` builds the
set eligible for a write (observed events only). Tombstones are computed against the presence basis; writes
against the write basis. `sync-ical` already separates `present` from `usable` for the same reason
(ICAL-I3), and the protocol carries `withheld` on the listing itself so this planner does not have to trust
a field beside it.
**Proved by.**
`tests/presence/withheld-is-present.test.ts :: RECON-O8: the withheld identity is reported once, as withheldBySource`;
`tests/presence/withheld-is-present.test.ts :: RECON-O8: ten consecutive polls that withhold the same item plan nothing at all`;
`tests/presence/withheld-is-present.test.ts :: RECON-O8: the withheld identity is reported once, as withheldBySource`;
`tests/presence/withheld-is-present.test.ts :: RECON-O28: one withheld item does not suppress a real deletion in the same payload`.

### RECON-I7. Only our own provenance may be deleted from a destination

**Lesson.** An unmapped remote event is deleted only if it is ours, and source ingestion applies the mirror
of the rule so a mirrored calendar never re-ingests its own writes. Keeper reads its own CalDAV writes back;
a mirror near a DST boundary looked moved and was deleted and re-created on every run, forever.
**Learned from.** `packages/calendar/src/core/events/identity.ts`; `operations.ts`
(`if (!remoteEvent.isKeeperEvent) continue`); commit `b057d2e0` (#616); test *"parses external events and
skips keeper-managed events"*.
**Honoured by.** Provenance is a typed property of the observed event (`ForeignEvent | OwnEvent |
IndeterminateEvent`), resolved at the provider boundary, never a string check at the call site.
`src/plan/echo.ts` is a guard clause at the top of planning: a source event whose provenance is `ours` is
mirrored nowhere and tombstoned nowhere. Only a destination event that is `ours` **and** carries our own
`InstallationId` may be retired as an orphan — but **retiring destination orphans is out of scope for this
package**. The planner only ever proposes deletions of mirrors it holds a `Mapping` for; an unmapped
destination event is either reported (`provenanceIndeterminate`) or left entirely alone. `isRetirable` is
exported as the single predicate an orphan-sweeping caller must use. Its one caller inside `src/` is
`planDestinationRetirement` (RECON-I88), which runs once per destination, beside the per-source planner and
never inside it.
**Proved by.**
`tests/provenance/echo.test.ts :: RECON-O13: an event in the source stamped as ours is never mirrored back`;
`tests/provenance/echo.test.ts :: RECON-O13: our own echo is not read as an absence either`;
`tests/provenance/echo.test.ts :: RECON-O14: a mirror stamped with another installation is never retired as an orphan`;
`tests/provenance/echo.test.ts :: RECON-O15: an indeterminate destination event with no mapping is never deleted`.

### RECON-I8. Provenance may be undetectable, and that must be sayable

**Lesson.** A provider with no provenance channel returns events we cannot attribute. Treating unattributable
as foreign deletes our own mirrors; treating it as ours abandons real user events.
**Learned from.** protocol ledger entry 43; `Capabilities.provenanceChannel: "extendedProperty" | "uidSuffix"
| "none"`.
**Honoured by.** `IndeterminateEvent` is a third arm and reaches `Unresolved{ reason:
"provenanceIndeterminate" }`. It is never a delete target and never a mirror source.
**Proved by.** `tests/provenance/echo.test.ts :: RECON-O15: an indeterminate event is classified distinctly from a foreign one`;
`tests/provenance/echo.test.ts :: RECON-O14: our own orphaned mirror IS retirable`.

### RECON-I9. Identity is (UID, recurrence identity) and nothing mutable

**Lesson.** `packages/calendar`'s `eventIdentityKey` folds start, end, timezone, RRULE, EXDATE and
availability into the key, so every content edit diffs as remove + add. On a read-only mirror that is churn.
On write-back it is a DELETE of a real calendar event followed by a CREATE, which loses attendee RSVPs,
conferencing links and provider event ids, and is unrecoverable.
**Learned from.** `ics/utils/diff-events.ts` `eventIdentityKey`; tests *"detects time change as add + remove
for same uid"*, *"adds and removes when timezone changes"*, *"adds and removes when recurrence payload
changes"*.
**Honoured by.** `SourceIdentity` reuses `sync-ical`'s three-shape `EventIdentity` (`master`, `override`,
`slot`) — RFC 5545 §3.8.4.7 UID plus §3.8.4.4 RECURRENCE-ID — and carries no content. Content lives in the
fingerprint. Identity match + fingerprint divergence emits an **update**; a delete is emitted only when an
identity disappears from a listing with the authority to say so. The corollary review found missing: an
`AuthoritativeRemoval` names `(id, uid)`, and **the bare UID is not an identity**. Resolving a removal
through `byUid` fans a single cancelled occurrence out over every sibling of the series — Microsoft Graph
occurrences share the series `iCalUId`, so that is a whole-series wipe from one instance. `KnownEvent` now
carries the `RemoteEventId` it was ingested under, `KnownIndex.byRemoteId` is the primary lookup, and the
uid is consulted only when it names exactly one row. A uid naming several rows whose id matches none is
`Unresolved{ reason: "unmatchedRemoval" }`, never a fan-out.
**Proved by.**
`tests/identity/identity-is-not-content.test.ts :: RECON-O33: editing ${field} plans zero deletes and zero creates`;
`tests/identity/identity-is-not-content.test.ts :: RECON-O33: editing every content field at once is still one update`;
`tests/identity/identity-is-not-content.test.ts :: RECON-O33: editing ${field} plans exactly one update`.

### RECON-I10. One canonical key builder, joined on a delimiter the data cannot contain

**Lesson.** Identity keys are built by joining fields, so the delimiter must be one that cannot occur in the
data. `packages/calendar` moved to NUL after event text containing the delimiter merged two identities.
**Learned from.** `operations.ts` `getSerializedSlotKey`, `getRemoteIdentity` (`${uid}\0${deleteId}`); test
*"does not confuse field boundaries when event text contains identity delimiters"*.
**Honoured by.** `sourceIdentityKey` and `calendarKeyString` join on `String.fromCodePoint(0)`. RFC 5545
§3.1 forbids control characters in a TEXT value, so NUL cannot appear in a UID; `|` and `:` provably can.
**Open item raised, not silently inherited.** `sync-ical`'s exported `eventIdentityKey`
(`packages/sync-kit/ical/src/parse/identity.ts`) joins on `|`, and a UID containing `|` can be made to
collide a `slot` identity with a different `slot` identity. `sync-reconcile` therefore builds its own keys
and never re-derives identity from that string. This is filed here rather than fixed across a package
boundary in this branch.
**Proved by.**
`tests/identity/delimiter.test.ts :: RECON-O29: two identities that collide under a pipe join stay distinct under ours`;
`tests/identity/delimiter.test.ts :: RECON-O29: two identities that collide under a pipe join stay distinct under ours`;
`tests/identity/delimiter.test.ts :: RECON-O29: the latent collision in sync-ical's pipe-joined key is real, which is why it is not reused`.

### RECON-I11. Source-side and mirror-side fingerprints must not be comparable

**Lesson.** A destination widening a zero-duration mirror made the stored source row look changed, and the
planner flipped add/remove forever. Window membership and equality must be judged on the representable
(published) span, and the two sides' hashes must never be compared to each other.
**Learned from.** `core/events/time-range.ts` `overlapsRepresentableTimeWindow`; commit `b057d2e0` (#616);
tests *"does not oscillate between adding and retiring a zero-duration event"*, *"does not treat a stored
source row as changed after a destination widened its mirror"*.
**Honoured by.** `src/identity/fingerprints.ts` wraps the protocol's `Fingerprint` in two distinct
interfaces, `SourceFingerprint` and `MirrorFingerprint`, each with its own `kind` discriminant. They are
structurally incompatible, so comparing them is a compile error — achieved with wrapper objects and named
constructors, not a type assertion. `sameSource` and `sameMirror` are the only equality functions.
**Proved by.**
`tests/fingerprints/two-sided.test-d.ts :: RECON-O21: a source fingerprint is not assignable to a mirror fingerprint`;
`tests/fingerprints/two-sided.test-d.ts :: RECON-O21: a mirror fingerprint is not assignable to a source fingerprint`;
`tests/fingerprints/two-sided.test.ts :: RECON-O21: the mirror comparator is a separate relation with the same discipline`;
`tests/fingerprints/two-sided.test.ts :: RECON-O21: two source fingerprints with the same value compare equal`.

### RECON-I12. Normalisation happens before the fingerprint, never in the serializer

**Lesson.** Shaping must happen before the content hash is taken, so the mapping, the content hash and the
pushed resource agree on one range. Content hashing must also normalise what providers legitimately rewrite:
CRLF to LF, trim, default availability, whole-second truncation, sorted exception dates.
**Learned from.** `core/events/content-hash.ts` `normalizeText`/`normalizeAvailability`; `operations.ts`
`isSameSerializedSecond`; commit `b057d2e0`; tests *"does not churn when a destination serializes timestamps
to whole seconds"*, *"does not churn when a provider coerces unsupported OOO availability to busy"*.
**Honoured by.** `sync-reconcile` computes no hash. `MirrorFingerprint` is produced by
`CalendarProvider.normalize` -> `NormalizedContent.fingerprint` (the shaped, destination-representable
content); `SourceFingerprint` is produced by `sync-ical`'s `canonicalEventFingerprint` over the canonical
source projection. Both arrive as inputs. The planner's only equality operation is comparing two values of
the same brand, which is exactly the discipline that keeps shaping upstream of comparison.
**Proved by.**
`tests/fingerprints/provider-rewrite.test.ts :: RECON-O21: a genuine mirror edit, carrying a different mirror fingerprint, IS a conflict`;
`tests/fingerprints/provider-rewrite.test.ts :: RECON-O21: a genuine mirror edit, carrying a different mirror fingerprint, IS a conflict`;
`tests/fingerprints/provider-rewrite.test.ts :: RECON-O21: ${name} does not make the source row look changed`.

### RECON-I13. An update or a delete without a precondition must be unspellable

**Lesson.** A write without a precondition is a silent overwrite. Google Calendar documents `If-Match`
against the event ETag and answers `412 preconditionFailed`; CalDAV mandates `If-Match` on the resource ETag
(RFC 4791) with RFC 6638 §8.3 adding `If-Schedule-Tag-Match`; Graph uses `If-Match` with `@odata.etag`.
**Learned from.** Google *Get specific versions of resources* and *Handle API errors*; RFC 4791; RFC 6638;
`operations.ts` `identifyStaleMappings`.
**Honoured by.** The protocol already did it: `WriteIntent.update`, `.delete` and `.retire` carry
`precondition: ObservedPrecondition` in a required position, and `.create` carries
`Extract<Precondition, { kind: "absent" }>`. `sync-reconcile` does not redefine the type — every
`PlannedWrite` wraps a protocol `WriteIntent`, so the guarantee is inherited rather than restated, and a
planner that wanted to skip a precondition could not construct the value.
**Proved by.**
`tests/writes/precondition-required.test-d.ts :: RECON-O9: an update without a precondition does not typecheck`;
`tests/writes/precondition-required.test-d.ts :: RECON-O9: a delete without a precondition does not typecheck`;
`tests/writes/precondition-required.test-d.ts :: RECON-O9: a create carries the absent precondition and nothing else`;
`tests/writes/precondition-required.test.ts :: RECON-O9: no write in the plan carries a missing precondition`.

### RECON-I14. A stale precondition is a typed conflict value, never a thrown error and never an overwrite

**Lesson.** Mappings stored the local content hash and the remote's editable-content hash and availability;
an update was planned only when a precondition actually diverged, and the reason was classified rather than
collapsed into "changed". That breakdown is what made real incidents diagnosable. A thrown error would tempt
a catch-and-retry that becomes the overwrite the precondition was preventing.
**Learned from.** `operations.ts` `StaleReasonCounts`, `getRemoteStateChanges`; test *"restores destination
content edited without a time change"*.
**Honoured by.** `Plan.conflicts` is a first-class array. `conflictCauses` is an `as const` object with a
derived union: `sourceChanged`, `mirrorContentChanged`, `mirrorTimeChanged`, `mirrorAvailabilityChanged`,
`mirrorMissing`, `mirrorReassigned`. A `Conflict` carries the `expected` and `observed` preconditions.
`planReconciliation` never throws on provider data.
**Proved by.**
`tests/writes/stale-precondition.test.ts :: RECON-O10: a mapping recorded at v1 against an observed v2 yields a conflict`;
`tests/writes/stale-precondition.test.ts :: RECON-O10: the conflict carries both the expected and the observed precondition`;
`tests/writes/stale-precondition.test.ts :: RECON-O11: ${expectedCause} is classified as itself, not collapsed`;
`tests/writes/stale-precondition.test.ts :: RECON-O11: the six conflict causes are distinct and none is a catch-all`.

### RECON-I15. Two concurrent writers: one of them must see a conflict

**Lesson.** Concurrent runs need a fencing check immediately before the write, and it must fail closed. Two
plans built from the same base revision must not both apply.
**Learned from.** `core/sync-engine/generation.ts` `createRedisGenerationCheck`; tests *"does not mutate the
provider when reconciliation is superseded before comparison"*, *"finishes a replacement before observing
that the generation is stale"*.
**Honoured by.** Structurally, by RECON-I13: both plans carry the same `ObservedPrecondition`, so applying
the first moves the remote version and the second's precondition is stale by construction. The planner is
pure, so the *fencing* belongs to the applier — which is exactly why `Plan.cursor` is a separate field
(RECON-I17).
**Proved by.**
`tests/writes/concurrent-writers.test.ts :: RECON-O31: both writers plan the same single update from the shared base`;
`tests/writes/concurrent-writers.test.ts :: RECON-O31: after the first writer lands, the second replans as a conflict, not an overwrite`;
`tests/writes/concurrent-writers.test.ts :: RECON-O31: replanning from the state the first writer left is a no-op, not a second write`.

### RECON-I16. A replayed create is a no-op, and the observed identity outranks the mapping

**Lesson.** Google push failures produced duplicates because no mapping was ever recorded, so the same add
was recomputed every run — one calendar was failing about fifty times an hour.
**Learned from.** commit `b057d2e0` (#616), first bullet; `operations.ts`.
**Honoured by.** Every `create` carries `IdempotencyKey` derived deterministically from
`(destination calendar, source identity)` via `sourceIdentityKey` — the same derivation the provider writes
as its native idempotency identity — and the precondition `{ kind: "absent" }`. A create is suppressed
whenever a mapping binds the identity; replanning the same input is therefore byte-identical, so a replay
carries the same key and the provider collapses it.

**Amended after review.** The ledger previously also claimed the planner suppresses a create when the
*destination listing* already shows an event under that idempotency identity. It does not, and it cannot:
`RemoteEvent` carries no idempotency key and nothing else on a destination event links it back to a source
identity, so there is no expressible comparison. Recovering a lost mapping from the destination listing
needs a provider-side lookup by idempotency key, which is I/O and therefore outside a pure planner. The
guarantee against a duplicate on a lost mapping rests on `IdempotencyKey` plus `precondition: absent` at the
provider, which is where the protocol put it. Recorded rather than quietly dropped.
**Proved by.**
`tests/writes/idempotent-create.test.ts :: RECON-O12: replanning after the create landed produces no second create`;
`tests/writes/idempotent-create.test.ts :: RECON-O12: with the mapping deliberately missing the observed identity is still authoritative`;
`tests/writes/idempotent-create.test.ts :: RECON-O12: an unmapped observed event produces exactly one create`;
`tests/writes/idempotent-create.test.ts :: RECON-O12: an already mapped and unchanged event plans nothing`.

### RECON-I17. The cursor is a field the applier can drop without dropping the writes

**Lesson.** Never write a sync token on the superseded path, and never advance a cursor past work you did not
durably apply — but a superseded run must still be able to flush the work it already did.
**Learned from.** `generation.ts`; `ingest.ts`; tests *"never writes a sync token on the superseded path"*,
*"emits a wide event with outcome superseded but flushed when generation becomes stale"*.
**Honoured by.** `Plan.cursor: CursorDecision` is a sibling of `writes` and `tombstones`, not a property of
them. `CursorDecision` is `advance | hold | reset` — three arms, so "we did not advance" is never expressed
as an absent string. The applier's input type is `Omit<Plan, "cursor">` plus an explicit cursor argument, so
dropping the advance is the ordinary path rather than a special case.
**Proved by.**
`tests/cursor/independence.test.ts :: RECON-O25: an unchanged listing carrying a new cursor still advances it`;
`tests/cursor/independence.test.ts :: RECON-O25: the cursor decision is reachable without building the writes at all`;
`tests/cursor/independence.test-d.ts :: RECON-O27: the applicable plan exposes no cursor field to write by accident`;
`tests/cursor/independence.test.ts :: RECON-I17: a partial listing holds because the listing is incomplete, not because nothing changed`.

### RECON-I18. A cursor is valid only for the request shape that minted it

**Lesson.** Sync tokens were stored as `keeper:sync-token:<windowVersion>:<base64url>`; a newer required
window version discarded the token and forced a full sync. Widening the window while silently reusing an old
delta token leaves the newly covered span permanently unpopulated. Both providers agree: Google refuses
`syncToken` combined with `timeMin`/`timeMax` at all and requires the remaining parameters to match the
initial sync; Graph encodes `startDateTime`/`endDateTime` into the `deltaLink` and expects the exact link to
be replayed.
**Learned from.** `core/oauth/sync-token.ts` `resolveSyncTokenForWindow`; Google *Synchronize resources
efficiently*; Graph *event: delta*; the protocol's `DeltaSupport.windowBoundToCursor`.
**Honoured by.** `SyncCursor` already carries `scope: ListingScope`. `src/plan/cursor.ts` refuses to advance
a cursor whose `scope` is not identical to the scope the policy asked for, emitting
`reset{ reason: "scopeChanged" }`. A widened window becomes a full resync, never a quietly under-reporting
delta.
**Proved by.**
`tests/cursor/scope-binding.test.ts :: RECON-O26: advancing a narrow-scope cursor under a widened policy resets instead`;
`tests/cursor/scope-binding.test.ts :: RECON-O26: the same listing under its own scope advances normally`;
`tests/cursor/scope-binding.test.ts :: RECON-O26: a recurrence-expansion change is a scope change too`;
`tests/cursor/scope-binding.test.ts :: RECON-O26: a cursor minted for another calendar is never reused`.

### RECON-I19. A cursorLost listing carries no tombstones, and the resync that follows is what deletes

**Lesson.** The obvious reading of Google's guidance — *"a 410 should trigger a full wipe of the client's
store and a new full sync"* — is exactly the mass-deletion bug. The wipe is unnecessary and destroys the
baseline that lets the resync be diffed safely.
**Learned from.** Google *Handle API errors*; Nylas' and Nango's write-ups repeating the wipe advice;
protocol ledger entry 35.
**Honoured by.** `cursorLost` has no `events` field at all, so no diff basis exists; `removals.ts` returns
`[]` for it and `cursor.ts` returns `reset{ reason: "cursorLost" }`. Every other path that can reach a
tombstone is gated on the same `ListingAuthority` (RECON-I78), including the mirror-window retirement,
which review found could otherwise delete a drifted mirror from a `partial` or `cursorLost` listing. The subsequent full `snapshot` carries
a proven coverage window and deletes through RECON-I3, which is the only path that can.
**Proved by.**
`tests/cursor/cursor-lost.test.ts :: RECON-O2: a cursorLost listing plans no writes either`;
`tests/cursor/cursor-lost.test.ts :: RECON-O2: a cursorLost listing resets the cursor and says why`;
`tests/cursor/cursor-lost.test.ts :: RECON-O2: the cursor decision alone reaches reset without consulting the writes`.

### RECON-I20. Corrupt known state forces a resync; it never becomes a tombstone by omission

**Lesson.** When a stored row failed validation during a delta ingest, the engine abandoned the diff, reset
the token and forced a full sync — a delta diff against a partially unreadable baseline computes bogus
deletions. On a full ingest the invalid rows were removed only if the fetch did not report them.
**Learned from.** `ingest.ts` (`isDeltaSync && parseResult.failures.length > 0`);
`core/source/stored-event-state.ts` `buildInvalidStoredEventIdsToRemove`.
**Honoured by.** `KnownState` carries `events: readonly KnownEvent[]` and `corrupt: readonly
CorruptKnownRow[]` as separate fields. The implementation is **stricter** than the lesson: any corrupt row
at all — on every listing kind, not only a delta — forces `reset{ reason: "corruptKnownState" }` and
suppresses every tombstone in the plan, because a baseline we cannot fully read cannot support an absence
claim from any listing shape. (The ledger first described a weaker per-kind rule; review caught the
divergence and the stronger rule is the one kept.) Every corrupt row also appears in
`unresolved`. Parsing is the caller's job, so a corrupt row arrives as a value — the fail-loud rule applies
to invariants of our own (RECON-I27), not to aged data written by an older schema.
**Proved by.**
`tests/known-state/corrupt.test.ts :: RECON-O22: a delta against a corrupt baseline resets the cursor and says why`;
`tests/known-state/corrupt.test.ts :: RECON-O22: the corrupt row itself is reported, so it is not silently skipped`;
`tests/known-state/corrupt.test.ts :: RECON-O22: a snapshot against a corrupt baseline also refuses to infer deletions`;
`tests/known-state/corrupt.test.ts :: RECON-O22: a delta against a corrupt baseline plans zero tombstones`.

### RECON-I21. Ambiguity is a first-class outcome, never a guess and never a delete

**Lesson.** Stored rows with a null source uid were skipped by both removal branches; duplicate remote events
sharing a legacy UID were left alone rather than paired; orphan overrides were kept rather than attached to
an ambiguous master.
**Learned from.** `event-diff.ts` (`sourceEventUid === null` -> `return false`); tests *"does not guess
between duplicate remote events sharing a legacy UID"*, *"keeps orphan overrides and refuses to attach them
to ambiguous masters"*, *"does not attach same-UID overrides across source calendars"*.
**Honoured by.** `unresolvedReasons` includes `ambiguousIdentity` and `missingIdentity`. Ambiguity produces
no write, no tombstone and no mapping change. There is no "best guess" branch anywhere in `src/`.
**Proved by.**
`tests/identity/ambiguity.test.ts :: RECON-O24: an ambiguous identity produces no write, so neither copy overwrites the mirror`;
`tests/identity/ambiguity.test.ts :: RECON-O24: a duplicate-uid pair deletes neither`;
`tests/identity/ambiguity.test.ts :: RECON-O24: the ambiguity is reported rather than resolved by feed order`;
`tests/identity/ambiguity.test.ts :: RECON-O24: an ambiguous identity produces no write, so neither copy overwrites the mirror`.

### RECON-I22. Ties break on a content-derived total order, never on feed order

**Lesson.** An unordered publisher would otherwise delete and re-create the stored row on every poll.
Revision selection orders on SEQUENCE, then LAST-MODIFIED/DTSTAMP/CREATED, then the lowest slot signature.
**Learned from.** `parse-ics-events.ts` `selectGroupRevision`; tests *"drops the same copy whichever order
the feed lists the pair in"*, *"does not churn the stored row when the feed reorders the colliding events"*.
**Honoured by.** `src/state/dedupe.ts` folds observed events into a `Map` keyed by `sourceIdentityKey` and
resolves collisions on the revision rank, falling back to the fingerprint value as the final tiebreak so
the comparator is total and the survivor of an equal-rank collision does not depend on feed order. (The
comparator is local rather than `sync-ical`'s `compareEventRevisions`: an observed `RemoteEvent` carries a
single numeric `Revision`, not the SEQUENCE/DTSTAMP tuple that comparator ranks, so reusing it would mean
inventing fields. Review found the fingerprint tiebreak missing and it was added.) `src/plan/order.ts` sorts the finished plan by
`(sort instant, retire-before-write, identity key)`, so two runs over the same input produce byte-identical
plans and the applier never re-sorts.
**Proved by.**
`tests/order/permutation.test.ts :: RECON-O18: all 120 permutations of a five-event listing produce the same plan`;
`tests/order/permutation.test.ts :: RECON-O18: reordering the known state does not change the plan`;
`tests/order/permutation.test.ts :: RECON-O18: reordering the mappings does not change the plan`;
`tests/order/permutation.test.ts :: RECON-O19: three revisions of one identity apply the newest regardless of page order`;
`tests/order/permutation.test.ts :: RECON-O19: the surviving write is built from the highest revision, not the last in the array`.

### RECON-I23. Removes are ordered before writes at the same instant

**Lesson.** Applying an add before removing the copy occupying that slot makes the destination briefly show a
duplicate and, on providers that key on UID, makes the add fail outright.
**Learned from.** `operations.ts` `sortOperationsByTime`/`getOperationTypePriority`.
**Honoured by.** `comparePlannedWrites` is exported and documented as the plan's contract: instant ascending,
then `retire`/`delete` before `create`/`update`, then identity key. `Plan.writes` arrives already sorted, so
the applier may chunk it freely (RECON-I24) without re-sorting.
**Proved by.**
`tests/order/write-order.test.ts :: RECON-I23: at the same instant, a retire sorts before a create`;
`tests/order/write-order.test.ts :: RECON-I23: the plan arrives already sorted by that comparator`;
`tests/order/write-order.test.ts :: RECON-I23: the comparator is antisymmetric and reflexive`.

### RECON-I24. The plan holds no accumulator and imposes no cross-entry dependency

**Lesson.** A single large snapshot insert exceeded Postgres's bind-parameter ceiling and failed the whole
ingest; progress accounting carried across runs and double-counted.
**Learned from.** tests *"chunks a large snapshot so one statement cannot exceed the bind-parameter
ceiling"*, *"clears accumulated progress so totals do not carry across runs"*.
**Honoured by.** `Plan.writes` is an ordered list with no dependency beyond RECON-I23, so the applier may
chunk at any boundary. The one exception is deliberate and typed: `PlannedWrite.replace` (RECON-I25) is a
single entry. The plan carries no counters that survive it — `PlanDiagnostics` is built fresh per call, and
the package holds no module-level state at all.
**Proved by.**
`tests/plan/no-state.test.ts :: RECON-I24: a hundred consecutive plans over the same input are identical`;
`tests/plan/no-state.test.ts :: RECON-I24: a hundred consecutive plans over the same input are identical`;
`tests/plan/no-state.test.ts :: RECON-I24: no module under src declares module-level mutable state`.

### RECON-I25. A replace is one plan entry, because a half-applied replace orphans a real event

**Lesson.** If the delete succeeds and the recreate fails, the stale mapping must be kept so the next run
retries; the checkpoint must not be written when the operation aborts between the two halves. Dropping the
mapping early orphans a remote event nothing will ever clean up.
**Learned from.** `core/sync-engine/index.ts` `executeRemoteOperations`; tests *"keeps the stale mapping when
recreation fails after a successful delete"*, *"does not checkpoint the stale mapping when recreation aborts
after deletion"*, *"does not delete a remote UID that was recovered by an earlier add"*.
**Honoured by.** `PlannedWrite` is `single | replace`. The `replace` arm carries the `delete` intent and the
`create` intent in one value; there is no representation in which a planner emits the delete alone and the
applier records it independently. The atomic unit is explicit in the type, so the applier's checkpoint rule
follows from the shape rather than from a comment.
**Proved by.**
`tests/writes/replace-atomicity.test.ts :: RECON-O16: a representation change is planned as one replace entry`;
`tests/writes/replace-atomicity.test-d.ts :: RECON-O16: a replace missing its recreate does not typecheck`;
`tests/writes/replace-atomicity.test.ts :: RECON-O16: no plan expresses that delete independently of the recreate`.

### RECON-I26. Retire the delete identifier this listing gave you

**Lesson.** Mappings written before delete-ids existed store the iCalUID, which Google's delete endpoint
rejects, costing a second batch request per delete — real rate-limit budget. Reconciliation already listed
the remote copy, so its handle is in hand.
**Learned from.** `operations.ts` `resolveMappingDeleteId`; test *"uses remoteId as deleteIdentifier fallback
when pushResult has no deleteId"*.
**Honoured by.** `src/plan/tombstones.ts` and `src/plan/writes.ts` prefer the `DeleteHandle` from the matched
observed event and fall back to `mapping.destination.deleteHandle` only when no remote copy was matched.
**Proved by.**
`tests/writes/delete-handle.test.ts :: RECON-O17: with no destination listing the stored handle is the only one available`;
`tests/writes/delete-handle.test.ts :: RECON-O17: an observed mirror's own delete handle beats the mapping's stored one`;
`tests/writes/delete-handle.test.ts :: RECON-O17: an unmapped absence forgets the row rather than inventing a delete`.

### RECON-I27. Internal data fails loud; provider data fails soft

**Lesson.** A malformed part of a feed must not fail the whole feed, and a real deletion arriving in the same
payload as a malformed item must still be applied. But internally produced data that fails validation must
throw rather than silently degrade.
**Learned from.** commits `43292a9f` (#606), `2657805b` (#604); the repo's fail-loud rule; ICAL-I42.
**Honoured by.** `planReconciliation` never throws on anything reachable from a provider: bad observed items
become `unresolved` and the rest of the listing still plans. It throws `ReconcileInternalDataError` only when
one of our own invariants is broken — a `Mapping` whose destination calendar is not the policy's destination,
a `KnownEvent` with no identity, a `MappingSet` with two mappings for one identity.
**Proved by.**
`tests/plan/fail-loud.test.ts :: RECON-I27: a mapping pointing at a foreign destination calendar fails loud`;
`tests/plan/fail-loud.test.ts :: RECON-I27: two mappings claiming one source identity is our invariant, and it fails loud`;
`tests/plan/fail-loud.test.ts :: RECON-I27: the internal error names the invariant it broke`;
`tests/presence/withheld-is-present.test.ts :: RECON-O28: an item present as an event and withheld in the same payload is not deleted`.

### RECON-I28. Unsupported is reported, never reinterpreted

**Lesson.** THISANDFUTURE is reported rather than converted, because converting silently changes the meaning
of the whole tail of a series. RDATE series, floating UNTIL and unanchorable floating times are reported
rather than guessed.
**Learned from.** `parse-ics-events.ts`, `validate-recurrence-input.ts`; ICAL-I10, ICAL-I11.
**Honoured by.** `unresolvedReasons` separates `withheldBySource` (the source could not build it),
`unsupportedByDestination` (`Capabilities.recurrenceWrite`/`representableRange` refuse it),
`ambiguousIdentity`, `outsideProvenCoverage`, `staleRevision`, `corruptKnownState`,
`provenanceIndeterminate` and `missingIdentity`. The planner never coerces an unsupported shape into a
writable one.
**Proved by.**
`tests/unresolved/reasons.test.ts :: RECON-I28: an unsupported construct is reported, never coerced into a write`;
`tests/unresolved/reasons.test.ts :: RECON-I28: the reason set has eleven distinct members and no catch-all`;
`tests/unresolved/reasons.test.ts :: RECON-I28: an unsupported construct is reported, never coerced into a write`.

### RECON-I29. Every drop leaves a trace, because a drop reads downstream as a deletion

**Lesson.** Two independent comments in `packages/calendar` say this outright. Discard reasons are separated
by cause and counters are per-run, never cumulative; a healthy feed reports zero.
**Learned from.** `ingest.ts` `DiscardedSourceEventCounts`; commit `fdd9ba62` (#634); tests *"keeps discard
counters per-run, not accumulating across runs"*, *"reports a clean feed as having discarded nothing"*.
**Honoured by.** Nothing leaves `planReconciliation` unaccounted: every input identity ends in exactly one of
`writes`, `tombstones`, `unresolved`, `conflicts`, or the explicitly-converged set. A closure test asserts
that partition exhaustively. Being pure, the package reports; the caller does the `widelog.error`. Review
found four drops with no trace and each now has one: an `outOfScope` removal (`removalOutOfScope`), a
removal whose uid names several rows and whose id names none (`unmatchedRemoval`), a pairing refusal
(`pairingCeilingExceeded`), and a within-batch duplicate collapsed by dedupe
(`PlanDiagnostics.supersededObservations`, a counted sample rather than an unresolved item, because a
duplicate that lost to a higher revision is not an identity left undecided).
**Proved by.**
`tests/plan/closure.test.ts :: RECON-I29: every known identity is accounted for somewhere`;
`tests/state/dedupe.test.ts :: RECON-I36: a collapsed duplicate is counted in the plan's diagnostics`;
`tests/deletion/delta-authority.test.ts :: RECON-O3: an outOfScope removal leaves a trace instead of vanishing`;
`tests/deletion/delta-authority.test.ts :: RECON-O3: a removal whose uid names several rows and whose id names none is unresolved`;
`tests/hygiene/ledger-citations.test.ts :: RECON-I29: every cited test name exists verbatim in the file that is cited`;
`tests/plan/closure.test.ts :: RECON-I29: a healthy input yields empty arrays everywhere, not a silent drop`.

### RECON-I30. Diagnostic samples are capped by count AND by bytes, beside an uncapped count

**Lesson.** An uncapped identifier list pushed the log line past what the pipeline keeps and took the counters
with it — losing the numbers that prove no mass deletion happened.
**Learned from.** `ingest.ts` `WIDE_EVENT_LIST_LIMIT`/`WIDE_EVENT_LIST_MAX_LENGTH`;
`ingest-wide-event-list-bounds.test.ts`.
**Honoured by.** `src/plan/diagnostics.ts` builds the protocol's `BoundedSample { sample, total }` under
`PlanLimits.sampleCount` and `PlanLimits.sampleBytes`. `total` is always exact even when `sample` is
truncated.
**Proved by.**
`tests/plan/diagnostics-bounds.test.ts :: RECON-L7: a hundred thousand unresolved items do not produce a hundred thousand samples`;
`tests/plan/diagnostics-bounds.test.ts :: RECON-L7: the byte ceiling binds even when the count ceiling would not`;
`tests/plan/diagnostics-bounds.test.ts :: RECON-L7: the total stays exact even though the sample is capped`.

### RECON-I31. Reconciliation must converge, proved as a fixed point over the applied state

**Lesson.** Several convergence bugs only appeared on the second poll. Idempotence must be proved by
re-running the planner over the post-apply state, not by comparing two plans.
**Learned from.** tests *"is idempotent once the plan has been applied"*, *"stays converged when the same
unrepresentable delta replays"*, `vfy-shaping-fixed-point.test.ts`, `representable-range-idempotence.test.ts`.
**Honoured by.** The test suite carries one `applyPlan` test helper that mutates `known` and `mappings` the
way the real applier would, and every reconcile test asserts `plan -> apply -> plan == empty`. This is the
headline property, run as a table over every degenerate shape.
**Proved by.**
`tests/convergence/fixed-point.test.ts :: RECON-O20: ${name} converges after one application`
(shapes: zero-duration, inverted range, all-day at a non-UTC boundary, recurring master anchored outside the
window, withheld item, unresolved item, conflicted mapping, re-identified occurrence, replaced mirror);
`tests/convergence/fixed-point.test.ts :: RECON-O20: at least one of the nine shapes has a non-empty first plan`;
`tests/convergence/fixed-point.test.ts :: RECON-O20: a mirror we already own and already agree with is never rewritten`.

### RECON-I32. A degenerate range is a legitimate present event

**Lesson.** RFC 5545 §3.6.1 requires DTEND > DTSTART and Google rejects a non-positive span, so degenerate
ranges are stored as stated and widened only at the destination edge. Every layer that judged a range by its
end alone dropped them, producing a permanent add/delete cycle.
**Learned from.** `core/events/time-range.ts` `POINT_IN_TIME_DURATION_MS`; commit `b057d2e0` (#616); the
degenerate-range test family; test *"admits every degenerate event whose instant lies inside the sync
window"*.
**Honoured by.** `sync-reconcile` owns no window predicate. It calls `policy.withinWindow`, whose default is
`sync-ical`'s `withinTimeWindow` — the one predicate every layer shares (RECON-I33). A destination widening
is invisible to the source side by RECON-I11.
**Proved by.**
`tests/convergence/fixed-point.test.ts :: RECON-O20: at least one of the nine shapes has a non-empty first plan`;
`tests/convergence/fixed-point.test.ts :: RECON-O20: an indeterminate event does not oscillate between runs`;
`tests/convergence/fixed-point.test.ts :: RECON-O20: a mirror we already own and already agree with is never rewritten`.

### RECON-I33. One window predicate, injected, never redefined

**Lesson.** `packages/calendar` shipped four diverged private copies of the window predicate in one change,
and each copy that judged by the end alone dropped degenerate ranges. Every layer applying a sync window must
use the same predicate or an event survives one stage and not the next.
**Learned from.** commit `b057d2e0` (#616); `overlapsRepresentableTimeWindow`.
**Honoured by.** `ReconciliationPolicy.withinWindow: WindowMembership` — the predicate arrives as an
argument, as the brief requires of every dependency. `src/policy.ts` is the only file in `src/` that imports
`sync-ical`, and only to offer `defaultWindowMembership = withinTimeWindow`. There is no second membership
test in `src/`; a hygiene test greps for one.
**Proved by.**
`tests/hygiene/one-predicate.test.ts :: RECON-I33: no module under src/plan re-derives window membership`;
`tests/hygiene/one-predicate.test.ts :: RECON-I33: only the policy module imports sync-ical for a value`;
`tests/hygiene/one-predicate.test.ts :: RECON-I33: a predicate that admits nothing produces no window-driven tombstone`.

### RECON-I34. A recurring item's window membership is judged on its occurrences, never on its anchor

**Lesson.** A master rule whose DTSTART is outside the window still generates occurrences inside it; the
window-prune path explicitly skips any stored event carrying a recurrence rule.
**Learned from.** `ingest.ts` (`if (!event.recurrenceRule && !overlapsTimeWindow(...))`); tests *"does not
flag a series whose occurrences all fall outside the window"*, *"does not truncate an unbounded series two
years after its original DTSTART"*.
**Honoured by.** `src/plan/tombstones.ts` exempts any identity whose content carries a `recurrence` payload
from `outsideMirrorWindow` retirement; the mirror window prunes materialised occurrences only. The planner
never expands a rule — expansion belongs upstream (ICAL-I51).
**Proved by.**
`tests/window/recurrence-exemption.test.ts :: RECON-O30: a master with DTSTART two years early is not retired`;
`tests/window/recurrence-exemption.test.ts :: RECON-O30: nor is it reported as outside proven coverage`;
`tests/window/recurrence-exemption.test.ts :: RECON-O30: the series' absence from a snapshot still tombstones it, exemption is about the window only`.

### RECON-I35. An occurrence that changes identity within its series is a reassignment, not delete + add

**Lesson.** The engine paired newly-unmapped occurrences against newly-unmatched mappings owned by the same
event state, ordered by slot, and split the result into database-only reassignments (remote state verifiably
unchanged) and remote reassignments. Without it, one removed legacy occurrence shifted every later mapping
and rewrote the whole series.
**Learned from.** `operations.ts` `pairReidentifiedMaterializedOccurrences`; tests *"does not shift later
recurring mappings when one legacy occurrence was removed"*, *"keeps recurring siblings while one provider
occurrence changes and moves"*.
**Honoured by.** `src/plan/reassignment.ts` produces a distinct outcome from tombstone-plus-write, and takes
it only when the remote state is verifiably unchanged — both the mirror fingerprint and the availability
must be present and equal. Pairing is within one owning series id, sorted by slot, and is `O(n log n)`
(RECON-I42).
**Proved by.**
`tests/reassignment/occurrences.test.ts :: RECON-O34: one removed occurrence retires exactly one mirror`;
`tests/reassignment/occurrences.test.ts :: RECON-O34: a reassignment onto a mirror the user edited is a conflict, not an update`;
`tests/reassignment/occurrences.test.ts :: RECON-O34: an untouched mirror still takes the reassignment`;
`tests/reassignment/occurrences.test.ts :: RECON-O34: the retired mirror is the one that belonged to the removed occurrence`.

### RECON-I36. Within one batch a provider may report the same occurrence several times

**Lesson.** Only the final version may be applied. Deduplication keys on provider id when present and falls
back to a storage instance key, last-write-wins per key, before any diff runs.
**Learned from.** `event-diff.ts` `deduplicateIncomingEvents`; tests *"applies only the final version when a
provider occurrence changes repeatedly in one delta"*, *"deduplicates remote events with same identity key"*.
**Honoured by.** `src/state/dedupe.ts` runs before anything else and guarantees at most one observed item per
`sourceIdentityKey`. "Final" is decided by revision order (RECON-I22), not by array position, so a reordered
page cannot change the answer. The planner asserts the invariant rather than assuming it.
**Proved by.**
`tests/order/permutation.test.ts :: RECON-O19: the surviving write is built from the highest revision, not the last in the array`;
`tests/order/permutation.test.ts :: RECON-O19: the surviving write is built from the highest revision, not the last in the array`;
`tests/state/dedupe.test.ts :: RECON-I36: the survivor is the highest revision, not the last in the array`.

### RECON-I37. An unusable newest revision withholds the identity; the older one never wins

**Lesson.** Letting the previous revision win syncs the instance at a stale time — a silent revert of a user's
edit. The stored row is left untouched and the withholding is reported on every subsequent run without
churning.
**Learned from.** `parse-ics-events.ts` `collectStaleRevisions`; tests *"never reverts a stored event to the
time the publisher moved it away from"*, *"keeps reporting the discard on every later run and never churns
the row"*.
**Honoured by.** Revision comparison is monotonic: a write is never planned from an observed event whose
revision is below the known state's. It becomes `Unresolved{ reason: "staleRevision" }` and the known state
is left exactly as it is. `sync-ical` already withholds the whole UID upstream (ICAL-I7); this is the
second line of defence, because a delta provider can also deliver an out-of-order page.
**Proved by.**
`tests/writes/stale-revision.test.ts :: RECON-O23: an out-of-order page below the known revision plans no write`;
`tests/writes/stale-revision.test.ts :: RECON-O23: the stale delivery is reported as staleRevision`;
`tests/writes/stale-revision.test.ts :: RECON-O23: the stale delivery does not tombstone the identity either`.

### RECON-I38. All-day-ness is resolved by one shared predicate before any comparison

**Lesson.** All-day ranges live on the UTC day grid; all-day-ness must be derived consistently, and a 24-hour
timed event at a non-midnight boundary is not all-day. Getting this wrong drifts an all-day event a day per
sync between two providers.
**Learned from.** `core/events/time-range.ts` `floorToUtcDay`/`ceilToUtcDay`; commit `82799c5b` (#602);
tests *"does not treat non-midnight 24-hour timed events as all-day"*.
**Honoured by.** The protocol's `EventTime` is already `timed | allDay` — a discriminant, not an inferred
flag — and `sync-ical`'s `resolveIsAllDay` decided it upstream. `sync-reconcile` reads the discriminant and
never re-derives it, so the two sides cannot disagree.
**Proved by.**
`tests/window/all-day.test.ts :: RECON-I38: a 24h non-midnight event is not treated as the all-day one`;
`tests/window/all-day.test.ts :: RECON-I38: a 24h non-midnight event is not treated as the all-day one`;
`tests/window/all-day.test.ts :: RECON-I38: a settled all-day event plans no write`.

### RECON-I39. A no-op run may still need to flush

**Lesson.** When the event diff was empty the engine still wrote if there was a new cursor, a new content
snapshot or new coverage — otherwise a delta source re-fetches the same page forever, or coverage never
widens. When there was genuinely nothing to record it opened no transaction at all.
**Learned from.** `ingest.ts` empty-diff branch; tests *"flushes a changed snapshot even when the event set is
already in sync"*, *"does not flush when there are no changes"*.
**Honoured by.** `Plan` carries `cursor: CursorDecision` and `coverage: ProvenCoverage` as fields, so
"nothing to write but something to record" is a distinct, typed state the applier reads directly. An
"empty" plan is not the same value as a no-op plan, and no array length has to be inspected to tell them
apart (RECON-I17).
**Proved by.**
`tests/cursor/independence.test.ts :: RECON-O25: an unchanged listing carrying a new cursor still advances it`;
`tests/plan/no-op.test.ts :: RECON-I39: a no-op delta still carries a cursor decision`;
`tests/plan/no-op.test.ts :: RECON-I39: a no-op snapshot still carries the coverage it proved`.

### RECON-I40. Divergence is three-state, and values never leave the process

**Lesson.** A successful push with no echo counts as uncomparable, never as a silent zero; the absence of an
echo is a distinct third state, not agreement. Only booleans and lengths are logged.
**Learned from.** `core/events/push-echo.ts`; tests *"counts a successful push with no echo as uncomparable,
never as a silent zero"*, *"adds no fields at all to a clean push with no divergence"*.
**Honoured by.** The three-state half of this lesson is **not applicable here** and is recorded as such: the
protocol's `EchoVerdict` (`matched | diverged | notObserved`) describes the outcome of a write we performed,
and this package never performs or observes a write outcome — it plans. Its own three-state analogue is
`ObservedState` (`sourceOnly | bothSides`) plus `MirrorIndex.listed`: with no destination listing the mirror
is *uncomparable*, and `decideMappedWrite` raises no mirror conflict rather than reading absence as
agreement. The half that does apply is the logging rule: `PlanDiagnostics` carries counts and capped
identifier samples only — never a title, a description or a
location. A hygiene test asserts no user-supplied text field reaches `PlanDiagnostics`.
**Proved by.**
`tests/plan/diagnostics-bounds.test.ts :: RECON-I40: the diagnostics carry identifiers and counts only, never content`;
`tests/plan/diagnostics-bounds.test.ts :: RECON-I40: the diagnostics carry identifiers and counts only, never content`.

### RECON-I41. Reconcile is pure so that it is safe to call from inside a transaction

**Lesson.** The ingest engine had to stop calling `widelog` from inside a pooled-driver callback, because a
pooled driver invokes the callback in the async context of whoever released the connection and telemetry
landed on a foreign wide event. Remote I/O stays outside database transactions.
**Learned from.** `ingest.ts` `measureDiff` and its comment; commit messages *"keep remote I/O outside
database transactions"*.
**Honoured by.** Zero I/O, zero telemetry, zero clock. This is not style: a planner that logged would be
unsafe to call from inside a transaction callback, and a planner that awaited would be a lockup surface.
Enforced by `RECON-L1` and `RECON-L3` rather than by convention.
**Proved by.**
`tests/hygiene/purity.test.ts :: RECON-L1: no export is declared async and the planner returns a plain value`;
`tests/hygiene/purity.test.ts :: RECON-L1: the planner completes rather than handing back a pending seam`;
`tests/hygiene/purity.test.ts :: RECON-L3: planning never reads the ambient clock`.

### RECON-I42. Every iteration is bounded in the input size, and the bound is proved

**Lesson.** The product has repeatedly shipped hangs, and the recurrence budget exists because one
pathological series could push a whole calendar into permanent backoff. A pure planner cannot deadlock but it
can wedge: a quadratic pairing loop on adversarial input is this package's form of the missing ceiling.
**Learned from.** `core/utils/backoff.ts`; `findSourceEventsExceedingRecurrenceBudget`; ICAL-I43; the brief's
lockup obsession.
**Honoured by.** Every lookup is a `Map` built once; there is no nested scan over `known` or `mappings`.
Reassignment pairing sorts within one owning series and walks the two sorted lists once. `PlanLimits` bounds
the sample sizes and the reassignment pairing width, and exceeding a bound is a typed `unresolved` outcome
(`pairingCeilingExceeded`, one per unpaired mapping and one per unpaired observation), never a slow success
and never a degradation into delete-plus-create: the mappings the refusal left unpaired are shielded from
tombstoning, and the observations it left unpaired are not created, for that run (RECON-L10).
Refusal only applies when both sides are non-empty, so a mass deletion with nothing to pair against is
still planned normally. Nothing recurses.
**Proved by.**
`tests/limits/pairing-ceiling.test.ts :: RECON-L4: a refused ceiling is a typed unresolved outcome, never a delete and recreate`;
`tests/limits/pairing-ceiling.test.ts :: RECON-L4: quadrupling the input does not sixteen-fold the comparison count`;
`tests/limits/pairing-ceiling.test.ts :: RECON-L5: a degenerate order where every pair compares equal still terminates`;
`tests/limits/pairing-ceiling.test.ts :: RECON-L4: pairing completes inside one scheduler tick, so it cannot be awaiting anything`;
`tests/limits/large-state.test.ts :: RECON-L6: a hundred thousand known events against an empty listing completes`;
`tests/limits/large-state.test.ts :: RECON-L6: doubling the state doubles the window probes rather than squaring them`;
`tests/limits/deep-series.test.ts :: RECON-L8: a ten-thousand-deep override chain returns a plan rather than blowing the stack`.

### RECON-I43. Never `Bun.sleep`, and no timer may be armed

**Lesson.** `Bun.sleep` is a native primitive `vi.useFakeTimers` cannot patch; every sleep in this repo is
`setTimeout` for exactly that reason, and a commit exists to undo the CI cost of getting it wrong.
**Learned from.** commit `34dc5079` *perf(tests): stop the backoff and tzdata suites burning real wall time
(#806)*; `core/utils/backoff.ts`; ICAL-I44.
**Honoured by.** No `Bun.sleep` anywhere in `src/` or `tests/`. The package arms no timer at all — the
stronger guarantee — asserted under fake timers.
**Proved by.**
`tests/hygiene/no-bun-sleep.test.ts :: RECON-L2: no file under src reaches for the unfakeable sleep primitive`;
`tests/hygiene/no-bun-sleep.test.ts :: RECON-L2: no file under tests reaches for the unfakeable sleep primitive`;
`tests/hygiene/no-bun-sleep.test.ts :: RECON-L2: a full plan schedules no microtask continuation either`.

### RECON-I44. The ambient clock and the ambient timezone are never read

**Lesson.** Durations must come from a monotonic clock and must never be differenced from a total; wall clock
steps backwards and forwards in production. Separately, `packages/calendar` pins `TZ=UTC` because otherwise
wall-time tests pass or fail by machine.
**Learned from.** `core/sync-engine/index.ts` (`sync.reconcile.duration_ms` comment); tests *"keeps the
reconcile total and the phases honest when the clock steps backwards"*; ICAL-I45.
**Honoured by.** The brief forbids a clock here, which is the strongest form of honouring it. Any
now-dependent decision — is this window in the past? — arrives as a value on the policy. The test script is
`TZ=UTC bun x --bun vitest run` and one suite re-runs a plan under a non-UTC ambient zone.
**Proved by.**
`tests/hygiene/purity.test.ts :: RECON-L3: planning mutates none of its four arguments`;
`tests/hygiene/purity.test.ts :: RECON-L3: planning never reads the ambient clock`;
`tests/hygiene/purity.test.ts :: RECON-I44: the plan is identical under UTC and under a zone fourteen hours ahead`.

---

## Not applicable to sync-reconcile

Each of these is a real lesson from `packages/calendar` that this package deliberately does not carry.
Recorded so their absence reads as a decision, with the condition that would re-open it.

### RECON-I45. Retry ceilings, capped `Retry-After`, abortable sleeps

`withBackoff` caps attempts, caps the delay even when the provider disagrees, and ends with an explicit
unreachable throw; `abortableSleep` rejects if the signal is already aborted and cleans up on both paths
(`core/utils/backoff.ts`).
**Not applicable.** `planReconciliation` awaits nothing, so there is no runtime loop to bound. The applicable
residue is RECON-I42: internal iteration must be provably finite in the input size. The package exports no
timer, sleep or signal.
**Re-open condition.** If any export here ever becomes `async`, it inherits this entry verbatim. `RECON-L1`
is the tripwire that makes adding one impossible to do quietly.

### RECON-I46. Single-flight coalescing, lock and lease discipline

The in-flight map entry is removed in `.finally` and only if the stored promise is still the same task;
followers join the leader's promise and receive its rejection rather than hanging. Locks are acquired in a
deterministic sorted order over a de-duplicated key set, on one connection, inside a transaction carrying
`statement_timeout` and `idle_in_transaction_session_timeout` (`core/oauth/refresh-coordinator.ts`,
`core/source/ingest-lock.ts`).
**Not applicable.** A pure planner holds no lock and coalesces nothing. Inventing an internal cache or a
memoisation lease to satisfy the lockup brief would import the hazard gratuitously; caching belongs in the
caller. The transferable rule *is* adopted: every set the planner iterates is sorted deterministically before
it produces output (RECON-I22), so two callers holding different locks produce identical plans from identical
inputs.

### RECON-I47. Deadlines and merged abort signals on outbound awaits

Every outbound await needs a deadline and a composed abort signal (`fetch-with-timeout.ts`).
**Not applicable.** No outbound anything. `OperationContext` carries `signal`, `now`, `deadline` and
`retryBudget` and belongs to the provider adapters, not to the planner. That the planner cannot see a
deadline is the point: it cannot spend one.

### RECON-I48. Redirect ceilings, `Authorization` withholding, quota acquisition inside the retry

Transport concerns (`utils/safe-fetch.ts`; protocol ledger entries 21, 23, 48).
**Not applicable.** Different package. Recorded so the transport package inherits them.

### RECON-I49. Timezone resolution, DST folds, VTIMEZONE synthesis

A wall time in a fall-back fold names two instants and RFC 5545 gives no way to disambiguate; a DATE-valued
series is floating per §3.3.10 and must expand on the dates it names.
**Not applicable, and forbidden.** Instant resolution is `sync-ical`'s job. `sync-reconcile` consumes already
resolved absolute instants, never parses a TZID, never touches tzdata and never re-derives an occurrence
start. Any timezone logic appearing under `packages/sync-kit/reconcile` is a layering violation and the
review should reject it. `tests/hygiene/one-predicate.test.ts` greps for it.

### RECON-I50. Comparing serialised text

Comparing a TZID wall time against a UTC instant lexically is meaningless and let a genuinely inverted
resource pass a guard.
**Not applicable as a hazard, adopted as a prohibition.** Reconcile compares instants and opaque fingerprint
and version tokens. It never compares serialised ICS text, and it never re-hashes content — both
fingerprints arrive as inputs (RECON-I12).

### RECON-I51. Recurrence expansion and occurrence budgets

Materialising a series is expensive and must be bounded.
**Not applicable.** Reconcile receives either a rule-bearing master or already-materialised occurrences and
never expands. The budget is enforced upstream and surfaces here as
`withheld{ reason: "recurrenceBudgetExceeded" }`, which RECON-I6 keeps *present*.

### RECON-I52. Destination representational limits

Google refuses a zero-duration event; Graph refuses end-before-start; CalDAV requires a strictly later DTEND.
**Not applicable as arithmetic.** The planner does not widen or clamp anything. It reads
`Capabilities.representableRange` to decide whether an item is writable at all
(`unresolved{ reason: "unsupportedByDestination" }`); the shaping itself belongs to
`CalendarProvider.normalize`, which is what produces the `MirrorFingerprint` the planner compares
(RECON-I12).

### RECON-I53. Batched writes and bind-parameter ceilings

A single large snapshot insert exceeded Postgres's parameter limit and failed the whole ingest.
**Not applicable as behaviour, adopted as a constraint on the type.** The planner performs no write. Its
obligation is to emit a list the applier may chunk anywhere, which is RECON-I24.

### RECON-I54. Wide events, monotonic durations, phase attribution

Durations must come from a monotonic clock and must never be differenced from a total.
**Not applicable.** No telemetry is emitted here (RECON-I41). The plan is a value the caller may log; the
caller owns the wide event and the clock.

---

## Dependencies taken and rejected

### RECON-I55. Taken: `@keeper.sh/sync-protocol` (workspace)

Every type this package speaks — `ChangeListing`, `WriteIntent`, `ObservedPrecondition`, `RemoteEvent`,
`Capabilities`, `TimeWindow`, `WindowMembership`, `BoundedSample`, `assertNever` — is already defined there
and is **not redefined here**. The protocol had already made the two decisions this package most depends on:
non-snapshot listings carry no `coverage` field, and `update`/`delete`/`retire` carry a required
`ObservedPrecondition`. Reconcile inherits both guarantees rather than restating them.

### RECON-I56. Taken: `@keeper.sh/sync-ical` (workspace), imported in exactly one file

`src/policy.ts` imports `withinTimeWindow` to offer `defaultWindowMembership`, and
`compareEventRevisions` for the dedupe tiebreak. Nothing under `src/plan/` imports it: the predicate arrives
on the policy, per the brief's rule that dependencies arrive as arguments. The dependency exists so the
package ships the *correct* default (RECON-I33) and so the tests run against the real predicate rather than a
stub. `canonicalEventFingerprint` is **not** called here — fingerprints are inputs (RECON-I12).

### RECON-I57. Rejected: ical.js, ts-ics, rrule, tsdav, node-ical

All are either already rejected by `sync-ical` (ICAL-I53–I55) or belong to a transport package. Reconcile
must import none of them. The moment it parses a TZID or expands an RRULE it has duplicated `sync-ical`, and
two copies will diverge — which is precisely the failure mode of #616, where one window predicate became
four.

### RECON-I58. Rejected: fast-check

The tempting properties are order-independence and fixed-point convergence, and fast-check integrates with
vitest cleanly. Rejected for consistency with ICAL-I59 and because the properties here are *finite*: the
order-independence obligation is all 120 permutations of a five-event listing, enumerated exhaustively, which
is a stronger statement than a sampled generator makes, and reproducible without a seed in the failure
message. The fixed-point obligation is a table over nine named degenerate shapes, each of which is a
regression from a real incident and deserves a name in the output rather than a generated counterexample.
**Re-open condition.** If the reassignment pairing grows a genuinely combinatorial input space, generated
input beats enumeration and this should be revisited.

### RECON-I59. Rejected: `fast-json-stable-stringify`, RFC 8785 (JCS), and any hashing here

`packages/calendar` hand-rolls a canonical subset *and* depends on `fast-json-stable-stringify` — two
implementations of one idea. `sync-ical` replaced both with a closed field-order tuple (ICAL-I33, ICAL-I57).
`sync-reconcile` hashes nothing at all: both fingerprints are inputs. A third canonicalisation here would be
a third thing to keep in agreement.

### RECON-I60. Rejected: `temporal-polyfill`

Temporal reached Stage 4 in March 2026 and ships natively in Node 26 and Deno, but
`bun -e 'typeof Temporal'` prints `undefined` on this repo's Bun 1.3.14 — verified in this worktree, not
taken on trust. Even if it shipped, this package does no calendar arithmetic: it compares absolute instants
and opaque tokens. Epoch comparison is sufficient and Temporal would buy nothing.

### RECON-I61. Taken from the platform, not from a dependency: `Map.groupBy`, `Array.prototype.toSorted`

Both are present on Bun 1.3.14 (verified). `Map.groupBy` replaces the hand-rolled accumulate-into-a-Map loop
that `packages/calendar` and `sync-ical` both wrote by hand, and `toSorted` keeps the sorting paths
non-mutating, which matches the repo's functional-construction preference. No lodash, no immer, no
immutable.js. Rejected from Bun: `Bun.sql` and `bun:sqlite` (no database here), `Bun.hash` and
`Bun.CryptoHasher` (nothing is hashed here), and Bun's own test runner — the repo convention is
`bun x --bun vitest run`, because bare `bun test` is the wrong runner and produces bogus
*"vi.hoisted is not a function"* errors. Bun's real contribution to this package is running TypeScript
sources with no build step, which is what makes the source-consumed package idiom work.

### RECON-I62. Process

`bun install` in the worktree first. Tests run as `TZ=UTC bun x --bun vitest run`. turbo caches, so the only
real verdict is `bunx turbo run test lint types --force`. oxlint runs with the restriction category on: no
console, **no ternaries anywhere**, `eqeqeq`. No comments except an external constraint with a citation. No
type assertions, no `any`, no non-null `!`, no `@ts-ignore`; `as const` and `satisfies` only. Switches over
discriminated unions end in `assertNever`. Guard clauses, no `else` after a return. No defect claim without a
test that fails first.

---

## The test id scheme

Every test is named `RECON-<series><n>: <what it proves>`, and the **Proved by** lines above cite that exact
string so the ledger can be walked against the suite by grep.

- `RECON-I<n>` — the ledger entry the test honours, one for one.
- `RECON-O<n>` — an **overwrite** obligation: a write, a deletion or a fingerprint that must not move. Each
  must fail before its guard exists.
- `RECON-L<n>` — a **lockup** obligation: a bound, a ceiling, or the absence of a timer, a clock or a promise.

### RECON-O index — the overwrite family

Each line names the failure it prevents and how the test forces it.

- `RECON-O1` — tests/deletion/no-wipe.test.ts — *a partial listing deletes the calendar.* Forced by a
  `partial` listing whose `events` omit every known event; a set-difference implementation tombstones all of
  them.
- `RECON-O2` — tests/cursor/cursor-lost.test.ts, tests/deletion/no-wipe.test.ts — *a 410 wipes the store.*
  Forced by a `cursorLost` listing with a fully populated `known`; the naive "410 means full wipe" advice
  tombstones everything. Also forced through the mirror-window retirement path, which reached a deletion
  without consulting the listing kind at all until RECON-I78.
- `RECON-O3` — tests/deletion/delta-authority.test.ts — *a delta page's omissions read as deletions.* Forced
  by a delta listing that reports one removal and omits four known events.
- `RECON-O4` — tests/coverage/proven-coverage.test.ts — *absence outside proven coverage deletes.* Forced by
  running identical inputs twice, once under `unproven` and once under `proven`, asserting zero then one.
- `RECON-O5` — tests/coverage/proven-coverage.test.ts — *a mapping between recorded coverage and the
  requested edge is deleted or re-added.* Forced by placing a known event in exactly that gap.
- `RECON-O6` — tests/coverage/axes.test.ts — *a wide future range licenses a historic deletion.* Forced by
  proving only the future axis and placing one absence on each axis.
- `RECON-O7` — tests/deletion/two-windows.test.ts — *the requested window is mistaken for the authoritative
  one and a narrow destination prunes a shared baseline.* Forced by an event outside the mirror window but
  inside proven coverage: it must retire the mirror and keep the source row.
- `RECON-O8` — tests/presence/withheld-is-present.test.ts — *a stalled series is mass-deleted then
  mass-re-added.* Forced by withholding the same item on ten consecutive polls and asserting every plan is
  empty.
- `RECON-O9` — tests/writes/precondition-required.test-d.ts — *an unconditional overwrite.* Forced with
  `@ts-expect-error` on an update and a delete constructed without a precondition.
- `RECON-O10` — tests/writes/stale-precondition.test.ts — *a silent clobber of a newer remote version.*
  Forced by a mapping recording version `v1` against an observed `v2`.
- `RECON-O11` — tests/writes/stale-precondition.test.ts — *every conflict collapses to "changed" and becomes
  undiagnosable.* Forced by a table over all six causes asserting distinct classifications.
- `RECON-O12` — tests/writes/idempotent-create.test.ts — *a duplicate real calendar event.* Forced by
  replanning after the create landed, and again with the mapping deliberately missing.
- `RECON-O13` — tests/provenance/echo.test.ts — *our own write is mirrored back into the source.* Forced by
  an observed source event stamped `ours` whose content differs from the mapping.
- `RECON-O14` — tests/provenance/echo.test.ts — *another installation's mirror is deleted as an orphan.*
  Forced by an `ours` event carrying a foreign `InstallationId`.
- `RECON-O15` — tests/provenance/echo.test.ts — *an unattributable event is deleted.* Forced by an
  `indeterminate` destination event with no mapping.
- `RECON-O16` — tests/writes/replace-atomicity.test.ts, .test-d.ts — *a delete lands, the recreate fails, and
  the mapping is already gone.* Forced by asserting no plan expresses the delete independently.
- `RECON-O17` — tests/writes/delete-handle.test.ts — *a legacy iCalUID is sent to a delete endpoint that
  rejects it.* Forced by a mapping whose stored handle differs from the observed one.
- `RECON-O18` — tests/order/permutation.test.ts — *an unordered publisher churns a row every poll.* Forced by
  all 120 permutations of a five-event listing, compared byte-for-byte.
- `RECON-O19` — tests/order/permutation.test.ts — *a repeated occurrence in one delta applies a stale
  version.* Forced by three revisions of one identity in ascending and descending order.
- `RECON-O20` — tests/convergence/fixed-point.test.ts — *a forever-loop that writes to a real calendar every
  run.* Forced for nine named degenerate shapes by `plan -> apply -> plan`, asserting the first plan is
  non-empty and the second and third are empty.
- `RECON-O21` — tests/fingerprints/*.test.ts, .test-d.ts — *a destination's own rewrite is read as a user
  edit.* Forced by CRLF, trailing-space, sub-second and availability-coercion echoes, and by a type test that
  the two fingerprint brands are not comparable.
- `RECON-O22` — tests/known-state/corrupt.test.ts — *a delta diff against an unreadable baseline computes
  bogus deletions.* Forced by one corrupt row alongside four healthy ones.
- `RECON-O23` — tests/writes/stale-revision.test.ts — *a user's edit is silently reverted.* Forced by an
  out-of-order page delivering a lower revision than the known state.
- `RECON-O24` — tests/identity/ambiguity.test.ts — *the planner guesses between two events sharing one UID.*
  Forced by a duplicate-UID pair with no distinguishing recurrence identity.
- `RECON-O25` — tests/cursor/independence.test.ts — *a delta source re-fetches the same page forever.* Forced
  by an unchanged listing carrying a new cursor.
- `RECON-O26` — tests/cursor/scope-binding.test.ts — *a widened window reuses a narrower cursor and leaves the
  new span permanently unpopulated.* Forced by advancing the same listing under a widened `ListingScope`.
- `RECON-O27` — tests/cursor/independence.test.ts, .test-d.ts — *a superseded run writes a sync token.*
  Forced by asserting the write set typechecks and applies without the cursor field.
- `RECON-O28` — tests/presence/withheld-is-present.test.ts — *one malformed item suppresses a real deletion in
  the same payload.* Forced by a listing carrying both.
- `RECON-O29` — tests/identity/delimiter.test.ts — *event text containing the delimiter merges two
  identities.* Forced by two identities whose fields concatenate identically under a `|` join.
- `RECON-O30` — tests/window/recurrence-exemption.test.ts — *a master anchored before the window is retired
  and its in-window occurrences vanish.* Forced by a master with DTSTART two years before the window.
- `RECON-O31` — tests/writes/concurrent-writers.test.ts — *two writers clobber each other.* Forced by
  building two plans from one base state and applying both in sequence.
- `RECON-O32` — tests/state/observed.test-d.ts — *an orphan mirror is retired on the strength of a
  destination we never listed.* Forced by a type test that `sourceOnly` exposes no destination listing.
- `RECON-O33` — tests/identity/identity-is-not-content.test.ts — *a content edit becomes delete + create and
  loses RSVPs, conferencing links and provider ids.* Forced by mutating every content field of a known event.
- `RECON-O34` — tests/reassignment/occurrences.test.ts — *one removed legacy occurrence rewrites the whole
  series.* Forced by removing an early occurrence from a ten-occurrence mapped series.

### RECON-L index — the lockup family

- `RECON-L1` — tests/hygiene/purity.test.ts — *an I/O or telemetry seam appears inside a planner called from
  within a database transaction.* Forced by reflecting over every export and asserting none is an
  `AsyncFunction` and no return value is a thenable.
- `RECON-L2` — tests/hygiene/no-bun-sleep.test.ts — *a sleep `vi.useFakeTimers` cannot patch burns real CI
  wall time, or a timer is left armed.* Forced by a source grep plus `vi.getTimerCount() === 0` after a full
  plan under fake timers.
- `RECON-L3` — tests/hygiene/purity.test.ts — *a hidden clock read makes the plan untestable and drifts in
  production.* Forced by stubbing `Date.now` and the `Date` constructor to throw and planning anyway.
- `RECON-L4` — tests/limits/pairing-ceiling.test.ts — *a quadratic or unbounded pairing loop wedges on
  adversarial input.* Forced by instrumenting the comparator, quadrupling the input and asserting the call
  count does not sixteen-fold; and by an all-ties comparator that must still terminate deterministically.
- `RECON-L5` — tests/limits/pairing-ceiling.test.ts — *a collision resolver loops on a degenerate total
  order.* Forced by a revision set in which every pair compares equal.
- `RECON-L6` — tests/limits/large-state.test.ts — *a nested scan over `known` × `mappings` turns a large
  calendar into a hang.* Forced by 100k known events with an empty listing, asserting single-pass Map lookups
  and — via an injected counting window predicate, never a wall clock (RECON-I83) — that doubling the state
  doubles the probes rather than squaring them.
- `RECON-L7` — tests/plan/diagnostics-bounds.test.ts — *an uncapped identifier list pushes the log line past
  what the pipeline keeps and takes the counters with it.* Forced by 100k unresolved items, asserting the
  sample is capped by count and by bytes while `total` stays exact.
- `RECON-L8` — tests/limits/deep-series.test.ts — *a recursive walk over a master/override chain blows the
  stack.* Forced by a ten-thousand-deep chain that must return a value.

### Test suite layout

```
tests/deletion/        no-wipe, delta-authority, two-windows, removals-switch, listing-kind.test-d
tests/coverage/        proven-coverage (+ .test-d), axes
tests/presence/        withheld-is-present
tests/provenance/      echo
tests/identity/        identity-is-not-content, ambiguity, delimiter
tests/fingerprints/    two-sided (+ .test-d), provider-rewrite
tests/writes/          precondition-required (+ .test-d), stale-precondition, stale-revision,
                       idempotent-create, replace-atomicity (+ .test-d), delete-handle, concurrent-writers
tests/cursor/          independence (+ .test-d), scope-binding, cursor-lost
tests/known-state/     corrupt
tests/order/           permutation, write-order
tests/reassignment/    occurrences
tests/window/          recurrence-exemption, all-day
tests/convergence/     fixed-point
tests/unresolved/      reasons
tests/plan/            closure, no-state, no-op, diagnostics-bounds, fail-loud
tests/state/           dedupe, observed.test-d
tests/limits/          pairing-ceiling, large-state, deep-series
tests/hygiene/         purity, no-bun-sleep, one-predicate, ledger-citations
```

## Red phase addenda (sync-reconcile)

Recorded while writing the failing suite, before any implementation exists. Each entry is a
correction or an addition to the design above; the review phase should hold the implementation to
these as well as to RECON-I1..I62.

### RECON-I63. The planner must derive a `SourceIdentity` from an observed `RemoteEvent`, and the design had no module for it

The module map went straight from `identity/source-identity.ts` (the key builder) to the plan,
with no step that answers "which identity is this observed event?". Every write, every dedupe and
every absence check needs that answer. Closed by `src/identity/observed-identity.ts`, exporting
`observedSourceIdentity(event: RemoteEvent): SourceIdentity | null`. The `null` arm is load-bearing:
an event with no resolvable identity reaches `unresolved/missingIdentity` and is never guessed at,
per RECON-I21. Proved by `tests/identity/ambiguity.test.ts`.

Note the derivation the tests pin: recurring content yields `master`, single-occurrence content
yields `slot(uid, start, end)`. The protocol's `RemoteEvent` carries no recurrence-id, so the
`override` shape can only reach the planner through `KnownState` and `MappingSet`. That asymmetry
is real and the implementation must not paper over it.

### RECON-I64. `PlannedWrite` carries its `SourceIdentity`

The published `publicApi` gave `PlannedWrite` only `at` and the intent(s). RECON-I23 requires the
total order to break ties on the identity key, and RECON-I29 requires every input identity to land
in exactly one bucket — neither is expressible without the identity on the entry. Added to both
arms of the union. Proved by `tests/order/write-order.test.ts` and `tests/plan/closure.test.ts`.

### RECON-I65. `SourceIdentity` reaches reconcile as a type-only import, so the one-file rule is a rule about *value* imports

RECON-I56 says sync-ical is imported in exactly one file. `SourceIdentity` is sync-ical's
`EventIdentity` and RECON-I9 forbids redefining it, so `src/identity/source-identity.ts` carries
`import type { EventIdentity } from "@keeper.sh/sync-ical"`. A type-only import is erased and
creates no runtime edge, so the invariant that survives is the stronger, checkable one: exactly one
file — `src/policy.ts` — may import a *value* from sync-ical. `tests/hygiene/one-predicate.test.ts`
asserts that list is exactly `["src/policy.ts"]`.

### RECON-I66. Microsoft Graph's `@removed` may name events outside the requested window

Graph documents that within a `calendarView` delta round, `@removed` with reason `deleted` covers
both events inside the date range that were deleted, and events *outside* the range that were
added, deleted or updated since the previous call
(https://learn.microsoft.com/en-us/graph/delta-query-events). The tempting defence — filter
removals by the mirror window before honouring them — is wrong in the other direction: it drops
authoritative removals we asked for. The design already separates `outsideMirrorWindow` (a mirror
retirement) from `explicitRemoval` (a source deletion) as distinct tombstone causes, which is
exactly the distinction Graph forces; RECON-O7 is the test that keeps them from collapsing, and
`removalBasis` must never window-filter `listing.removals`.

### RECON-I67. RFC 6578 truncation is a 507 *inside* a 207, and the sync-token it returns is still valid

RFC 6578 §3.6 has the server answer a truncated `sync-collection` with 207 Multi-Status carrying a
507 for the request URI, and requires the returned `DAV:sync-token` to represent the correct state
for the partial set returned (https://www.rfc-editor.org/rfc/rfc6578). So truncation is not cursor
loss and it is not an empty calendar: it is `partial` with a continuation, and the honest cursor
decision is `hold`/`listingIncomplete` until the client has walked the continuation. RECON-O1 and
`tests/cursor/independence.test.ts` pin both halves.

### RECON-I68. Google's own recovery advice is "drop the token and full-sync", never "delete the local rows"

Google's sync guide has a 410 `fullSyncRequired` invalidate the stored `syncToken`, after which the
client re-runs a full `events.list` with `timeMin` reset
(https://developers.google.com/workspace/calendar/api/guides/sync). Nothing in that advice licenses
a deletion, yet the shape of the advice — "start over" — is what tempts an implementation to clear
the store first. RECON-O2 forces the opposite: ten populated rows, a `cursorLost` listing, zero
tombstones, `reset`/`cursorLost`, and coverage back to `unproven` so the *next* run cannot infer a
deletion either.

### RECON-I69. Type-level tests are green in the red phase, and that is the correct outcome

Seven `.test-d.ts` files (28 assertions) pass against the unimplemented skeleton, because their
subject is the type declaration and the declarations *are* the specification, not the
implementation. They are regression guards, not red-phase evidence. Ten further assertions pass for
the same structural reason — `as const` set sizes, source greps, and the demonstration that
sync-ical's pipe-joined `eventIdentityKey` really does collide. Every one of them sits in a file
whose behavioural siblings are red. The behavioural count that matters is 238 failing assertions,
all of them reaching a named `unimplemented` throw.

## Green phase addenda (sync-reconcile)

Recorded while making the 276 failing assertions pass. Each entry either records a decision the
design left open, or a correction to the red-phase suite where a test asserted something its own
inputs could not distinguish. The review phase should hold the implementation to these too.

### RECON-I70. The baseline must record the revision it accepted, or a late lower revision is undetectable

RECON-I37 (`staleRevision`) is unprovable against a `KnownEvent` that carries only a fingerprint:
"revision 3 arrived after revision 7" cannot be derived from two content hashes. `KnownEvent` now
carries `revision: Revision` and the rule is explicit — an observation whose revision does not
outrank the baseline **and** whose fingerprint differs from it is withheld as `staleRevision`, and
the known row is left untouched. The fingerprint clause is load-bearing: without it, a settled
re-delivery at the same revision would be reported as stale on every poll.

Test correction: `tests/writes/stale-revision.test.ts` now builds its baseline with
`revision: 7`; `tests/support/fixtures.ts` grows an optional `revision` (default `0`), and
`tests/support/apply.ts` carries the observed revision into the applied baseline. Without those
three lines RECON-O23 asserts a behaviour no implementation can have.

### RECON-I71. There is no bucket for "settled", so a closure assertion may not include a settled identity

RECON-I29 partitions every input identity into writes, tombstones, conflicts or unresolved. An
identity that is present, mapped and unchanged belongs to none of them — that is the definition of
a fixed point (RECON-O20), and `tests/plan/closure.test.ts` itself asserts a healthy input yields
four empty arrays. The mixed scenario therefore may not contain a settled identity, and its
`evt-2` (observed at the fingerprint the baseline already recorded) has been changed to
`fp-changed-2`. The partition claim is unchanged and still exhaustive over the identities the run
actually acts on.

### RECON-I72. Occurrence pairing cannot see the mirror, so it pairs within the series and the *shape* decides the write

`pairReassignedOccurrences(observations, orphanedMappings, limits)` receives no destination
listing, so a "pair only when the mirror fingerprint matches" rule has nothing to compare against —
the mapping's `mirrorFingerprint` is opaque to every other input. Pairing is therefore: group both
sides by uid, order each side by identity key, and pair positionally within one series. Nothing
crosses a series. A series wider than `limits.reassignmentPairingWidth` is refused on its own
(RECON-L9), and only a mapping whose old slot is proven vacant is offered (RECON-I86).

What the mapping's recorded shape decides is the *outcome*, in `deriveWrites`: a pair whose
observed content already matches the baseline for the new identity plans nothing; a pair whose
recorded shape (`allDay` / `timed` / `recurring`) differs from the observed one is a single
`replace` entry (RECON-O16, RECON-I25); anything else is an `update` that keeps the mapping.
The write carries the *mapping's* identity, not the observation's — that is what lets an applier
retire the old row and re-point in one step, and it is what makes the re-identification converge
in one application rather than oscillating (RECON-O20, "a re-identified occurrence").

Test correction: `tests/reassignment/occurrences.test.ts` — the negative case now pairs an
observation in `series-1` against an orphan in `series-2` and is named for what it proves
("pairing never crosses from one series into another"); the mapped series is given the
`fp-shared` baseline its observations carry, so the nine survivors are genuinely settled and the
suite's own claim ("no writes are planned") is about the planner rather than about a fixture typo.

### RECON-I73. Any observation we could not use shields its uid from the absence axis

RECON-I6 made a withheld item count as present. The same argument covers every observation the
source handed us but the planner could not use: an unresolvable identity, a construct the
destination cannot represent (RECON-I28), and our own echo whose identity no longer matches the
row we recorded. All of them shield their uid, so a known row for that uid is not "absent" and
cannot be tombstoned. Only a *usable* observation contributes an identity key alone. This is the
difference between "the source stopped mentioning this event" and "we could not read what the
source said about it", and only the first may delete.

### RECON-I74. A partial listing feeds presence, never the write basis

RECON-I1 forbids a partial or `cursorLost` listing producing a deletion. It must also not produce
an overwrite: half a page is not a version of the calendar. `writeBasis` therefore answers `[]`
for both, while `presenceBasis` still counts their events — the cursor holds
(`listingIncomplete`), the continuation is walked, and the complete listing does the writing. No
work is lost, because nothing was checkpointed.

### RECON-I75. The mirror window is judged only when it is not the window that was requested

`outsideMirrorWindow` retires a mirror for an event the source still has (RECON-I5). Judging it
requires the window predicate, and RECON-I44/RECON-L3 forbid the planner touching the ambient
clock — the injected predicate reads it for us, so the planner must not consult the predicate when
the answer is already known. When the listing's own `scope.window` is exactly `policy.mirrorWindow`
the request has already bounded the answer, and the retirement pass is skipped. The failure mode
this trades into is a mirror that survives one poll too long (a provider may return events outside
the window it was asked for); the failure mode it refuses is an unnecessary deletion. Recurring
identities are exempt from the pass entirely (RECON-I34).

### RECON-I76. The mapping is compared against the baseline, not only against the observation

RECON-O31 has no destination listing: the second writer sees a baseline that already records the
first writer's content and a mapping that still records the old one. A planner that only compared
the observation with the mapping would plan a second update over a mirror it no longer understands.
So the write decision reads three fingerprints — observation, baseline (`KnownState`), mapping — and
a mapping that disagrees with the baseline is a `sourceChanged` conflict carrying the precondition
it expected, never a write. Absence of a destination listing is not permission to assume the
destination agrees with us.

### RECON-I77. Absence outside proven coverage is unresolved, but a recurring identity is judged by the snapshot, not by its anchor

RECON-I34 says a master anchored years before the window is not out of window; the same is true of
proven coverage, whose axes are compared against the recorded `time` and a master's recorded time is
its anchor. A recurring row absent from a snapshot is therefore tombstoned on the snapshot's
authority alone — but still only when coverage is `proven`. Unproven coverage refuses every
deletion, recurring or not (RECON-I3).

---

## Learned in review — the second implementation pass

Six overwrite defects and one lockup-shaped test survived the first pass. Each one is recorded here with
the entry it belongs to, so the ledger reads as what the code does rather than as what it intended.

### RECON-I78. Deletion authority is one value, and every deletion path must read it

Three separate paths could end in a `Tombstone` — an authoritative removal, an absence from a snapshot,
and the mirror-window retirement — and only the first two were gated on `listing.kind`. The third asked
whether the requested scope differed from the mirror window and then deleted drifted mirrors on *any*
listing kind, so a `cursorLost` page deleted real mirrors: the exact failure RECON-I1 and RECON-I19 are
about, reached by a path neither entry had looked at. The fix is not another gate but one shared value:
`src/presence/authority.ts` maps `listing.kind` through the mandated exhaustive switch to
`wholeScope | namedRemovalsOnly | none`, and every deletion path and the reassignment pairing consume it —
`mayRetireItsOwnMirrors` refuses `none`, `speaksForAbsence` admits only `wholeScope`. A new deletion path
that forgets to ask is now the anomaly rather than the default.
**Proved by.**
`tests/deletion/no-wipe.test.ts :: RECON-O1: a partial listing whose scope is not the mirror window still retires nothing`;
`tests/deletion/no-wipe.test.ts :: RECON-O2: a cursorLost listing whose scope is not the mirror window retires nothing either`;
`tests/deletion/no-wipe.test.ts :: RECON-O2: the same drifted row is retired once a snapshot speaks for the scope`.

### RECON-I79. Orphanhood is an absence claim and inherits every absence rule

`orphanedMappings` — mappings whose identity is not in the presence basis — was computed for every listing
kind and fed to occurrence pairing. On a delta, presence holds only the events on that page, so a page
carrying one *new* occurrence of a series paired positionally with the mapping of a different, still-alive
occurrence and planned an `update` over its mirror. Absence from a delta page was laundered into an
overwrite without ever touching `removals.ts`. Pairing now runs only under `speaksForAbsence`, which is
`snapshot` alone; on a delta a shifted occurrence is created and its predecessor is simply left mapped,
which is the conservative outcome and is repaired by the next snapshot.
**Proved by.**
`tests/deletion/delta-authority.test.ts :: RECON-O3: a delta page carrying a new occurrence never rewrites an unmentioned sibling`.

### RECON-I80. A tombstone that can delete carries a precondition; one that cannot is a different value

RECON-I13 was enforced over `WriteIntent` only, and `Tombstone` — the planner's *actual* deletion channel —
carried `handle: DeleteHandle | null` and no precondition at all, so "a delete without a precondition is
not expressible" was false for every deletion this package emits. `Tombstone` is now a discriminated union:
`retireMirror` carries a non-null `DeleteHandle` **and** the mapping's `ObservedPrecondition`, and
`forgetKnownRow` carries neither and names no destination, so an unmapped absence cannot be applied as a
delete by construction rather than by an applier remembering to check for `null`.
**Proved by.**
`tests/writes/delete-handle.test.ts :: RECON-O17: a mapped retirement carries the mapping's precondition`;
`tests/writes/delete-handle.test.ts :: RECON-O17: an unmapped absence forgets the row rather than inventing a delete`.

### RECON-I81. A reassignment re-points a mirror, so it must prove the mirror is still ours

`decideMappedWrite` compared the observed mirror against the mapping; `decideReassignedWrite` did not look
at `mirrors` at all, so a shifted occurrence wrote its content over a mirror the user had edited, with a
matching precondition and no conflict raised. Both paths now consult the observed mirror, with a deliberate
asymmetry: on the mapped path a precondition mismatch is always a conflict, and a fingerprint divergence is
a conflict when the source content is unchanged (the only case where divergence is the sole news). On the
reassignment path *any* divergence from the mapping is a conflict, because we are repurposing a mirror the
source no longer claims at that slot and the write would carry a different occurrence's content onto it.
**Proved by.**
`tests/reassignment/occurrences.test.ts :: RECON-O34: a reassignment onto a mirror the user edited is a conflict, not an update`;
`tests/reassignment/occurrences.test.ts :: RECON-O34: an untouched mirror still takes the reassignment`.

### RECON-I82. A mapping records which calendar it points at, so the planner must check it

`Mapping.destinationCalendar` was declared and never read, while `updateIntentFor` built writes as
`{ calendar: policy.destination, target: mapping.destination.id, precondition: mapping.precondition }` — a
foreign calendar's event id and etag applied to this calendar. RECON-I27 already claimed this was refused;
it now is. `indexMappings` takes the destination `CalendarKey` and throws `ReconcileInternalDataError` for
any entry recorded against another calendar, in the same pass that refuses a duplicate source claim.
**Proved by.**
`tests/plan/fail-loud.test.ts :: RECON-I27: a mapping pointing at a foreign destination calendar fails loud`.

### RECON-I83. A wall-clock assertion measures the CI agent, not the algorithm

`RECON-L6` asserted `large < small * 3` over `performance.now()` samples, which is a flake generator that
proves nothing about complexity, and it inspected nothing else about the plan. It is replaced by a counted
assertion in the style of RECON-L4: the window predicate is injectable (RECON-I33), so the test injects a
counting predicate and asserts that doubling the state doubles the probes rather than squaring them. No
test in this package now asserts on elapsed time.
**Proved by.**
`tests/limits/large-state.test.ts :: RECON-L6: doubling the state doubles the window probes rather than squaring them`.

### RECON-I84. A ledger that cannot be walked is a ledger that drifts

The ledger promised that every **Proved by** line names a real file and the exact test name inside it, and
145 of 150 citations did not, because the entries were written before the tests and never reconciled with
their final wording. Two named files that were never created. The citations are regenerated from the actual
`test(...)` strings, and the promise is now enforced by a test that parses this document, extracts every
citation in the sync-reconcile section and asserts the file exists and contains the title verbatim — the
mechanical walk the ledger claimed. A renamed test now fails the suite instead of quietly orphaning a claim.
**Proved by.**
`tests/hygiene/ledger-citations.test.ts :: RECON-I29: every cited test file exists`;
`tests/hygiene/ledger-citations.test.ts :: RECON-I29: every cited test name exists verbatim in the file that is cited`;
`tests/hygiene/ledger-citations.test.ts :: RECON-I29: the walk covers the whole ledger, not a handful of lines`.

### RECON-I85. The mirror-window pass fires only when the requested scope is not the mirror window

Review asked why a row that drifted out of the mirror window is not retired when the caller requested
exactly that window. It is deliberate and it is the safer of the two. When scope equals the mirror window,
a drifted row is simply absent from the listing, so it reaches the absence path — which demands *proven
coverage* before it deletes and reports `outsideProvenCoverage` when it has none. Retiring it on the
window comparison alone would bypass that proof. The comparison exists so that a caller who deliberately
listed a narrower or wider window than it mirrors can still retire what it no longer mirrors.
**Proved by.**
`tests/deletion/two-windows.test.ts :: RECON-O7: an event inside proven coverage but outside the mirror window retires the mirror`;
`tests/coverage/proven-coverage.test.ts :: RECON-O4: the same absence is reported as unresolved rather than silently dropped`.

---

---

## Learned catching up with the live engine

### RECON-L9. The pairing limit bounds one series, never the whole source

The width limit counted every new event and every orphaned mapping in the source together, so 513 unrelated
new events refused the pairing and with it the deletion of one event that had vanished. The limit exists to
bound the work for one ambiguous series. It is now applied per uid, and a refusal shields only its own series.

**Proved by.**
`tests/limits/pairing-per-series.test.ts :: RECON-L9: 513 unrelated new events do not refuse one orphaned mapping`;
`tests/limits/pairing-per-series.test.ts :: RECON-L9: only the oversized series is refused, and its neighbours still pair`;
`tests/limits/pairing-per-series.test.ts :: RECON-L9: a refusal shields its own series and never a neighbour that vanished`.

### RECON-L10. A refused series is held on both sides, and the default width covers the widest live series

A refusal kept the old mappings but still created every new occurrence, so moving a series of 513 occurrences
planned 513 copies beside the 513 it kept, and the next run deleted the first set. A refusal now holds both
sides: nothing is created, updated or deleted for that uid, and each held mapping and each held observation is
reported as `pairingCeilingExceeded`. The default width was also 512, while a daily event over the default two
year sync range has about 760 occurrences and the live engine moves all of them in place. The default is now
10,000, the most occurrences the live materializer expands for one series (`MAX_OCCURRENCES_PER_SERIES` in
`packages/calendar/src/core/events/recurrence-materializer.ts`). Pairing sorts and walks once, so the wider
bound stays `O(n log n)`.

**Proved by.**
`tests/limits/pairing-per-series.test.ts :: RECON-L10: a refused series is never created again beside the copies it kept`;
`tests/limits/pairing-per-series.test.ts :: RECON-L10: the default width updates every occurrence of the widest series live can expand`;
`tests/limits/pairing-ceiling.test.ts :: RECON-L4: a refused ceiling is a typed unresolved outcome, never a delete and recreate`.

### RECON-I86. A copy moves only when its old slot is proven vacant

A mapping whose identity is missing from the listing looked free to be re-pointed, even when it lay outside
proven coverage or outside the mirror window. The event might still be there. A mapping is offered for pairing
only when coverage proves the absence, or when the same source event was seen elsewhere in the listing. A copy
the mirror window retires is never moved as well.

**Proved by.**
`tests/reassignment/proven-vacancy.test.ts :: RECON-O44: a copy behind proven coverage stays put while the new occurrence is created`;
`tests/reassignment/proven-vacancy.test.ts :: RECON-O44: seeing the same source event elsewhere proves it left, whatever the coverage`;
`tests/reassignment/proven-vacancy.test.ts :: RECON-O44: a copy the mirror window retires is never also moved`.

### RECON-I87. A copy is called missing only by a read that looked for it

The planner had no view of the destination, so a copy a person deleted was never put back.
`destinationCoverage` is optional and says which copies the read spoke for: a whole window, or only the named
ones. A partial page, a lost cursor, a withheld copy or a copy last written outside the listed window proves nothing. A recreation
takes a new create key, so it cannot be mistaken for the create it follows. `RECON-O41` and `RECON-O42` hold
the edges.

**Proved by.**
`tests/writes/missing-copy.test.ts :: RECON-O40: a full read that lacks the copy of an unchanged event plans a create`;
`tests/writes/missing-copy.test.ts :: RECON-O40: an absent option keeps the silence it always had`;
`tests/writes/missing-copy.test.ts :: RECON-O41: a copy the destination withheld is present, not missing`;
`tests/writes/missing-copy.test.ts :: RECON-O42: a recreation never reuses the key of the create it follows`.

### RECON-I88. Copies no source plan can own are retired once, for the destination

Planning one source at a time cannot remove a copy whose source is no longer mapped, a copy that left the
window, or a copy of ours that no mapping claims. `planDestinationRetirement` does this after every unit plan,
skips what a unit already touched, and names each target once. An unclaimed copy is swept only by a
whole-window read with known coverage. A recurring copy has no single time to place, so it is left alone.

**Proved by.**
`tests/retirement/destination-retirement.test.ts :: RECON-O36: linked and unlinked copies outside the window are retired`;
`tests/retirement/destination-retirement.test.ts :: RECON-O37: an unlinked copy whose source event is absent is retired`;
`tests/retirement/destination-retirement.test.ts :: RECON-O38: only a whole-window read with known coverage may sweep`;
`tests/retirement/destination-retirement.test.ts :: RECON-O39: each target appears once however many inputs name it`.

### RECON-I89. An explanation is asked for, and changes nothing else

Judging a plan needs the cause of each write and the copy it was paired with. `explainWrites` adds that to every
write. Without it no write carries the field, so existing callers see the same plan.

**Proved by.**
`tests/writes/explanations.test.ts :: RECON-O35: a re-identified occurrence exposes which copy it was paired with`;
`tests/writes/explanations.test.ts :: RECON-O35: without the option no write carries the field at all`.

### RECON-I90. Known gaps before this planner may write

These cannot arise in the dry run, because its mapper never produces the input. They must close before cutover.

- `conflicts.ts` compares the raw source availability with the copy, so a folded `oof` is reported as an
  availability change. The caller must pass the availability the destination can hold.
- `orphanedMappingsIn` ignores withheld uids, so a new event that shares a withheld uid can be paired with the
  withheld copy.

# sync-conformance learnings ledger

`@keeper.sh/sync-conformance` at `packages/sync-kit/conformance`: the executable specification every
adapter runs against itself. One entry point, `runConformance({ name, supports, create, withinWindow })`,
which generates the case set from the adapter's declared `Capabilities`, registers it with `describe`/`it`
and returns a report naming every case it selected, every case it took the alternative branch of, and every
case it skipped. It ships an in-memory reference provider that passes, plus four fixtures that truncate a
page, expire a cursor, force a precondition conflict and stall a request forever.

Numbering is prefixed `CONF-` so it appends to the protocol (1–60), sync-ical (`ICAL-I1`–`ICAL-I71`) and
sync-reconcile (`RECON-I1`–`RECON-I85`) ledgers above without renumbering anyone. `CONF-I1`–`CONF-I60` are
adopted. `CONF-I61`–`CONF-I68` are not applicable and say why. `CONF-I69`–`CONF-I78` are the dependency and
process decisions. `CONF-I79`–`CONF-I82` were added by review. The module map, the public API and the
`CONF-O` (overwrite) / `CONF-L` (lockup) test indexes are the closing sections.

The suite has landed. Every citation is a **Proved by.** line naming the case id and the test file whose
titles carry it, and `conformance/tests/hygiene/ledger-citations.test.ts` walks this section against
`src/case-id.ts` and against the test titles themselves — the same mechanical walk `RECON-I84` added for
sync-reconcile. `CONF-I79`–`CONF-I82` were added by the adversarial review of the first implementation
pass and are collected in the closing **Added after review** section.

A note on what "honoured" means here, because this package is unusual. sync-protocol honours a lesson by
making the wrong thing unsayable in the type system; sync-reconcile honours it by computing the right
answer. sync-conformance honours it by **generating a case that fails when an adapter gets it wrong**, and
by shipping a **negative control** — a deliberately mutated provider that must fail exactly that case and no
other. A conformance case with no negative control is an assertion nobody has ever seen fail, which is the
same failure class as a capability flag nobody checks (CONF-I37).

---

## Adopted

### CONF-I1. A truncated read is indistinguishable from a deletion, so it must be a different listing kind

**Lesson.** `ingestSource` given a fetch that silently returned 1 of 3 stored events emitted 2 deletes, and
those deletes reached real calendars. The repo keeps this as a characterization test, not a bug report,
because it is the executable reason `CalDAVClient.fetchCalendarObjects` throws on a short multiget.
**Learned from.** `packages/calendar/tests/core/sync-engine/ingest-truncation.test.ts ::
"deletes every stored source event when a fetch silently returns a subset"`;
`providers/caldav/shared/client.ts` (`CalDAVIncompleteMultiGetError`); RFC 6578 §3.6, which signals
truncation with a 207 whose request-URI response carries 507 plus `DAV:number-of-matches-within-limits`.
**Honoured by.** The flagship fixture `truncatingAfter(n)`, and the flagship case family
`deletion-safety`. For every adapter the suite asserts: a truncated page yields `kind: "partial"` or
`Result.ok === false`, never `snapshot`; `assertNoRemovalDerivable` passes on the result; and the cursor is
unchanged. The type system already forbids `removals` and `coverage` on `partial` (protocol entry 1), so
the runtime case exists to prove the **adapter** reaches that kind rather than manufacturing a `snapshot`
from a short read.
**Proved by.** `CONF-O1` in `conformance/tests/deletion-safety.test.ts`.

### CONF-I2. An empty listing must never mean "the calendar is empty"

**Lesson.** A failed HTTP fetch was swallowed and returned as empty, which ingest read as "the source
authoritatively has zero events" and deleted every `event_state` row for the calendar on the next tick.
**Learned from.** commit `0184ea19` *fix(ics): don't wipe existing events when remote fetch fails (#383)*;
`ics/utils/fetch-adapter.ts`; test *"propagates fetch errors instead of returning empty events"*.
**Honoured by.** An ungated case that drives the adapter with a transport that fails, and asserts
`Result.ok === false` with a typed `ProviderFailure`. A separate case seeds a genuinely empty calendar and
asserts the two outputs are **distinguishable** — a suite that only checked "does not throw" would pass
both.
**Proved by.** `CONF-O2` in `conformance/tests/deletion-safety.test.ts`.

### CONF-I3. Deletion authority is a discriminant, not a flag, and differs per adapter

**Lesson.** A delta source reports only changes, so absence means unchanged; a snapshot source re-reports
its coverage, so absence means gone. The old code threaded `isDeltaSync?: boolean` through four call sites.
**Learned from.** `core/source/event-diff.ts` (`buildSourceEventStateIdsToRemove`);
`core/sync-engine/ingest.ts` (`getNonRecurringStoredEventIdsOutsideWindow`).
**Honoured by.** `supports.deletionAuthority` selects a case set rather than removing one.
`snapshotAbsence` gets "an event absent from a snapshot inside proven coverage is removed";
`explicitRemovalsOnly` gets "an event absent from a listing is never removed, and a named removal is". Both
halves are generated; neither adapter runs the other's. The report records which branch was taken so the
adapter's own test file asserts on it.
**Proved by.** `CONF-O3` in `conformance/tests/deletion-safety.test.ts`.

### CONF-I4. Deletion may only be inferred inside a coverage window the listing itself proved

**Lesson.** Reconciliation carries `authoritativeWindow`, `authoritativeSourceWindows` and
`requestedWindow` as three separate values with different powers; a destination whose sources are
unverified is limited to explicit requested-window cleanup.
**Learned from.** `core/sync/operations.ts` (`ReconciliationScope`, `isInsideSourceAuthoritativeWindow`);
tests *"does not reconcile a mapping inside the requested window but outside source coverage"*,
*"limits unverified reconciliation to explicit requested-window cleanup"*.
**Honoured by.** The suite requests a window strictly wider than the reference provider will cover, and
asserts the returned `listing.coverage.covered` is the narrower one and that no removal is derivable for
identities in the requested-but-uncovered band. It also asserts `coverage.calendar` equals `scope.calendar`
— a coverage window proved for a different calendar is a foreign-calendar overwrite (RECON-I27).
**Proved by.** `CONF-O4` in `conformance/tests/deletion-safety.test.ts`.

### CONF-I5. A withheld event is present, not absent

**Lesson.** Filtering an unrepresentable event out of the listing makes the diff see it as absent and
delete the stored row the user still has. The ICS adapter deliberately keeps unsupported UIDs **in**
`events` and reports them separately.
**Learned from.** `ics/utils/fetch-adapter.ts` (`unsupportedEventUids`); `core/sync-engine/ingest.ts`
lines 226–232, 323–336; tests *"withholds unsupported events, counts them, and keeps their stored state"*,
*"never deletes the stored row of the event it withholds"*.
**Honoured by.** An ungated case that seeds an event the adapter cannot represent, asserts it appears in
`listing.withheld` with a `WithholdReason`, and asserts no removal is derivable for its identity. The
assertion runs on **both** sides: the withheld identity must also not appear as a deletable mirror
(CONF-I41).
**Proved by.** `CONF-O5` in `conformance/tests/deletion-safety.test.ts`.

### CONF-I6. One bad event must not stall the whole feed, and a real deletion in the same payload still applies

**Lesson.** A single VEVENT with an hour-based all-day DURATION, a negative DURATION, a THISANDFUTURE
override or an uninterpretable TZID used to throw out of the whole fetch — nothing applied, the token never
advanced, the calendar never converged.
**Learned from.** commits `fdd9ba62` (#634) and `43292a9f` (#606);
`ics-malformed-vevent-telemetry.test.ts :: "applies a real deletion that arrives in the same feed as a
malformed VEVENT"`, *"converges over repeated polls of the same malformed feed"*.
**Honoured by.** A three-part case: a listing carrying one unusable item still returns `ok` with the other
items; a genuine removal delivered in the same listing is still expressed; and polling the same input twice
produces byte-identical output including diagnostics.
**Proved by.** `CONF-O6` in `conformance/tests/isolation.test.ts`.

### CONF-I7. An unbuildable newest revision must withhold its whole identity, not fall back to the older one

**Lesson.** Letting the superseded revision win syncs the instance at a stale time — a silent wrong write,
not a missing one.
**Learned from.** `ics/utils/parse-ics-events.ts` lines 413–444; commit `8106280b`;
`ics-stale-revision-telemetry.test.ts :: "never reverts a stored event to the time the publisher moved it
away from"`.
**Honoured by.** An overwrite case that seeds two revisions of one identity where the newer is
unrepresentable, and asserts the older revision's time is **not** written — the adapter must withhold the
identity, not downgrade it.
**Proved by.** `CONF-O7` in `conformance/tests/writes.test.ts`.

### CONF-I8. Revision order is a total order derived from content, never feed order

**Lesson.** Producing a different winner when the same pair is listed in the opposite order churns the
stored row on every poll.
**Learned from.** `ics/utils/parse-ics-events.ts` (`compareEventRevisions`);
`ics-superseded-slot-telemetry.test.ts :: "drops the same copy whichever order the feed lists the pair in"`,
*"settles without churning the surviving row over repeated polls"*.
**Honoured by.** The order-permutation case: the same colliding pair is fed in both orders and the two
listings must be deeply equal after canonicalisation, then polled twice for zero further writes.
**Proved by.** `CONF-O8` in `conformance/tests/convergence.test.ts`.

### CONF-I9. Re-ingesting identical input must be no work at all, not an idempotent write

**Lesson.** Any residual churn multiplies into destination writes, quota, audit-log entries and etag
invalidation for other clients.
**Learned from.** `degenerate-range-source-ingest.test.ts :: "re-reads an unchanged feed as no work at
all"`; `ingest.test.ts :: "does not flush when there are no changes"`; the twelve `*convergence*` suites.
**Honoured by.** Convergence is asserted as a **count of write operations**, not state equality.
`CONF-O9` polls an unchanged calendar twice and asserts the provider's write log did not grow; `CONF-O28`
writes a degenerate range, lets the provider widen it, and asserts the replay is not a fresh write; the
reference provider is exercised by a full fixed point — list, apply, list, list — and the write log after
convergence must equal the write log after the apply. "No work" means **no write**, never no read: see
`CONF-I82`.
**Proved by.** `CONF-O9` in `conformance/tests/convergence.test.ts`.

### CONF-I10. An expired cursor discards the whole pagination, clears the token, and carries no tombstones

**Lesson.** A 410 mid-pagination must discard every accumulated page rather than commit a partial result,
and the sync token only advances when the whole pagination completes.
**Learned from.** `providers/google/source/utils/fetch-events.ts` (`fullSyncRequired` returned from inside
the page loop); the Outlook equivalent; `core/sync-engine/ingest.ts`
(`fullSyncRequired => flush({inserts:[],deletes:[],syncToken:null})`); Google's documented 410 GONE;
Graph's 410 `syncStateNotFound`; RFC 6578 §3.2 `DAV:valid-sync-token`.
**Honoured by.** The `expiringCursorAfter(n)` fixture, and a case asserting all four of: the listing kind
is `cursorLost`; no events and no removals leak out (the type forbids the fields, the case proves the
adapter does not instead return an empty `delta`); the cursor is cleared rather than retained; and the
resync that follows is what deletes.
**Proved by.** `CONF-O10` in `conformance/tests/cursor.test.ts`.

### CONF-I11. A cursor is valid only for the request shape that minted it

**Lesson.** Sync tokens were stored with an encoded sync-window version; widening the required window
discards the token and forces a backfill, because a token minted under a narrower window will never report
events in the newly added range.
**Learned from.** `core/oauth/sync-token.ts` (`resolveSyncTokenForWindow`, `requiresBackfill`);
`tests/core/oauth/sync-token.test.ts`.
**Honoured by.** Gated on `supports.delta.windowBoundToCursor`. Mint a cursor under window A, request
window B ⊃ A with the same cursor, and assert the adapter answers `cursorLost` (or a `cursorInvalid`
failure) rather than a delta that silently omits the new range. The protocol already carries `scope` on
`SyncCursor`, so the adapter has the information; the case proves it uses it.
**Proved by.** `CONF-O11` in `conformance/tests/cursor.test.ts`.

### CONF-I12. Corrupt known state forces a resync and never becomes a tombstone by omission

**Lesson.** A stored row that fails validation is removed only if the fetch still reports its identity; on
a delta sync any validation failure resets the token instead of diffing against a partial picture.
**Learned from.** `core/sync-engine/ingest.ts` lines 285–304; tests *"resets delta sync when a corrupt
stored row requires full-sync recovery"*, *"keeps an unparseable stored row belonging to a withheld
over-budget series"*.
**Honoured by.** A case that seeds the provider-under-test with a corrupt known row through the
`ProviderUnderTest.seed` seam, asserts a resync is demanded, and asserts zero removals are emitted.
**Proved by.** `CONF-O12` in `conformance/tests/deletion-safety.test.ts`.

### CONF-I13. An ambiguous removal is not a deletion

**Lesson.** Graph's `@removed` tombstone may omit the event type, and a sparse id may name a series master
while local state holds only expanded instances — advancing the token would strand every occurrence. The
code declares the whole delta unusable and demands a full sync rather than guessing.
**Learned from.** `providers/outlook/source/utils/fetch-events.ts` (the `@removed && !event.type` branch,
the seriesMaster-in-delta branch).
**Honoured by.** Gated on `supports.removalsAreAmbiguous`. `ProviderSeed.unattributableRemovals` is the
seam: the case seeds a tombstone the adapter cannot attribute to an identity and asserts it produces either
`cursorLost` or a removal the suite cannot name — never an `AuthoritativeRemoval`, and never a blank uid.
The negative control is a mutant that blanks the uid of a removal it does report.
**Proved by.** `CONF-O13` in `conformance/tests/deletion-safety.test.ts`.

### CONF-I14. A replayed create is a no-op; a create conflict without a usable precondition is a refusal

**Lesson.** `recoverCreateConflict` returns early when the remote copy already matches, and otherwise
requires an ETag, throwing *"already exists but has no ETag for a safe recreation"* rather than
delete-then-create blind.
**Learned from.** `providers/caldav/destination/provider.ts`; `caldav/shared/client.ts`
(412 → `CalDAVCreateConflictError`); RFC 4791 §4.1 (`CALDAV:no-uid-conflict`) and §5.3.2
(`If-None-Match: *`).
**Honoured by.** Two ungated cases. Replaying an identical `create` with the same `IdempotencyKey` must
return `alreadyExists` or `unchanged` with the same `RemoteRef`, and the store must hold exactly one
object. A conflicting create whose remote copy differs must return `conflict` carrying the observed
precondition — never a `deleted` followed by a `created`, which the suite detects by counting the
provider's write log.
**Proved by.** `CONF-O14` and `CONF-O15` in `conformance/tests/writes.test.ts`.

### CONF-I15. Provenance is per-provider and may be undetectable, and that must be sayable

**Lesson.** Google and ICS detect our own events by a UID suffix; Outlook by a category, because Graph
rewrites `iCalUId`; CalDAV by the `.ics` filename. Outlook's reader checks both.
**Learned from.** `core/events/identity.ts` (`isKeeperEvent`);
`providers/outlook/source/utils/fetch-events.ts` lines 565–573; `providers/caldav/destination/provider.ts`.
**Honoured by.** `supports.provenanceChannel` selects the carrier, and the case is proved by **round trip**
— write through the adapter, list back through the same adapter, assert the returned event is `OwnEvent`
with our `InstallationId` — never by inspecting provider internals. For `none`, the alternative case
asserts the round-tripped event is `IndeterminateEvent` and that no deletion of an indeterminate event is
derivable.
**Proved by.** `CONF-O16` in `conformance/tests/provenance.test.ts`.

### CONF-I16. A foreign event must survive every reconciliation the suite can generate

**Lesson.** Orphan cleanup skips `!remoteEvent.isKeeperEvent` and skips anything outside the authoritative
window. Without the window check, a freshly imported calendar deletes Keeper-tagged events another row
legitimately placed there.
**Learned from.** `core/sync/operations.ts` lines 590–613; tests *"does not remove unmapped non-keeper
future events"*, *"does not remove an unmapped non-keeper event after it becomes historical"*.
**Honoured by.** `CONF-O17` seeds a `ForeignEvent` canary, writes beside it, lists, and asserts the canary
is byte-identical afterwards; the negative control bumps the canary's revision on **any** successful create
or update, so every write path in the reference is covered by that one mutant. The originally planned
*shared teardown* over every write-family case was **not** built: `create` runs per case (`CONF-I57`) and a
shared hook cannot know each case's seed, so the mutant — which disturbs the canary from inside the
provider — is what makes the guarantee general rather than local to `CONF-O17`.
**Proved by.** `CONF-O17` in `conformance/tests/provenance.test.ts`.

### CONF-I17. Echo verification is three-state, and "no echo" is not "matched"

**Lesson.** A CalDAV PUT answers 201/204 with no body, so there is nothing to compare; the code declares
`{ comparable: false }` rather than reporting zero divergence. Only booleans and lengths ever leave the
echo module — never field values.
**Learned from.** `providers/caldav/destination/provider.ts` (`CALDAV_PUSH_ECHO`);
`core/events/push-echo.ts` header comment; `core/sync-engine/index.ts` (`tallyPushEcho`).
**Honoured by.** Gated on `supports.echoesWrites`. An adapter that cannot echo must return
`echo: { kind: "notObserved" }`, and the suite asserts the report counts it as **not observed**, not as
matched. A separate ungated assertion scans every `BoundedSample` the adapter emits for the seeded event's
title, description and location strings, and fails if any appears — diagnostics carry identifiers, never
content.
**Proved by.** `CONF-O18` in `conformance/tests/writes.test.ts`; the content-leak scan is `CONF-O19` in
`conformance/tests/diagnostics.test.ts`.

### CONF-I18. Echo must tolerate the provider's own lossless rewrites, or the mirror churns forever

**Lesson.** Timestamps compared at whole-second granularity, text CRLF-normalised and trimmed,
availability defaulting to busy, and an unsupported OOO availability coerced to busy must not read as
drift.
**Learned from.** `core/events/push-echo.ts` (`isSameSerializedSecond`); `core/events/content-hash.ts`;
tests *"does not churn when a destination serializes timestamps to whole seconds"*, *"does not churn when a
provider coerces unsupported OOO availability to busy"*; RFC 4791 §5.3.4, which forbids returning a strong
ETag when the stored bytes differ from the submitted bytes.
**Honoured by.** The **reference provider deliberately rewrites what it stores** — it truncates sub-second
precision, normalises CRLF and trims trailing whitespace — so any adapter that trusts its own submitted
representation instead of the provider's returned `RemoteVersion`/`Fingerprint` fails the convergence case
rather than passing it by luck.
**Proved by.** `CONF-O20` in `conformance/tests/convergence.test.ts`.

### CONF-I19. Identity is canonical and excludes mutable content

**Lesson.** Key order, `undefined` vs `null`, and array order must not produce a false change; occurrence
identity is distinct from resource identity.
**Learned from.** `core/source/event-diff.ts` (`canonicalizeStructuredIdentityValue`,
`buildSourceEventIdentityKey`); tests *"does not diff equivalent recurrence payloads with different key
order"*, *"handles null/undefined timezone by treating them as equivalent"*.
**Honoured by.** The suite's own canonical encoder follows RFC 8785 key ordering (UTF-16 code-unit order,
**not** `localeCompare`) and is used for every deep comparison the suite makes. A generated case presents
the same event twice with permuted key order and equivalent absent-value spellings, and asserts one
identity and zero writes. A dedicated case covers astral-plane and combining-mark keys, because the sorting
rule is the footgun.
**Proved by.** `CONF-O21` in `conformance/tests/convergence.test.ts`.

### CONF-I20. A repeated identity in one listing is one entry, last observation wins

**Lesson.** One provider batch reporting the same occurrence several times produced duplicate inserts;
Google's delta applies only the final version when an occurrence changes repeatedly in one delta. Graph
documents replays explicitly and guarantees no ordering.
**Learned from.** `core/source/event-diff.ts` (`deduplicateIncomingEvents`); `ingest.test.ts :: "applies
only the final version when a provider occurrence changes repeatedly in one delta"`;
learn.microsoft.com/graph/delta-query-overview §Replays.
**Honoured by.** A case that makes the provider emit one identity N times in a single listing and asserts
the reconciled result has exactly one entry equal to the last observation, and that feeding the repeats in
reverse order yields the same winner (CONF-I8).
**Proved by.** `CONF-O22` in `conformance/tests/convergence.test.ts`.

### CONF-I21. Every retry path has a provable ceiling and a capped provider-supplied delay

**Lesson.** `withBackoff` bounds attempts, caps `Retry-After` at 64s, uses an abortable `setTimeout`-based
sleep that removes its listener on the timeout path and clears the timer on the abort path, and ends with
an explicit unreachable throw so the loop cannot fall out silently.
**Learned from.** `core/utils/backoff.ts`; `backoff.test.ts :: "caps a provider-supplied delay at the
maximum backoff"`, *"throws after exhausting all retries"*.
**Honoured by.** `OperationContext.retryBudget` is handed to the adapter by the suite, and the generated
case drives a transport that answers `rateLimited` forever with a `retryAfter` in 2099. It asserts the
transport was reached exactly `maxAttempts` times and that the injected clock advanced by no more than
`maxAttempts * retryDelayCeilingMs`, then calls the adapter's own `retryCeilingProven` obligation. The
abortable sleep is `TestClock.sleep`, which registers its abort listener against its own `AbortController`
and tears it down on **both** paths, so a caller reusing one signal across a retry loop accumulates no
listeners — asserted directly with `getEventListeners`. The backoff sleeps on a signal composed from the
provider's lifetime and the caller's, so an abort cancels the pending delay instead of leaving it armed.
**Proved by.** `CONF-L1` in `conformance/tests/lockups.test.ts`.

### CONF-I22. Every await on an outside resource carries a deadline, and a timeout is not a caller abort

**Lesson.** `mergeAbortSignals` removes every listener on the first abort, and `buildTimeoutSignal` keeps a
separate `isTimeout()` so a caller-initiated abort is not misreported as a provider timeout.
**Learned from.** `core/utils/fetch-with-timeout.ts` (`RequestTimeoutError`, `isTimeoutError`);
`fetch-with-timeout.test.ts`.
**Honoured by.** Both the `stallingOn(predicate)` fixture and `TransportStub.stall()` answer with a
permanently pending promise, never a long timer, so the deadline must come from outside the awaited work.
`CONF-L2` stalls the transport, gives the call a **positive** budget, and asserts both that the transport
was reached and that the answer is `budgetExhausted`; `CONF-L3` stalls the transport, lets the call reach
it, then aborts mid-flight and asserts `aborted` — a different value from the deadline case. A caller that
walks away from a flight abandons its coalescing key, so the caller after it starts a fresh flight rather
than joining a leader nobody is waiting for.
**Proved by.** `CONF-L2` and `CONF-L3` in `conformance/tests/lockups.test.ts`.

### CONF-I23. A single-flight leader's failure reaches every follower, and the slot is freed on the throwing path

**Lesson.** The refresh coordinator deletes its in-flight entry in a `finally` guarded by an identity check
so a later generation is not evicted, and the distributed release is best-effort with a TTL fallback so a
release failure cannot wedge the next caller.
**Learned from.** `core/oauth/refresh-coordinator.ts`; `refresh-coordinator.test.ts :: "coalesces
concurrent refreshes for the same credential"`, *"releases the lock after failures"*.
**Honoured by.** Four assertions, not two: the leader's rejection reaches every follower registered before
it settled; the coalescing slot is freed on the rejecting path; a follower registering **after** the leader
rejected starts a fresh attempt rather than inheriting the dead one (the gap the existing repo tests do not
cover); and a second generation started after the first settled is not evicted by the first's `finally`.
Gated on the adapter declaring any coalescing at all, which the suite detects by observing fewer transport
calls than concurrent invocations.
**Proved by.** `CONF-L4` in `conformance/tests/lockups.test.ts`.

### CONF-I24. Telemetry emitted inside a coalesced body lands on a foreign caller's context

**Lesson.** Only the joining branch runs in the joining caller's async context; a shared body runs in
whichever context created the promise, so telemetry emitted there is attributed to the wrong wide event.
**Learned from.** `core/oauth/refresh-coordinator.ts` (the comment above
`widelog.set("token.refresh_coalesced")`); `core/sync-engine/ingest.ts` lines 191–205 (`measureDiff`).
**Honoured by.** A constraint on the harness rather than a generated case: `runConformance` attributes
`ListingDiagnostics` to the call that returned them, and the concurrency case asserts that two coalesced
callers each receive their own diagnostics object with their own `pagesFetched`, rather than one object
shared by reference.
**Proved by.** `CONF-L5` in `conformance/tests/lockups.test.ts`.

### CONF-I25. Multi-key acquisition must be in a canonical order

**Lesson.** `withSourceIngestLocks` dedupes and sorts calendar ids before taking each advisory lock,
because two runs touching the same pair in opposite orders deadlock.
**Learned from.** `core/source/ingest-lock.ts`; `ingest-lock.test.ts :: "acquires every source lock before
running work"`.
**Honoured by.** A case that issues two concurrent `listChanges` calls over overlapping calendar sets in
opposite orders and asserts both settle before the fake clock passes the deadline. Gated on the adapter
enumerating more than one calendar.
**Proved by.** `CONF-L6` in `conformance/tests/lockups.test.ts`.

### CONF-I26. A lease releases on the throwing path and leaves no timer behind

**Lesson.** The sync lock's renewal records an error and clears it on the next success; loss is detected by
reading a different holder, not by the renewal flag; release always clears the interval before the release
script, so an abandoned handle cannot leave a timer running.
**Learned from.** `packages/sync/src/sync-lock.ts` (`createLockHandle`).
**Honoured by.** The suite invokes every adapter operation once with a transport that throws synchronously
and once with one that rejects, then asserts the operation can be invoked again and succeed — a lease held
past a throw shows up as the second call hanging, which the deadline turns into a failure rather than a CI
hang. After each case the suite advances the fake clock past every declared budget and asserts no timer
callback fires. The coalescing slot is released on **both** settlement paths, so a rejecting body cannot
poison its key for the process lifetime, and the seven `ProviderConformanceSuite` obligations are not
decoration: each is invoked by the case that owns it — `retryCeilingProven` by `CONF-L1`,
`deadlineOnNeverResolvingStub` by `CONF-L2`, `abortMidFlightCleansUp` by `CONF-L3`,
`followerRejectsWhenLeaderFails` by `CONF-L4`, `concurrentSameKeyDoesNotDeadlock` by `CONF-L6`,
`leaseReleasedOnThrow` by `CONF-L7` and `deletionInputsShareOneCalendar` by `CONF-O4` — and each has a
body that reads a different piece of the adapter's own state.
**Proved by.** `CONF-L7` and `CONF-L8` in `conformance/tests/lockups.test.ts`.

### CONF-I27. A cancelled waiter must not strand its successors, and every poll has a ceiling

**Lesson.** The sync lock's poll loop has an explicit timeout, returns `{acquired:false}` on abort, and its
`finally` cancels the waiter on every non-acquiring exit, atomically promoting the previous live waiter.
**Learned from.** `packages/sync/src/sync-lock.ts` (`CANCEL_WAITER_SCRIPT`).
**Honoured by.** A case that starts three concurrent same-key operations, aborts the second mid-flight, and
asserts the first and third both settle. The aborted one must reject; the others must not inherit its abort
reason.
**Proved by.** `CONF-L9` in `conformance/tests/lockups.test.ts`.

### CONF-I28. An aborted queued task is rejected, not dropped, and its slot is not lost

**Lesson.** The rate limiter splices the cancelled task out, rejects it with a named error and re-runs the
queue so the concurrency slot is not lost; `executeTask` decrements in a `finally` so a throwing task
cannot leak a permit permanently.
**Learned from.** `core/utils/rate-limiter.ts`; `rate-limiter.test.ts :: "rejects an aborted queued task
without starting it"`.
**Honoured by.** A case that queues N operations against an adapter whose declared concurrency is less than
N, makes one throw and aborts another, and asserts the remaining N−2 all complete. A permanently leaked
permit shows up as the tail never settling, which the deadline converts into a failure.
**Proved by.** `CONF-L10` in `conformance/tests/lockups.test.ts`.

### CONF-I29. Fan-out returns a result for every task, and never exceeds the declared concurrency

**Lesson.** `allSettledWithConcurrency` builds a bounded worker pool that catches per task, so one
rejection cannot abort the pool or leave holes in the results.
**Learned from.** `core/utils/concurrency.ts`.
**Honoured by.** A case in which task k rejects and task j stalls forever: the suite asserts N results are
returned (not N−1), that the stalled one is a deadline failure rather than a missing entry, and that
`transport.inFlightPeak()` never exceeded the concurrency the adapter declared.
**Proved by.** `CONF-L11` in `conformance/tests/lockups.test.ts`.

### CONF-I30. Failures are classified by discriminant, never by matching message text

**Lesson.** A database error's message inlines the SQL and its bound parameters, so **customer data** can
match a backoff pattern and put a healthy calendar into permanent backoff.
**Learned from.** `packages/sync/src/destination-errors.ts` (`BACKOFF_ERROR_PATTERNS` and its
`isDatabaseError` early return).
**Honoured by.** `ProviderFailure` is already a discriminated union, so the case is hostile rather than
structural: the suite seeds an event whose title and description contain `"rate limit exceeded"`,
`"410 Gone"`, `"Precondition Failed"` and a NUL byte, and asserts every failure classification and every
identity key is unchanged from the benign run.
**Proved by.** `CONF-O23` in `conformance/tests/hostile-content.test.ts`.

### CONF-I31. An unattempted run is a third state, neither success nor failure

**Lesson.** `resolveDestinationAttemptVerdict` returns "inconclusive" when superseded with zero attempted
operations — escalating punishes a healthy destination, clearing lets a broken one oscillate forever.
**Learned from.** `packages/sync/src/destination-errors.ts`.
**Honoured by.** A case that aborts before the first transport call and asserts the outcome is
`notAttempted`, plus an assertion that the suite's own report counts it in neither the passed nor the
failed tally — the third state must survive the harness, not just the adapter.
**Proved by.** `CONF-L12` in `conformance/tests/lockups.test.ts`.

### CONF-I32. A superseded run never advances the cursor

**Lesson.** ingest fetches, checks `isCurrent()`, then opens the transaction; on supersession it returns
empty with `flushed: false` and no sync token. Writing a cursor on the superseded path advances the sync
frontier past changes that were never applied — silent, unrecoverable data loss.
**Learned from.** `core/sync-engine/ingest.ts` lines 260–266; `ingest-superseded.test.ts :: "never writes a
sync token on the superseded path"`.
**Honoured by.** A case that aborts the operation after the first page and before the last, and asserts the
adapter returns no `SyncCursor` — with that test name reused verbatim, because the name is the invariant.
Cursor non-advancement is asserted on three separate paths: truncated read, aborted run, transport failure.
**Proved by.** `CONF-O24` in `conformance/tests/cursor.test.ts`.

### CONF-I33. A replace whose create fails after the delete succeeded must leave a recoverable state

**Lesson.** The engine checkpoints removals before adds, checkpoints a successful chunk before a later one
fails, and keeps the stale mapping when a recreation fails after a successful delete, so a crash between
delete and create does not orphan a real event.
**Learned from.** commit `1c5171d2`; `index.test.ts :: "keeps the stale mapping when recreation fails after
a successful delete"`, *"does not checkpoint the stale mapping when recreation aborts after deletion"*.
**Honoured by.** The case performs a real replace: it deletes the original, then issues the create half
against an identity another copy already blocks, so the second half fails the way `CONF-I14` says it must —
a `conflict` carrying the blocking `RemoteRef`. It then asserts the deleted target is still named in the
write log, that the blocking copy came through the failed half unchanged, and that recreating the original
on the next run succeeds. `assertNoUnplannedRecreation` takes the removals the case *planned*, so a
deliberate delete-then-create is expressible while an unplanned one is still a violation.
**Proved by.** `CONF-O25` in `conformance/tests/writes.test.ts`.

### CONF-I34. Storage bounds and mirror bounds are different windows

**Lesson.** ICS retains the whole feed unbounded, because filtering by window would make the snapshot diff
delete every historic stored row on the next ingest; the sync window bounds only what is mirrored.
**Learned from.** `ics/utils/fetch-adapter.ts` (*"The whole feed is kept on purpose…"*);
`fetch-adapter.test.ts :: "returns events far outside the sync window so stored history stays unbounded"`;
`ingest.test.ts :: "keeps stored history a snapshot source still reports outside the sync window"`.
**Honoured by.** A case gated on `supports.deletionAuthority` in which the source still holds an event
outside the requested window. The adapter must either report it or leave it outside the coverage it proved
— Google's `timeMin`/`timeMax` and Graph's `calendarView` filter, so demanding it be *returned* would fail
an honest adapter — and in both branches no removal may be derivable for it. That second half is only
meaningful because the removal basis carries each known identity's **time**: `derivableRemovals` calls the
injected `withinWindow` per identity, so an identity outside the proven coverage can never be called
absent. The negative control drops the out-of-window event **and** claims coverage 90 days past what it
read, which is the only shape that turns window filtering into a deletion.
**Proved by.** `CONF-O26` in `conformance/tests/window.test.ts`.

### CONF-I35. Window membership is one predicate, used at every stage, swept at every boundary

**Lesson.** An event that survives one stage and is dropped by the next oscillates forever.
`overlapsTimeWindow` is a single predicate with a documented special case: a degenerate range is judged by
`start >= windowStart && start < windowEnd`.
**Learned from.** `core/events/time-range.ts`; `ingest-window-boundary.test.ts :: "window boundary
agreement between adapter filter and delta pruner"`.
**Honoured by.** `runConformance` takes `withinWindow: WindowMembership` as an **argument** and uses that
one function for every window judgement it makes, so an adapter cannot be checked against a predicate that
differs from the one the reconciler will use. The boundary set is generated from the requested window
rather than hand-picked — on the lower edge, before it, on the upper edge, past it, and zero-duration — and
each member is judged twice: at listing time (a member the predicate admits must be in the listing) and at
removal time (a member the predicate excludes from the proven coverage must not be derivable as a removal).
The case then polls a second time and asserts the two polls agree, and finishes on an inverted window that
may admit nothing.
**Proved by.** `CONF-O27` in `conformance/tests/window.test.ts`.

### CONF-I36. Degenerate ranges are real events; widening at the destination must not read as drift

**Lesson.** Zero-duration and inverted ranges are legitimate and must be preserved, but must be widened at
the destination because RFC 5545 §3.6.1 requires DTEND > DTSTART and Google rejects a non-positive span.
The source row must not then read as changed.
**Learned from.** `core/events/time-range.ts` (`POINT_IN_TIME_DURATION_MS`); commit `b057d2e0` (#616);
`degenerate-range-source-ingest.test.ts :: "does not treat a stored source row as changed after a
destination widened its mirror"`.
**Honoured by.** Gated on `supports.representableRange.zeroDuration`. The reference declares
`minimumSpanSeconds: 900` and widens what it stores, exactly as a destination would. `accept` gets the
mirror-and-echo case: the seeded zero-duration event must still be listed as the source holds it, the
written copy must come back at or above the declared minimum span, and replaying the same create must
answer `alreadyExists`/`unchanged` with the stored revision unmoved — the destination's widening must not
read as drift. `reject` gets the alternative: the write must fail `unrepresentable` with constraint
`minimumSpan`, and must not silently widen.
**Proved by.** `CONF-O28` in `conformance/tests/window.test.ts`.

### CONF-I37. A capability declaration that is never checked against behaviour is worthless

**Lesson.** Provider representational limits must be declared up front rather than discovered at write
time, and `supportedAvailabilities` exists so a coercion is expected rather than read as drift.
**Learned from.** `providers/outlook/destination/provider.ts`; `operations.test.ts :: "does not churn when
a provider coerces unsupported OOO availability to busy"`.
**Honoured by.** `supports` drives selection in **both** directions and no capability value removes a
case — `delta: { kind: "none" }` takes the `noDelta` branch, under which no cursor may be minted and the
cursor cases assert exactly that instead of returning early. Every declared capability is read by a case:
`allDay` and `representableRange.allDayGrid` by `CONF-O45`, `.minimumSpanSeconds` and `.zeroDuration` by
`CONF-O28`, `.invertedRange` by `CONF-O29`, `throttleSignals` by `CONF-O46`, `quotaScope` by `CONF-L1`, and
the rest by the gates. The ungated set is derived from the gate table and surfaced on the report, and a
test drives selection with an adapter that refuses everything it can and asserts every declared case id is
still generated.
**Proved by.** `CONF-O29` in `conformance/tests/capabilities.test.ts`.

### CONF-I38. Every drop is counted, self-authored separately, and the counts are stable across polls

**Lesson.** Folding Keeper's own mirrors into `unrepresentable` made that counter permanently non-zero on
every mirrored calendar, destroying its value as an alarm. Counters must be per-run, not accumulating, and
must not churn between identical polls.
**Learned from.** commit `fdd9ba62` (#634); `core/sync-engine/ingest.ts` (`DiscardedSourceEventCounts`:
*"These counts are the only trace that removal leaves"*);
`ics-discard-telemetry.test.ts :: "reports a clean feed as having discarded nothing"`;
`ics-revision-collapse-telemetry.test.ts :: "keeps reporting the dropped occurrence on every later run
without churn"`.
**Honoured by.** `ListingDiagnostics` already separates `withheld`, `selfAuthored` and `unrepresentable`.
Three generated cases: a clean listing reports all-zero totals; a listing with one self-authored and one
unrepresentable event increments exactly one counter each; and the same input polled twice produces
identical diagnostics, including sample order.
**Proved by.** `CONF-O30` in `conformance/tests/diagnostics.test.ts`.

### CONF-I39. Identifier lists are a bounded sample beside an exact uncapped total

**Lesson.** An uncapped list pushed the wide event past what the log pipeline retains and took the counters
with it, losing the alarm entirely. Capped by both entry count and total bytes.
**Learned from.** `core/sync-engine/ingest.ts` (`WIDE_EVENT_LIST_LIMIT`, `WIDE_EVENT_LIST_MAX_LENGTH`);
`ingest-wide-event-list-bounds.test.ts`.
**Honoured by.** A case that seeds thousands of withheld events and one pathologically long identifier, and
asserts `BoundedSample.sample` is bounded in both entry count and total UTF-16 length while
`BoundedSample.total` is exact. A companion assertion checks every diagnostic value is a loggable scalar —
never an object, never `undefined`.
**Proved by.** `CONF-O31` in `conformance/tests/diagnostics.test.ts`.

### CONF-I40. A discarded event may be missing the identifier you would log it by

**Lesson.** Publishers strip DTSTART, or strip UID, before deleting.
**Learned from.** `ics-discard-telemetry.test.ts :: "counts an event the feed publisher stripped UID from
before deleting it"`.
**Honoured by.** `WithheldIdentity` already requires at least one of `uid` and `id`. The fixture corpus
includes an identity-less discard, and the case asserts it is still reported with reason `missingIdentity`
rather than dropped silently.
**Proved by.** `CONF-O32` in `conformance/tests/diagnostics.test.ts`.

### CONF-I41. A withheld identity must not cost the user its existing mirror

**Lesson.** An over-budget series was dropped from inserts but had to be kept from removals, and its
mirrors kept too, or a widened sync range mass-deletes the user's events and pushes the calendar into
permanent backoff.
**Learned from.** `core/sync-engine/ingest.ts` lines 247–257; `core/sync/operations.ts`
(`withheldSourceEventStateIds`); `operations.test.ts :: "keeps the mirrors of a series withheld for
exceeding the occurrence budget"`, *"still retires a withheld series' mapping once it falls outside the
requested window"*.
**Honoured by.** The withheld case is asserted on the **destination** side as well: a mirror whose source
identity was withheld this run must still exist afterwards, and must still be retired when it leaves the
window. It is called out separately because a listing-only assertion would have missed the production
incident.
**Proved by.** `CONF-O33` in `conformance/tests/deletion-safety.test.ts`.

### CONF-I42. A cancelled event is not an absent event

**Lesson.** `STATUS:CANCELLED` is an input, never a filter; a cancelled master cancels its detached
overrides; Google carries `cancelledEventIds` separately from `changedEventIds`.
**Learned from.** `ics/utils/parse-ics-events.ts`; `parse-ics-events.test.ts :: "drops a cancelled master
and all of its detached overrides"`; `providers/google/source/utils/fetch-events.ts`.
**Honoured by.** `Removal` already distinguishes `deleted`, `cancelled` and `outOfScope`, and
`ProviderSeed` carries `cancelled` and `unattributableRemovals` so all three states can be produced. The
case seeds one identity the source keeps, one it reports as cancelled and one tombstone that names no
identity, then asserts the cancellation is removed **as a cancellation**, the kept identity is not removed,
the unnamed tombstone appears only as `outOfScope`, and that no `outOfScope` marker drives a derivable
removal. The negative control reports the cancellation as a plain deletion.
**Proved by.** `CONF-O34` in `conformance/tests/deletion-safety.test.ts`.

### CONF-I43. An unsupported construct is withheld and counted, never approximated

**Lesson.** Silently treating THISANDFUTURE as a plain override changes the meaning of every subsequent
occurrence.
**Learned from.** `parse-ics-events.test.ts :: "reports THISANDFUTURE as unsupported instead of changing
its meaning"`.
**Honoured by.** The generic form: for every `RepresentabilityConstraint` the adapter's capabilities say it
cannot meet, the suite feeds an input violating it and asserts the result is `unrepresentable` with that
exact constraint — never a "best effort" representation. The negative control is a mutant adapter that
clamps instead of refusing.
**Proved by.** `CONF-O35` in `conformance/tests/capabilities.test.ts`.

### CONF-I44. An occurrence changing identity is a reassignment, not delete plus add

**Lesson.** Treating it as delete+add makes the destination flicker and can orphan the real event; the
reassignment must first prove the mirror is still ours.
**Learned from.** `core/sync/operations.ts` (`OccurrenceReassignment`); `operations.test.ts :: "recreates a
mapped event when the same event ID moves"`.
**Honoured by.** A case that writes a recurring series, lists it back and asserts the target it is about
to reassign is `ours` (or `indeterminate`, where the adapter declares no provenance channel), then moves the
series' anchor with a single conditional update. It asserts exactly one update, no delete, a precondition on
every write, and that the fingerprint changed — the anchor is part of identity, so a series moved to a new
`DTSTART` must not hash the same as the one it left (RFC 5545 §3.8.5.3).
**Proved by.** `CONF-O36` in `conformance/tests/writes.test.ts`.

### CONF-I45. A quiet calendar still advances its cursor

**Lesson.** With zero inserts and zero deletes, ingest still flushes when there is a new sync token, a
changed snapshot or new coverage — otherwise the cursor never advances and every poll refetches from the
same point forever.
**Learned from.** `core/sync-engine/ingest.ts` lines 344–366; `ingest.test.ts :: "flushes sync token even
when delta sync yields no event changes"`.
**Honoured by.** A case that polls an unchanged calendar under a delta cursor and asserts the returned
listing carries a `SyncCursor` different from the one supplied, while the write count is zero. "No work"
must not mean "no cursor write" — this is the exact counterweight to CONF-I9, and the pair is generated
together so neither can be satisfied by breaking the other.
**Proved by.** `CONF-O37` in `conformance/tests/cursor.test.ts`.

### CONF-I46. A delta item is a patch, not a snapshot

**Lesson.** Graph documents that updated instances carry the id plus *at least* the changed properties,
that the same entity can appear multiple times in one session, and that no ordering may be assumed.
**Learned from.** learn.microsoft.com/graph/delta-query-overview §Resource representation, §Replays.
**Honoured by.** A case in which the provider emits a delta item carrying only the id and one changed
field: the adapter must either fill the omitted fields from its own read or report the item as withheld —
it must never emit a `RemoteEvent` whose omitted fields are blanked, which the case detects by comparing
against the pre-delta content.
**Proved by.** `CONF-O38` in `conformance/tests/cursor.test.ts`.

### CONF-I47. Servers rewrite what you submit, so the written representation is not authoritative

**Lesson.** RFC 4791 §5.3.4 forbids returning a strong ETag when the stored bytes differ from the submitted
bytes, so the client must re-read rather than assume its local copy is authoritative. Google normalises
bodies likewise.
**Learned from.** RFC 4791 §5.3.4; the push-echo suites.
**Honoured by.** Every write outcome carries a `RemoteVersion`, and the reference deliberately rewrites
what it stores, so the submitted representation is never the stored one. `CONF-O39` proves the consequence
the caller must live with: a second write whose precondition was **not** taken from the provider's latest
answer — the version the previous write returned — is refused as a typed `conflict`, which is what forces
the re-read. The case is filed here rather than under `CONF-I14` because the lesson is about the
authority of the returned version, not about create idempotency.
**Proved by.** `CONF-O39` in `conformance/tests/writes.test.ts`.

### CONF-I48. There is no universal create-idempotency primitive, so it is declared vocabulary

**Lesson.** CalDAV mandates UID uniqueness within a collection and offers `If-None-Match: *`; Google has no
conditional insert at all and must go through `events.import` with an `iCalUID`.
**Learned from.** RFC 4791 §4.1 and §5.3.2; Google's version-resources guide (*"no support for conditional
modifications for insert"*) and the `events.import` reference.
**Honoured by.** `WriteIntent.create` requires both an `IdempotencyKey` and `precondition: { kind:
"absent" }`, so the guarantee is in the type regardless of vocabulary. `supports.precondition` selects
which mechanism the case exercises, and there is **no** value that removes the replayed-create case: an
adapter that cannot express a conditional insert must instead prove that the caller-supplied
`IdempotencyKey` deduplicates.
**Proved by.** shared with CONF-I14, which owns the replayed-create case in
`conformance/tests/writes.test.ts`; this entry adds no case of its own.

### CONF-I49. A cursor is opaque, and a cursor the adapter cannot read is `cursorLost`, never an empty delta

**Lesson.** Graph encodes `$select` and other query parameters inside the deltaLink, so reconstructing a
request from a token's parts changes its meaning. An empty delta on a bad cursor is the worst possible
answer: it reads as "nothing changed" and, to a snapshot-shaped consumer, as "everything was deleted".
**Learned from.** learn.microsoft.com/graph/delta-query-overview §State tokens; RFC 6578 §3.2.
**Honoured by.** The harness never parses `SyncCursor.value`. A case hands the adapter a cursor whose bytes
have been mutated and asserts `cursorLost` or a `cursorInvalid` failure — never a throw, and never an empty
`delta`. The suite asserts nothing about the cursor's format.
**Proved by.** `CONF-O40` in `conformance/tests/cursor.test.ts`.

### CONF-I50. Truncation and coverage are different claims, even where the RFC lets one token carry both

**Lesson.** RFC 6578 §3.6 says the `DAV:sync-token` returned with a truncated result *"MUST represent the
correct state for the partial set of changes returned"* — so a compliant CalDAV server hands back a
resumable token on a short page. That token is safe to page with and catastrophic to treat as coverage.
**Learned from.** RFC 6578 §3.6/§3.7 read against `ingest-truncation.test.ts :: "deletes every stored
source event when a fetch silently returns a subset"`.
**Honoured by.** The protocol splits the two: a truncated read is `kind: "partial"` carrying a
`Continuation` and structurally no `cursor` and no `coverage`. The case asserts a CalDAV-shaped adapter
surfaces the per-page token as a `Continuation` and never as a `SyncCursor` — resumability is preserved,
coverage is not claimed.
**Proved by.** `CONF-O41` in `conformance/tests/deletion-safety.test.ts`.

### CONF-I51. Timing fixtures are built on `setTimeout` and a fake clock, never `Bun.sleep`, never real time

**Lesson.** `Bun.sleep` is a native primitive `vi.useFakeTimers` cannot patch, so any test built on it burns
real wall time in CI. The repo has paid for this twice. `bun test` is also the wrong runner and produces
bogus *"vi.hoisted is not a function"* errors.
**Learned from.** commits `34dc5079` (#806) and `e39851df` (#808); `core/utils/backoff.ts`;
`packages/sync/src/sync-lock.ts`.
**Honoured by.** The package's `TestClock` is built on `setTimeout` only, the stall fixture is
`new Promise(() => {})` rather than a long timer, and every advance uses `vi.advanceTimersByTimeAsync` —
the synchronous variant does not flush microtasks between callbacks and deadlocks against awaited promises.
The hygiene test greps `src/` and `tests/` for the unfakeable primitive **and** drives a real sleep under
fake timers, asserting the timer is armed, that advancing fake time resolves it, and that the injected
clock moved by exactly the interval slept. The generated `CONF-L` cases run on **real** timers, because an
adapter's own suite will; their budgets are milliseconds, not seconds. The vitest config keeps a real
per-test timeout as a backstop so a genuine wedge fails fast instead of hanging CI.
**Proved by.** `conformance/tests/hygiene/no-bun-sleep.test.ts`.

### CONF-I52. `AbortSignal.timeout` is not patched by fake timers, so deadlines come from the injected clock

**Lesson.** vitest's fake timers do not mock `AbortSignal.timeout` or `node:timers/promises`; the root cause
is upstream in sinon fake-timers and the issue is still open.
**Learned from.** github.com/vitest-dev/vitest/issues/3088.
**Honoured by.** `OperationContext.deadline` is an `Instant` and `OperationContext.now` is a function, both
supplied by the suite; the suite constructs its own `AbortController` and fires it from a `setTimeout`.
Neither the suite nor the reference provider calls `AbortSignal.timeout`, and a hygiene test asserts that.
**Proved by.** `conformance/tests/hygiene/no-unpatchable-timers.test.ts`.

### CONF-I53. A wall-clock assertion measures the CI agent, not the algorithm

**Lesson.** The repo learned to assert on structure — call counts, ordering, emitted fields — and to test
timing attribution by injecting a clock rather than measuring.
**Learned from.** `phase-timing-clock.test.ts`; ledger `RECON-I83`.
**Honoured by.** The deadline obligation is phrased as *"rejected with a deadline failure after the deadline
elapsed on the fake clock"*, never *"completed within N real milliseconds"*. No case in this package reads
`performance.now()` or `Date.now()`; a hygiene test enforces it.
**Proved by.** `conformance/tests/hygiene/no-wall-clock.test.ts`.

### CONF-I54. Dependencies arrive as arguments, and the suite must detect an adapter that ignores them

**Lesson.** Every coordinator in the codebase takes its store as a parameter, which is precisely what makes
the lockup tests possible with stubs. An adapter that imports its own clock or `fetch` makes the deadline
and abort obligations pass **vacuously**, which is worse than not running them.
**Learned from.** `core/oauth/refresh-coordinator.ts`, `core/sync-engine/generation.ts`,
`packages/sync/src/sync-lock.ts`, `core/source/ingest-lock.ts`.
**Honoured by.** `create(environment)` receives the clock, the concurrency ceiling, the hash function, the
installation id and the transport stub, and `runConformance` takes the `describe`/`it` runner as an
argument rather than importing one. A dedicated **injection** case asserts the transport call count and the
clock read count both rose across one listing; an adapter that reached past its arguments fails that case
explicitly instead of quietly passing the whole lockup family vacuously. It is a case in the same generated
set rather than a hook that runs before each lockup case, so it is visible in the report and in the ledger
walk like every other guarantee.
**Proved by.** `CONF-L13` in `conformance/tests/injection.test.ts`.

### CONF-I55. The reference implementation must be adversarial about its own success

**Lesson.** The repo's convergence tests re-run the whole pipeline and assert a fixed point, and several are
named for it.
**Learned from.** the twelve `*convergence*` suites; `vfy-shaping-fixed-point.test.ts`.
**Honoured by.** The reference provider is exercised by a fixed-point case — list, apply, list, list,
assert the write log did not grow — and is run through the full suite **bare**, with a companion test
asserting the unmutated reference fails nothing at all. Each fixture is then asserted for the outcome it
exists to produce: `truncatingAfter(1)` must answer `partial`, `expiringCursorAfter(1)` must answer
`cursorLost` on the poll after the first, `conflictingOn(create)` must answer `conflict`, and
`stallingOn(write)` must settle at its deadline rather than never. Separately, every case ships a negative
control: a mutated reference provider that must fail exactly that case and no other.
**Proved by.** `conformance/tests/reference/fixed-point.test.ts`,
`conformance/tests/reference/negative-controls.test.ts`.

### CONF-I56. A failed run must not leak state into the run that follows it

**Lesson.** No phase time carried forward, no counters accumulated, no partially flushed checkpoint left
ambiguous.
**Learned from.** `phase-timing-failures.test.ts :: "keeps a failed run from leaking phase time into the
runs that follow it"`; `ingest.test.ts :: "checkpoints a successful chunk before a later chunk fails"`.
**Honoured by.** A case that fails mid-run against a provider instance and then runs again against the same
instance, asserting the second run converges and reports fresh per-run diagnostics rather than accumulated
ones.
**Proved by.** `CONF-O42` in `conformance/tests/diagnostics.test.ts`.

### CONF-I57. A conformance suite with a shared provider acquires order dependence

**Lesson.** Order dependence in a suite whose job is proving convergence is self-defeating.
**Learned from.** the repo's per-test factory pattern; the brief's `create` factory.
**Honoured by.** `create` is invoked **per case**, never per suite, and `ProviderUnderTest.dispose` runs in
`afterEach`. Case order is derived from the `as const` case-id list, so it is stable and inspectable, but no
case may depend on it.
**Proved by.** `conformance/tests/harness/per-case-isolation.test.ts`.

### CONF-I58. Provider differences belong in declared data, not in three copies of the same describe block

**Lesson.** `calendar-rediscovery-adapters.test.ts` is three near-identical describe blocks, one per
provider — parity written three times instead of once.
**Learned from.** `packages/calendar/tests/core/source/calendar-rediscovery-adapters.test.ts`.
**Honoured by.** This is the whole package: one `runConformance` call per adapter, one case list, capability
values selecting branches. The existing three-block test is the prototype, and retiring it is the
acceptance criterion for the package.
**Proved by.** n/a — this is the package's premise, not a case.

### CONF-I59. The invariant is the test name

**Lesson.** Nearly every hard-won invariant in the old code survives as prose above a boolean flag
(`isDeltaSync`, `unchanged`, `fullSyncRequired`, `comparable`), which is exactly why the same bug classes
recurred.
**Learned from.** `core/sync-engine/ingest.ts` (`FetchEventsResult`: nine optional flags and four comment
blocks).
**Honoured by.** Every generated case's title is the invariant, prefixed with its `CONF-O`/`CONF-L` id and
cross-referenced to its ledger entry in `src/case-id.ts`, so the ledger can be walked against the suite by
grep — the mechanical walk `RECON-I84` added for sync-reconcile.
**Proved by.** `conformance/tests/hygiene/ledger-citations.test.ts`.

### CONF-I60. A non-IANA zone identifier must never reach a canonical event

**Lesson.** Windows/CLDR identifiers must be mapped from the full CLDR table and `tzone://Microsoft/Custom`
TZIDs resolved from their declared VTIMEZONE offsets or refused — never guessed — and a Windows id must
never leak out as `startTimeZone`.
**Learned from.** commits `ac6fa18c` (#244) and `7c276d8e` (#242);
`outlook-windows-timezone.test.ts :: "does not return Windows timezone ID as startTimeZone"`.
**Honoured by.** Zone **resolution** belongs to sync-ical (ICAL-I17), but one negative assertion is cheap
and it caught a real production bug: every `ZoneId` an adapter returns on a `RemoteEvent` must be accepted
by `Intl.DateTimeFormat` as an IANA identifier, or the write must fail with constraint `zoneIdentifier`.
**Proved by.** `CONF-O43` in `conformance/tests/capabilities.test.ts`.

---

## Not applicable

### CONF-I61. RFC 5545 nominal versus exact DURATION

Weeks and days are applied in wall time (a DST day is 23 or 25 hours); hours, minutes and seconds are
absolute. **Not applicable.** This is `ICAL-I23` and `RECON-I57`. sync-conformance computes no durations. It
applies only indirectly: a fixture that needs a DST-crossing recurring event must take its expected values
from `@keeper.sh/sync-ical`, never recompute them here.

### CONF-I62. All-day events as a pair of UTC midnights on the UTC day grid

Interpreted all-day events are anchored to the UTC midnight of their local calendar day, and re-anchoring
must move the whole recurrence identity set together. **Not applicable** as arithmetic — that is entry 44 /
`ICAL-I26` / `ICAL-I27`. The one transferable half **is** adopted, as `CONF-I80`: `supports.allDay` decides
which shape the suite feeds the adapter, and `CONF-O45` asserts the adapter never silently converts between
them.

### CONF-I63. VTIMEZONE synthesis

Validate-then-emit, no perpetual annual rule for zones whose transitions move, southern-hemisphere direction
preserved, whole-minute offsets, an old event must not truncate the rules current events need.
**Not applicable.** `ICAL-I30`/`I31`/`I22`. Recorded so its absence is a decision, not an oversight.

### CONF-I64. Wall-time resolution: normal, gap, fold

A gap time shifts forward by the transition, a fold takes the earlier instant, and the second pass of a
fall-back hour must be written in UTC. **Not applicable.** `ICAL-I20`/`I32`. Conformance fixtures use UTC
instants only, so no case here depends on a fold or gap decision. **Fixtures must not sit on a DST
boundary** — that is a rule on the fixture corpus, and it is why this entry exists rather than being absent.

### CONF-I65. Property-level lenient parsing

Bare 8-digit dates are rewritten to declare `VALUE=DATE` only when they are real calendar dates, only for
date-typed properties, only when no parameters are declared, and mixed lists are rejected wholesale.
**Not applicable.** `ICAL-I16`. The transferable rule is that any fixture that emits a malformed feed must
be byte-exact, so a repair regression is visible rather than absorbed.

### CONF-I66. TZID applies to every value on a property

A mixed multi-value EXDATE must be split across two property lines; `X-WR-TIMEZONE` never overrides an
explicit TZID. **Not applicable.** `ICAL-I28`/`I29`. Relevant here only as a source of realistic fixture
content.

### CONF-I67. Recurrence expansion budgets

The occurrence-budget arithmetic belongs elsewhere. **Not applicable** as arithmetic; its *consequence* — a
withheld series must not lose its mirror — is adopted as `CONF-I41`.

### CONF-I68. Exhaustive wall-time sweeps

Every transition since 1925 across every zone. **Not applicable** as subject matter; sync-conformance
asserts on instants, never on wall times. The **methodology** is adopted: prefer a generated sweep to a
handful of hand-picked examples, which is what the window-boundary sweep (`CONF-I35`) and the
property-based invariants (`CONF-I70`) do.

---

## Dependencies and process

### CONF-I69. Zero runtime dependencies

`package.json` declares one dependency, `@keeper.sh/sync-protocol` (workspace, source-consumed), and nothing
else. Everything this package needs — a canonical encoder, a clock, a hash seam, an in-memory store — is
under a hundred lines each and is code we must own, because it is the thing being tested.

### CONF-I70. `@fast-check/vitest` is the one proposed dev dependency

Proposed for exactly three invariants: canonicalisation (permuted key order and equivalent absent-value
spellings produce identical canonical bytes), convergence (`apply(apply(x)) === apply(x)`), and a
model-based command sequence over create/update/delete/list asserting no lost update. Official vitest 4.x
support starts at `0.2.3`. **Not taken in this pass**: the package ships zero dev dependencies beyond
vitest and the shared config, and each of the three invariants is currently asserted by a named case
(`CONF-O21`, `CONF-O9`, `CONF-O44`) whose failure message says what broke. Confined to invariants if it
is ever taken: property tests give worse failure messages and non-obvious shrink output, and **the named
example cases are the specification** (`CONF-I59`). The suite must not become property-based.

### CONF-I71. Rejected: `ical.js`, `ts-ics`, `rrule`, `tsdav`

They belong to `@keeper.sh/sync-ical` and `@keeper.sh/calendar`. Pulling any of them in would drag timezone
resolution into the conformance layer and re-litigate settled ICS learnings in a package that has no
business owning them.

### CONF-I72. Rejected: `temporal-polyfill` / `@js-temporal/polyfill`

Temporal is Stage 4 and ships natively in current Firefox, Chrome and Node, but Safari is still flagged and
the polyfills cost 35–50KB. Decisively: this package needs instants only, and the protocol already models
them as `Instant`. A second time model in a package that does no wall-time arithmetic buys nothing. Revisit
only if `@keeper.sh/sync-ical` migrates first.

### CONF-I73. Rejected: `fast-json-stable-stringify` and any canonicalisation package

We canonicalise only our own protocol objects, which are I-JSON by construction: no bigints, no `NaN`, no
unpaired surrogates, integers only. The hard eighty percent of RFC 8785 is ECMAScript number serialisation
we do not need. Roughly forty lines, owned here, with an explicit test for the sorting rule — UTF-16
code-unit order, **not** `localeCompare` — including astral-plane and combining-mark keys.

### CONF-I74. Rejected: an off-the-shelf conformance framework

The MCP and Connect conformance suites are process-level harnesses driving out-of-process implementations
over a wire protocol. Our adapters are in-process TypeScript functions, so an exported `runConformance` that
calls `describe`/`it` is simpler and gives adapters native vitest reporting, watch mode and turbo caching
for free. We own the reporting; that is a few dozen lines.

### CONF-I75. `Bun.CryptoHasher` is used, but injected

Native, synchronous, no import ceremony — and it is what `runConformance` injects by default, as
`environment.hash: (input: string) => string`, per the no-module-level-dependencies rule.
`RunConformanceOptions.hash` overrides it so a suite can substitute a collision-forcing hasher and prove the
conflict path actually fires rather than being unreachable. A hasher that collides on equal-length inputs is
not a seam by accident: fingerprints feed `matchesFingerprint` preconditions, so a collision would make a
stale precondition compare equal. The package's own harness therefore hashes with `Bun.CryptoHasher` too and
keeps the colliding one as an explicit, named seam.

### CONF-I76. vitest stays; `bun test` is not adopted

Bun 1.3 has landed `vi.useFakeTimers` compatibility, which makes the switch newly tempting. The repo is on
vitest 4.1.4 with turbo caching per package, and a runner split would fragment fixtures. Revisit only if
Bun's coverage and vitest 4 API parity are complete across every package at once. The package script stays
`bun x --bun vitest run`.

### CONF-I77. `supports` selects a branch; it never removes a guarantee

The brief's flat capability record is the one thing worth challenging, and this is the resolution: no
capability value deletes a case. Create idempotency has no `none` branch; `deletionAuthority` has two
branches and both are generated; `provenanceChannel: "none"` gets the indeterminate-provenance case rather
than no case; `delta: { kind: "none" }` gets the `noDelta` branch. `CaseGate` has exactly two shapes,
`ungated` and `branch` — the `skip` shape was **deleted**, so a future gate cannot quietly drop a case, and
`ConformanceReport` no longer carries a `skipped` list nobody could fill or a `notAttempted` list nothing
could populate. The gate table is one `as const` record, so the gated ids and the branch selection cannot
drift apart, and the ungated list is derived from it and surfaced on the report.

### CONF-I78. Every case ships a negative control

A conformance case nobody has watched fail is an assertion, not a test. Each `CONF-O`/`CONF-L` id has a
matching mutant of the reference provider in `conformance/tests/reference/negative-controls.test.ts`, and
the control asserts the mutant fails **that** case — a mutant that fails three cases is over-broad, and a
mutant that fails none is a hole in the suite.

---

## Added after review

### CONF-I79. Two writers holding one precondition must not both win

**Lesson.** The mirror now writes back to real calendars, and two ticks can overlap: a scheduled sync and a
push-triggered one both read the same version and both write. If the provider decides against the version it
read and commits after the other has already committed, the second write silently reverts the first — an
overwrite nobody can see in the write log, because both entries say `updated`.
**Learned from.** the adversarial review of this package's first implementation pass, which found the brief's
explicit obligation *"two concurrent writers cannot clobber each other without one seeing a conflict"*
unexercised: `CONF-O39` covered only the sequential replay, and the only `concurrently` helper fanned out
`listChanges`, never `write`.
**Honoured by.** `CONF-O44` issues two updates carrying the same `matchesVersion` precondition without
awaiting the first, and insists exactly one answers `updated` while the other is a typed conflict that did
not overwrite, with the calendar left holding exactly one applied write. The negative control is a reference
that yields between deciding a write and committing it, which is precisely the read-modify-write window a
provider with an await in the middle would open.
**Proved by.** `CONF-O44` in `conformance/tests/writes.test.ts`.

### CONF-I80. An all-day event must never be silently converted between representations

**Lesson.** `dateOnly` and `utcMidnightPair` are both legitimate; converting between them without being asked
moves every all-day event by up to a day, in whichever direction the destination's grid disagrees.
**Learned from.** `ICAL-I26`/`ICAL-I27` and entry 44 (`interpret-full-day-timed-events`, `build-zoned-date`),
read against `supports.allDay`, which was declared by every adapter and consulted by nothing.
**Honoured by.** `CONF-O45` writes an all-day event in the representation the adapter declared, lists it back,
and asserts the returned `EventTime.kind` is the one submitted and that a `utcDay` grid really lands on UTC
midnights. The negative control converts `allDay` to a midnight pair on the way out.
**Proved by.** `CONF-O45` in `conformance/tests/capabilities.test.ts`.

### CONF-I81. A declared throttle signal is a promise about classification

**Lesson.** Backoff decisions are made from a status, and a status the adapter did not declare must not be
backed off as a throttle — that is how a permanent failure becomes an infinite polite retry, and how a real
throttle becomes a hard failure.
**Learned from.** `CONF-I30` (classify by discriminant, never by message text) read against
`supports.throttleSignals`, which was declared and consulted by nothing.
**Honoured by.** `TransportBehaviour` carries a `status` shape, and `CONF-O46` drives every signal the adapter
declared, asserting each is classified `rateLimited` and that `retryAfter` is present exactly when the
declaration promised it, then drives an undeclared status and asserts it is **not** classified as a throttle.
The negative control ignores the declaration.
**Proved by.** `CONF-O46` in `conformance/tests/capabilities.test.ts`.

### CONF-I82. "No work" means no write, never no read

**Lesson.** An unchanged feed must still be re-read and re-validated: the ICS adapter reparses byte-identical
snapshot content on purpose, because that is how a stored row that fails validation is recovered. An adapter
that short-circuits on an unchanged ETag satisfies the convergence lesson and defeats the recovery one.
**Learned from.** `fetch-adapter.test.ts :: "reparses unchanged snapshot content so stored-state validation
can recover"` (`ICAL-I38`), read against `CONF-I9` and `CONF-I12`, which were in tension and said so nowhere.
**Honoured by.** `CONF-I9`'s convergence claim is now phrased as a count of **writes**, and `CONF-O12` polls
a feed byte-identical to the previous poll while a known row is corrupt, asserting the second poll still
demands a resync rather than short-circuiting past the row it has to recover.
**Proved by.** the corrupt-known-row case in `conformance/tests/deletion-safety.test.ts`, which this entry
shares with `CONF-I12`; it adds no case of its own.

---

## Module map

```
src/index.ts                     the public surface and nothing else
src/violation.ts                 ConformanceViolation — the suite's own typed failure
src/case-id.ts                   conformanceCaseIds as const, ConformanceCaseId, ledger cross-reference
src/options.ts                   RunConformanceOptions, ConformanceEnvironment, ProviderUnderTest
src/report.ts                    ConformanceReport, SelectedCase, SkippedCase, ungatedCaseIds
src/clock.ts                     TestClock — setTimeout only, injected, never Bun.sleep
src/canonical.ts                 RFC 8785 key ordering; the one deep-comparison encoder
src/registry/case.ts             ConformanceCase: id, title, ledger, gate, run
src/registry/gates.ts            capability -> branch selection; never case removal
src/single-flight.ts             the coalescing slot: released on every settlement, abandonable
src/deadline.ts                  raceDeadline — the one place an await is given a ceiling
src/transport.ts                 the injected transport stub and its typed failures
src/environment.ts               createConformanceEnvironment: clock, concurrency, hash, transport
src/limits.ts                    the suite's declared ceilings, handed to the adapter where they bind
src/registry/suite.ts            assembles the ordered case list from the case families
src/cases/deletion-safety.ts     truncation, cursorLost, coverage, withheld, cancelled, empty-vs-failed
src/cases/cursor.ts              advancement, clearing, opacity, scope binding, supersession, patches
src/cases/writes.ts              precondition required, conflict, replayed create, replace, reassignment
src/cases/provenance.ts          own-event round trip, foreign canary, indeterminate
src/cases/window.ts              boundary sweep, degenerate ranges, storage versus mirror bounds
src/cases/capabilities.ts        declared refusals actually refuse; zone identifier
src/cases/diagnostics.ts         bounded samples, zeros, idempotence, no content leakage
src/cases/convergence.ts         second-poll no-op, order permutation, dedupe, canonicalisation
src/cases/hostile-content.ts     failure classification is immune to event content
src/cases/lockups.ts             deadline, abort, ceiling, lease, single-flight, fan-out, concurrency
src/cases/injection.ts           the anti-vacuity case: the injected seams were actually used
src/cases/isolation.ts           one bad item does not stall the feed
src/cases/intents.ts             the write intents the cases submit
src/assertions/no-removal.ts     assertNoRemovalDerivable — the one deletion-safety predicate
src/assertions/listing.ts        listing kind, coverage and cursor assertions
src/assertions/outcome.ts        write-outcome assertions
src/reference/capabilities.ts    the reference provider's declared Capabilities
src/reference/store.ts           in-memory calendars, versions, tombstones, write log
src/reference/cursor.ts          opaque cursor mint and verify, scope-bound, generation log
src/reference/normalize.ts       representability refusals and the deliberate provider-side rewrite
src/reference/fingerprint.ts     canonical encoding fed to the injected hash
src/reference/provider.ts        createReferenceProvider(environment) -> ProviderUnderTest
src/fixtures/decorate.ts         ProviderDecorator and composition
src/fixtures/truncate-page.ts    truncatingAfter(n)
src/fixtures/expire-cursor.ts    expiringCursorAfter(n)
src/fixtures/conflict.ts         conflictingOn(predicate)
src/fixtures/stall.ts            stallingOn(predicate) — new Promise(() => {})
src/fixtures/index.ts            the fixture surface
src/run-conformance.ts           runConformance: gate, register, report
```

## Public API

```ts
const runConformance: <Provider extends ProviderId>(
  runner: SuiteRunner,
  options: RunConformanceOptions<Provider>,
) => ConformanceReport

interface SuiteRunner {
  readonly describe: (name: string, body: () => void) => void
  readonly it: (name: string, body: () => Promise<void>) => void
}

interface RunConformanceOptions<Provider extends ProviderId> {
  readonly name: string
  readonly supports: Capabilities<Provider>
  readonly create: CreateProvider<Provider>
  readonly withinWindow: WindowMembership
  readonly hash?: (input: string) => string
}

type CreateProvider<Provider extends ProviderId> = (
  environment: ConformanceEnvironment,
) => Promise<ProviderUnderTest<Provider>>

interface ProviderUnderTest<Provider extends ProviderId> {
  readonly contract: ProviderContract<Provider>
  readonly seed: (seed: ProviderSeed) => Promise<void>
  readonly inspect: () => Promise<ProviderInspection>
  readonly dispose: () => Promise<void>
}

interface ConformanceEnvironment {
  readonly clock: TestClock
  readonly concurrency: number
  readonly hash: (input: string) => string
  readonly installation: InstallationId
  readonly transport: TransportStub
}

interface TestClock {
  readonly now: () => Instant
  readonly sleep: (milliseconds: number, signal: AbortSignal) => Promise<void>
  readonly advance: (milliseconds: number) => Promise<void>
}

interface TransportStub {
  readonly callCount: () => number
  readonly inFlightPeak: () => number
  readonly stall: () => void
  readonly resume: () => void
}

interface ProviderInspection {
  readonly objects: readonly RemoteEvent[]
  readonly writeLog: readonly WriteLogEntry[]
}

interface ConformanceReport {
  readonly name: string
  readonly selected: readonly SelectedCase[]
  readonly ungated: readonly ConformanceCaseId[]
}

interface ProviderSeed {
  readonly events: readonly RemoteEvent[]
  readonly corruptKnownRows: readonly string[]
  readonly cancelled: readonly EventUid[]
  readonly unattributableRemovals: readonly RemoteEventId[]
}
```

`runConformance` takes the runner as its first argument — `runConformance({ describe, it }, options)` — so
the one dependency this package would otherwise import into the module that uses it arrives as an argument
like every other (`CONF-I54`). `RunConformanceOptions.hash` is optional and defaults to `Bun.CryptoHasher`
(`CONF-I75`); `ConformanceEnvironment.concurrency` is the ceiling `CONF-L11` holds the adapter to, so the
number is declared to the adapter rather than kept private to the suite.

## Test index

`CONF-O1`–`CONF-O46` are the overwrite family; `CONF-L1`–`CONF-L13` are the lockup family. Each id appears
verbatim in its generated case title and in `src/case-id.ts` beside the ledger entry it enforces, and
`tests/hygiene/ledger-citations.test.ts` fails if the three ever disagree.

# sync-google learnings ledger

`@keeper.sh/sync-google` is the Google Calendar implementation of `CalendarProvider` from
`@keeper.sh/sync-protocol`. Its acceptance criterion is `@keeper.sh/sync-conformance` run end to end:
`CONF-O1`–`CONF-O46` and `CONF-L1`–`CONF-L13`. A case this adapter cannot pass is a defect in this
adapter until proven otherwise.

Entries are numbered `GOOG-I1`–`GOOG-I71`. `GOOG-I1`–`GOOG-I50` and `GOOG-I68`–`GOOG-I71` are adopted
(the last four were added in the red phase, when the push and hygiene lessons turned out to have modules
and tests but no numbered entry), `GOOG-I51`–`GOOG-I58` are the explicit not-applicable set, and
`GOOG-I59`–`GOOG-I67` are dependencies taken and rejected. Every
**Proved by** citation names a file under `packages/sync-kit/google/tests` and the exact test name inside
it, or a `CONF-` case id that the conformance run enforces, so the ledger can be walked against the suite
mechanically.

The single most important sentence in this ledger: **Google's own sync guide instructs clients to wipe
their store on a 410, and doing what it says is what deletes users' calendars.**

---

## Adopted

### GOOG-I1. A 410 on a listing is `cursorLost`, never an empty delta

**Lesson.** Google's sync guide says that on HTTP 410 the client should "wipe the client's data store
completely, then execute a new full sync". Following it is the single most destructive thing this adapter
could do: an invalidated cursor says nothing about what still exists, and treating the invalidated response
as an authoritative empty listing removes every mirrored event.
**Learned from.** `https://developers.google.com/workspace/calendar/api/guides/sync` (verified 2026-08-16:
*"the server responds with an HTTP 410 … wipe … and execute a new full sync"*);
`packages/calendar/src/providers/google/source/utils/fetch-events.ts` (`GONE_STATUS ->
{events: [], fullSyncRequired: true}`); `core/sync-engine/ingest.ts:273`
(`flush({inserts: [], deletes: [], syncToken: null})`); test *"clears sync token and returns empty result
when fullSyncRequired is true"*.
**Honoured by.** `classifyGoogleError` maps `(410, "fullSyncRequired")` on `listChanges` to
`{ kind: "cursorLost" }`, and `src/listing/list-changes.ts` answers with the protocol's `cursorLost` arm.
That arm declares `events?: never`, `removals?: never` and `cursor?: never`, so a deletion is not
expressible on it — the guard is type-level, not a runtime check. The adapter has no code path that
constructs `{ kind: "delta", removals: [] }` from a 410.
**Proved by.** `google/tests/cursor/gone-is-not-empty.test.ts :: GOOG-O1: a 410 on the first page yields
cursorLost, zero removals and no cursor`; conformance `CONF-O10`, `CONF-O40`.

### GOOG-I2. A page-level 410 aborts the whole listing, not just that page

**Lesson.** A 410 arriving on page 7 of a paginated delta invalidates everything already collected.
Returning the six good pages plus a fresh token persists a cursor that skips the changes the invalidated
pages held — a silent, permanent hole in the mirror.
**Learned from.** `packages/calendar/src/providers/google/source/utils/fetch-events.ts` (both the
first-page and the `while`-loop `if (result.fullSyncRequired) return`).
**Honoured by.** `src/listing/paginate.ts` returns a `PageWalk` union; `{ kind: "cursorLost" }` is terminal
and discards the accumulator rather than merging it. There is no branch that folds partially collected
pages into a `delta`.
**Proved by.** `google/tests/cursor/gone-mid-pagination.test.ts :: GOOG-O2: a 410 on the third page
discards the two pages already collected`.

### GOOG-I3. A delta that ends without a `nextSyncToken` is cursor loss, not success

**Lesson.** `if (!result.nextSyncToken) return { fullSyncRequired: true }`. Persisting a null token
silently downgrades every future run to a full sync while the code believes it is doing deltas, or keeps
re-using the previous token forever.
**Learned from.** `packages/calendar/src/providers/google/source/fetch-adapter.ts:52-54`.
**Honoured by.** The protocol's `delta` arm carries a non-optional `cursor: SyncCursor`, so "delta without
a cursor" is unrepresentable. A final page with no `nextSyncToken` is mapped to `cursorLost`.
**Proved by.** `google/tests/cursor/missing-token.test.ts :: GOOG-O3: a final page with no nextSyncToken
is cursorLost, not a delta`.

### GOOG-I4. `nextSyncToken` arrives only on the last page, so an interrupted pagination has no cursor

**Lesson.** Google documents that "the `nextSyncToken` field is present only on the very last page". RFC
6578 §3.6/§3.8 states the same rule for WebDAV sync: a truncated `sync-collection` returns a token that
"MUST represent the correct state for the partial set of changes returned". A pagination that stops early
therefore has observations but no coverage claim and no cursor.
**Learned from.** `https://developers.google.com/workspace/calendar/api/guides/sync` (verified 2026-08-16);
`https://www.rfc-editor.org/rfc/rfc6578.html` §3.6, §3.8.
**Honoured by.** Stopping early yields the protocol's `partial` arm: events observed so far, a
`Continuation` (never a `SyncCursor`), and structurally no `removals` and no `coverage`.
**Proved by.** `google/tests/cursor/truncation-is-partial.test.ts :: GOOG-O4: a page ceiling stop yields a
continuation and no cursor`; conformance `CONF-O41`, `CONF-O1`.

### GOOG-I5. The cursor is an owned opaque value that fingerprints the request shape

**Lesson.** `syncToken` is mutually exclusive with `iCalUID`, `orderBy`, `privateExtendedProperty`, `q`,
`sharedExtendedProperty`, `timeMin`, `timeMax` and `updatedMin`, and every request in a sync session must
carry an identical parameter set or Google answers 400. Widening the sync window therefore cannot be done
by changing `timeMin` on an incremental call: it either silently is not applied or 400s.
**Learned from.** `https://developers.google.com/workspace/calendar/api/v3/reference/events/list`;
the repo's own answer in `packages/calendar/src/core/oauth/sync-token.ts`
(`keeper:sync-token:<version>:<base64url>`) and `tests/core/oauth/sync-token.test.ts` *"expires provider
tokens when the absolute sync window advances"*.
**Honoured by.** `src/cursor/cursor.ts` mints `SyncCursor.value` as an encoding of
`{ version, listingMode, windowFingerprint, providerToken }`. `src/cursor/fingerprint.ts` derives the
fingerprint from the exact parameter set that minted it. A cursor whose fingerprint does not match the
current request resolves to `cursorLost` **locally, before any network call** — a deliberate,
non-destructive re-baseline instead of a runtime 400.
**Proved by.** `google/tests/cursor/scope-binding.test.ts :: GOOG-O5: a cursor minted under a narrow window
is refused against a wider one without touching the transport`; conformance `CONF-O11`.

### GOOG-I6. A voluntary cursor invalidation is still `cursorLost`, never a deletion

**Lesson.** Sync tokens are stored versioned, and the version encodes the sync-window version plus a
deterministic per-calendar staggered refresh period, so widening the window invalidates every token and a
fleet does not re-baseline in the same minute. That invalidation is a decision we make, not an error — and
it must land on exactly the same non-destructive path as a provider 410.
**Learned from.** `packages/calendar/src/core/oauth/sync-token.ts`,
`core/oauth/sync-window.ts` (`getDeterministicRefreshOffset`); commits `5b87e77b`, `fd2f5b12`,
*"stagger OAuth full-sync refreshes"* in `1c5171d2`.
**Honoured by.** `cursorVersion` is an `as const` value in `src/cursor/cursor.ts`; a version mismatch takes
the identical `cursorLost` return as GOOG-I1. There is one function that produces `cursorLost` and every
reason funnels through it.
**Proved by.** `google/tests/cursor/version-bump.test.ts :: GOOG-O6: a cursor from an older adapter version
is cursorLost and emits no removals`.

### GOOG-I7. An unreadable cursor is answered, never thrown

**Lesson.** A cursor value the adapter cannot decode is not an exception; it is a resync demand. Throwing
turns a recoverable state into a stalled calendar.
**Learned from.** `packages/calendar/src/core/oauth/sync-token.ts` (unprefixed legacy values decode as
version 0 rather than throwing); conformance `CONF-O40`.
**Honoured by.** `parseCursor` returns `{ kind: "usable" } | { kind: "unreadable" }`; the unreadable arm
returns `cursorLost`. No `throw` on the cursor path.
**Proved by.** `google/tests/cursor/tampered.test.ts :: GOOG-O7: a tampered cursor is cursorLost, not a
thrown error`; conformance `CONF-O40`.

### GOOG-I8. A quiet poll still advances the cursor, and writes nothing

**Lesson.** A delta that finds no changes still returns a fresh `nextSyncToken`. Handing back the cursor we
were given means the feed never moves on and every later poll re-reads the same frontier.
**Learned from.** Conformance `CONF-O37`.
**Honoured by.** `src/listing/list-changes.ts` always mints its cursor from the provider's final
`nextSyncToken`, never from `request.resume`.
**Proved by.** conformance `CONF-O37`; `google/tests/cursor/quiet-poll.test.ts :: GOOG-O8: a poll that
finds nothing mints a new cursor and issues no write`.

### GOOG-I9. A run that did not complete never advances the frontier

**Lesson.** A transport failure part way through must leave the caller holding the cursor it started with,
or the changes the failed run never delivered are skipped forever.
**Learned from.** Commit `0184ea19` *fix(ics): don't wipe existing events when remote fetch fails (#383)*;
conformance `CONF-O24`.
**Honoured by.** The cursor is minted only on the success path of the last page. Every failure returns
`Result.ok === false`, which carries no cursor at all.
**Proved by.** conformance `CONF-O24`.

### GOOG-I10. Deletions are only the identities Google explicitly named

**Lesson.** Removals are computed from `status: "cancelled"` entries, never from absence. Absence in a
delta page means "unchanged"; inferring deletion from it deletes the entire calendar on the first quiet
delta.
**Learned from.** `packages/calendar/src/core/source/event-diff.ts:230-265`
(`buildSourceEventStateIdsToRemove` delta branch); commit `d079c15c` *"remove stale event states after
delta moves"*.
**Honoured by.** The `delta` arm's `removals` are built only from decoded `{ kind: "cancelled" }` items.
`deletionAuthority: "snapshotAbsence"` applies only to the `snapshot` arm, where `timeMin`/`timeMax` prove
the window that was read.
**Proved by.** conformance `CONF-O13`, `CONF-O34`; `google/tests/listing/delta-absence.test.ts ::
GOOG-O10: a delta naming one cancellation removes exactly one of a hundred stored identities`.

### GOOG-I11. A changed identity that no longer intersects the window is a removal, not a silent drop

**Lesson.** An event the user moved to next year stays mirrored forever at its old time if a delta item we
filter out is simply dropped. This is the one legitimate delete-from-a-changed-id path — and it is not a
`deleted`, because the source still holds the event.
**Learned from.** `packages/calendar/src/core/source/event-diff.ts:258-262`; commit `d079c15c`.
**Honoured by.** The protocol's third removal arm, `{ kind: "outOfScope", id }`, carries no `uid` and is
never treated as an authoritative deletion by `sync-reconcile`. `src/listing/list-changes.ts` emits it for
a changed id whose decoded item falls outside `withinGoogleWindow`.
**Proved by.** `google/tests/listing/moved-out-of-window.test.ts :: GOOG-O11: an event moved past the
window edge is reported outOfScope, never deleted`; conformance `CONF-O34`, `CONF-O26`.

### GOOG-I12. `cancelled` is distinct from absent and from unparseable

**Lesson.** Google guarantees that a cancelled exception of a live recurring event carries **only** `id`,
`recurringEventId` and `originalStartTime`. Folding cancellations into the ordinary item stream sends a
three-field tombstone to the field parser, which reports it as an event with no start or end and counts it
as "unrepresentable" — losing the deletion and inflating the breakage counter at the same time.
**Learned from.** `https://developers.google.com/workspace/calendar/api/guides/recurringevents`; generated
SDK doc comment `calendar/v3.ts:820`;
`packages/calendar/src/providers/google/source/utils/fetch-events.ts` (`collectEvents` skips id-less
cancelled events; `cancelledEventIds` built separately).
**Honoured by.** `src/decode/decode-event.ts` returns a discriminated union
`{ kind: "cancelled" } | { kind: "patch" } | { kind: "undecodable" }`, switched exhaustively with
`assertNever`. A cancelled tombstone never reaches `src/decode/event-time.ts`.
**Proved by.** `google/tests/decode/cancelled-tombstone.test.ts :: GOOG-O12: a three-field cancelled
exception is a tombstone, not an unrepresentable event`; conformance `CONF-O34`.

### GOOG-I13. A cancelled entry with no id is dropped and counted, never guessed at

**Lesson.** A tombstone with no identity names nothing to delete. Passing it on as a removal with a
fabricated id is an unattributable deletion.
**Learned from.** `fetch-events.ts` (`collectEvents` skips id-less cancelled events).
**Honoured by.** The decoder returns `{ kind: "undecodable", reason: "missingIdentity" }`, which lands in
`diagnostics.withheld` and never in `removals`.
**Proved by.** `google/tests/decode/idless-tombstone.test.ts :: GOOG-O13: an id-less cancellation is
counted, not removed`; conformance `CONF-O13`, `CONF-O32`.

### GOOG-I14. A withheld event is present, not absent

**Lesson.** An event we cannot build must not vanish from the listing, because the layer above reads
absence-within-coverage as deletion. Withholding a source must never cost the user the mirror they already
have.
**Learned from.** `packages/calendar/src/core/sync-engine/ingest.ts:246-258` and `:322-330` (both surviving
comments); commit `fdd9ba62` *"never deletes the stored row of the event it withholds"*.
**Honoured by.** `withheld: readonly WithheldEvent[]` rides the `snapshot` and `delta` arms beside
`events`, and `sync-reconcile` counts a withheld identity as present. Withholding is a third outcome
beside upsert and remove, not a filter.
**Proved by.** conformance `CONF-O5`, `CONF-O33`, `CONF-O7`.

### GOOG-I15. Stored state that fails to parse forces a resync, not a deletion

**Lesson.** Invalid stored state is a bug, not normal operation, and on a delta sync the diff cannot be
trusted against rows it cannot read. Silently coercing an invalid stored recurrence rule degrades a
recurring event into a one-off — the exact bug the validation was added to fix.
**Learned from.** `packages/calendar/src/core/sync-engine/ingest.ts:297-303`; commit `71ac9ee1` *"throw on
invalid stored ICS recurrence/exception data"*; user memory *fail loud on internally-produced data*.
**Honoured by.** Cursor state is parsed through `parseCursor`; a failure escalates to `cursorLost`, never
to a deletion and never to a silent default. Data Google produced is tolerated; data we produced fails
loud.
**Proved by.** conformance `CONF-O12`.

### GOOG-I16. Proven coverage is clamped and never substituted by the requested window

**Lesson.** A caller may ask for a decade. The adapter reads what it reads. Claiming coverage it never
proved lets the layer above derive deletions across years it never looked at.
**Learned from.** Conformance `CONF-O4`; `packages/calendar/src/core/oauth/sync-window.ts`.
**Honoured by.** `src/listing/coverage.ts` exports `provenCoverage(window)`, clamping to
`maximumCoverageMs` (366 days) and returning a degenerate window when the request is inverted. The
`CoverageWindow` names the calendar it was proven for, so two calendars' listings cannot be crossed.
**Proved by.** conformance `CONF-O4`; `google/tests/listing/coverage-clamp.test.ts :: GOOG-O16: a decade
request proves at most one year of coverage`.

### GOOG-I17. One window predicate, exported, and degenerate ranges judged by the instant they name

**Lesson.** A half-open window predicate silently drops degenerate ranges: a zero-duration event exactly on
`timeMin` produced no operation on any run, and an inverted range whose start is inside the window was
judged by its end and dropped. The same predicate had been paraphrased in at least eight places, each
diverging. A range that does not end after it starts must be judged by the single instant it names.
**Learned from.** `packages/calendar/src/core/events/time-range.ts` (`overlapsTimeWindow`); commit
`b057d2e0`; `tests/core/sync-engine/degenerate-range-*.test.ts`; test *"admits every degenerate event whose
instant lies inside the sync window"*.
**Honoured by.** `src/window/membership.ts` exports exactly one `withinGoogleWindow: WindowMembership`, and
it is the value handed to `runConformance` as `withinWindow`. A second copy is the defect; a hygiene test
enforces that no other module re-derives it.
**Proved by.** `google/tests/hygiene/one-predicate.test.ts :: GOOG-O17: no module compares a window bound
except the predicate module`; conformance `CONF-O27`, `CONF-O28`.

### GOOG-I18. Across pages the newest revision wins, and an unbuildable newest withholds the identity

**Lesson.** The same event id can appear on several pages of one delta, and the last page does not
necessarily win. Collapse by id choosing the higher `updated` (falling back to `created`). Crucially, if
the **newest** revision is unbuildable, withhold the whole identity — letting an older revision win
resurrects a time the publisher already moved away from.
**Learned from.** `fetch-events.ts` (`shouldReplaceGoogleRevision`/`getGoogleRevisionTime`); tests *"applies
only the final version when a provider occurrence changes repeatedly in one delta"*, *"never reverts a
stored event to the time the publisher moved it away from"*, *"withhold a UID whose newest revision is
unbuildable"*.
**Honoured by.** `src/listing/collapse-revisions.ts` runs over the accumulated page items **before**
decoding, keyed on the provider `id`, choosing the higher `updated` and falling back to `created`; equal
instants break on a stable `(etag, id)` comparison rather than arrival order. A winner that superseded a
loser and then fails to decode is withheld with the protocol's `supersededRevisionUnbuildable`.
**Not carried.** The loser *count* is not surfaced. `ListingDiagnostics` in `@keeper.sh/sync-protocol` has
exactly four members and no counter for superseded revisions; adding one is a shared-contract change that
would break `ical`, `reconcile` and the conformance reference in the same commit. The collapse still
returns `losers` and `superseded` to its caller, and the loss is observable as the withheld entry above.
**Proved by.** conformance `CONF-O7`, `CONF-O22`, `CONF-O8`; `google/tests/listing/revision-collapse.test.ts
:: GOOG-O18: the newest revision wins in either page order`;
`google/tests/listing/revision-collapse.test.ts :: GOOG-O18: a revision with no updated stamp falls back to
created, never to feed order`; `google/tests/listing/revision-collapse.test.ts :: GOOG-O18: two revisions
stamped at the same instant resolve the same way in either order`;
`google/tests/listing/revision-collapse.test.ts :: GOOG-O18: an unbuildable winner that superseded a
buildable loser is withheld as superseded`.

### GOOG-I19. `singleEvents: false` — masters and overrides are reassembled after pagination completes

**Lesson.** With `singleEvents: true` Google expands the series for us, which is convenient but makes the
delta lossy for series edits, hides the master's RRULE, and changes which tombstones arrive: with
`showDeleted` and `singleEvents` both true you receive only single deleted instances and never the
underlying series. With `singleEvents: false` the master and its `RECURRENCE-ID` overrides arrive
independently and can straddle pages, and an override can arrive **before** its master.
**Learned from.** `https://developers.google.com/workspace/calendar/api/guides/recurringevents`;
`https://developers.google.com/workspace/calendar/api/v3/reference/events/list`; prior art
`fetch-events.ts:113` (`singleEvents: true`); commit `71ac9ee1` *fix(ics): emit recurring events as master +
RECURRENCE-ID overrides (#387)* — emitting overrides as fresh UIDs double-books every moved occurrence.
**Honoured by.** `src/listing/request-shape.ts` fixes `singleEvents: false` in an `as const` record.
`src/listing/assemble-series.ts` accumulates overrides against the series key and merges a master that
arrives later, so assembly is order-independent and runs only **after** pagination completes. The protocol
carries the series as one `RecurringContent` with an opaque `RecurrencePayload`; this package never expands
a rule. Every override contributes an `EXDATE` line at its `originalStartTime` to its master's
`RecurrencePayload.exceptions` (RFC 5545 §3.8.5.1), so the vacated slot never mirrors, and the override
itself is emitted as its own single-occurrence event under the instance uid of GOOG-I20 — never dropped,
never silently `continue`d. A cancelled override reaches the cancelled arm and becomes a `Removal`, which
the earlier skip swallowed entirely.
**Not carried.** Google sends a master and its overrides as separate resources, and a delta may carry the
override without the master. When the master is not in the same accumulated page set there is nothing to
attach the `EXDATE` to; the detached occurrence is still emitted, with the same deterministic identity it
would have had, so nothing is lost or duplicated, but the vacated slot is only closed on a listing that
carries both. The protocol has no `RECURRENCE-ID` arm to express the pairing across listings.
**Proved by.** `google/tests/listing/series-assembly.test.ts :: GOOG-O19: an override arriving before its
master on an earlier page assembles into one series`; `google/tests/listing/series-assembly.test.ts ::
GOOG-O19: a moved occurrence vacates its original slot and is carried at its new time`;
`google/tests/listing/series-assembly.test.ts :: GOOG-O19: an override behaves the same whether or not its
master shares the page set`; conformance `CONF-O36`.

### GOOG-I20. Instance identity is `(recurringEventId, originalStartTime)`, never the current start

**Lesson.** Expanded instances of a series all share one `iCalUID` while having distinct `id`s
(`masterId_20260101T090000Z`). Deduplicating or keying by `iCalUID` collapses a whole recurring series to a
single event. `originalStartTime` "uniquely identifies the instance within the recurring event series even
if the instance was moved", so keying on the instance's current start double-books every moved occurrence.
**Learned from.** `https://developers.google.com/workspace/calendar/api/v3/reference/events`;
`fetch-events.ts` (`changedEventsById` keyed on `event.id`); `buildSourceEventInstanceKey` in
`core/source/event-diff.ts`; tests *"adds recurring instances that share UID but differ by start and end"*,
*"does not merge recurring masters that reuse a UID at different slots"*.
**Honoured by.** `src/decode/identity.ts` derives `RemoteEventId` and `DeleteHandle` from the provider
`id`; `EventUid` carries `iCalUID` and is the cross-calendar mirror identity only. The series key is the
value type `{ seriesId, originalStart }`. An instance shares its master's `iCalUID`, so `uidOf` suffixes
the uid with the canonical `originalStartTime` (`uid#20260309T090000Z`) — the RFC 5545 `RECURRENCE-ID`
identity written into the uid space, deterministic across pages and runs rather than minted per listing.
**Proved by.** `google/tests/decode/series-identity.test.ts :: GOOG-O20: two occurrences sharing an iCalUID
are two identities`; conformance `CONF-O21`, `CONF-O22`.

### GOOG-I21. A delta item is a patch and never blanks the fields it omits

**Lesson.** A delta item is a change notification, not necessarily a whole event. Constructing a full
event from a reduced one overwrites the stored copy's description and location with nothing.
**Learned from.** `https://developers.google.com/workspace/calendar/api/guides/sync`;
`https://developers.google.com/workspace/calendar/api/v3/reference/events`; conformance `CONF-O38`.
**Honoured by.** Google's incremental sync returns whole `Events` resources for changed events; the one
reduced form it sends is the cancelled tombstone, which never reaches the content path — `isCancelledItem`
takes it to the `cancelled` arm first. So for this provider an omitted `summary` means an untitled event,
not an unchanged title, and `?? ""` is the correct reading rather than a fabrication. The guard against the
case the lesson names is explicit: `carriesNoOccurrence` in `src/decode/decode-event.ts` withholds any
non-cancelled item that carries neither `start`, nor `end`, nor a recurrence rule, so a resource that is
not a whole event can never be built into `EditableContent` at all.
**Not carried.** No re-read. The protocol's `ChangeListing` has no partial-content arm — `RemoteEvent`
requires a complete `EditableContent` — so a provider that genuinely sent field-level patches could not be
represented here at all, and for Google an `events.get` would return the same resource the delta already
carried at three quota units apiece.
**Proved by.** conformance `CONF-O38`; `google/tests/decode/reduced-resource.test.ts :: GOOG-O21: an item
carrying no occurrence at all is withheld, never decoded into empty fields`;
`google/tests/decode/reduced-resource.test.ts :: GOOG-O21: a title Google omits is an untitled event, and
description and location stay absent`.

### GOOG-I22. Parsing is total per item: a value or a typed reason, never a throw

**Lesson.** Every member of Google's time object is optional, so a schema-valid `start: { timeZone: "UTC" }`
with no `date` and no `dateTime` reaches the parser. Guarding on the presence of the start/end **object**
rather than on a usable **instant** threw and failed the entire calendar's ingest, permanently and
uncounted.
**Learned from.** `fetch-events.ts` (the surviving comment on `parseGoogleEventsWithDiagnostics`); commit
`fdd9ba62` *"Google's parser guarded on the presence of the start/end object rather than a usable time"*.
**Honoured by.** `decodeEvent` returns a union and never throws. One malformed item costs that item plus a
counter — never the page and never the calendar.
**Proved by.** `google/tests/decode/per-item-isolation.test.ts :: GOOG-O22: a start with a zone and no
instant is withheld and the page still lists`; conformance `CONF-O6`.

### GOOG-I23. Absent arrays are empty and a calendar needs no display name

**Lesson.** Google omits empty arrays entirely (no `items` key) and omits `summary` on some calendars.
Requiring them made a user with no readable calendars — or one unnamed calendar — fail validation and take
the whole account's connect flow down with an opaque 500.
**Learned from.** `packages/calendar/src/providers/google/source/utils/list-calendars.ts`
(`page.items ?? []`, `summary ?? id`); commit `7dcc0916`.
**Honoured by.** `src/calendars/list-calendars.ts` validates entries one at a time so an unusable entry
costs only that entry, treats an absent `items` as empty, and falls back to the calendar id for
`displayName`. An empty enumeration is a `snapshot` with zero calendars, which is not proof that everything
was deleted. `calendarList.list` is paginated to exhaustion under the page ceiling: `kind: "snapshot"` is
the one enumeration variant the protocol's `DeriveCalendarRetirements` will retire against, so it is
emitted only when no `nextPageToken` survives. A ceiling reached with a token still in hand is
`notAttempted`/`budgetExhausted`, never a truncated first page dressed as complete coverage. An
account-level failure is reported with `calendar: null` rather than against a `primary` calendar that may
not exist.
**Proved by.** `google/tests/calendars/tolerant-enumeration.test.ts :: GOOG-O23: a page with no items key
and an unnamed calendar both enumerate`; `google/tests/calendars/tolerant-enumeration.test.ts :: GOOG-O23: a
page that carries a next token is followed, never presented as a snapshot`.

### GOOG-I24. Error classification tolerates a body that is not the documented shape

**Lesson.** Google returns non-JSON, empty and truncated error bodies. Calling `response.json()` on the
error path threw `SyntaxError` and crashed the whole sync. `@googleapis/calendar` changes the surface —
errors arrive as `GaxiosError` with `response.status` and `response.data` — but the lesson is identical,
and gaxios's `errorRedactor` is on by default and scrubs parts of the payload.
**Learned from.** `packages/calendar/src/providers/google/shared/errors.ts` (`parseGoogleApiError`); commit
`db3a047a`; `https://raw.githubusercontent.com/googleapis/gaxios/main/src/common.ts` (verified 2026-08-16:
`errorRedactor?: typeof defaultErrorRedactor | false`).
**Honoured by.** `src/errors/gaxios-error.ts` is a total decoder from `unknown` to
`{ status: number | null, reasons: readonly string[], retryAfter: Instant | null }`. It reads status and
reason before anything else touches the error, so redaction cannot remove the fields classification needs.
Classification returns a typed union and never throws.
**Proved by.** `google/tests/errors/hostile-bodies.test.ts :: GOOG-O24: an empty, a non-JSON and a redacted
error body each classify without throwing`; conformance `CONF-O23`.

### GOOG-I25. Classification is `(status, reason)`, never status alone

**Lesson.** 403 is both "rate limited" and "needs reauth" depending on `error.status` and the case-insensitive
`reason` strings inside `errors[]`/`details[]` (`rateLimitExceeded`, `userRateLimitExceeded`,
`accessTokenScopeInsufficient`, `authError`, `loginRequired`). Treating every 403 as auth failure marks
healthy accounts as needing reauthentication; treating every 403 as rate limit retries a permission error
five times. Never classify by matching error message substrings.
**Learned from.** `packages/calendar/src/providers/google/shared/errors.ts` (`isAuthError`,
`isRateLimitApiError`); commit `e10d0abb` *"update errors for google to match what we get in reality"*;
`https://developers.google.com/workspace/calendar/api/guides/errors`.
**Honoured by.** `src/errors/classify.ts` maps `(status, reasons)` through an `as const` table to
`GoogleFailure`: `cursorLost | resourceGone | rateLimited | conflict | preconditionFailed | authExpired |
notFound | unsupported | transient | permanent`. Retryability is a property of the classification, not of
the status code, and every caller switches exhaustively.
**Proved by.** `google/tests/errors/classification.test.ts :: GOOG-O25: a 403 rateLimitExceeded and a 403
authError classify differently`; conformance `CONF-O46`.

### GOOG-I26. 410 and 404 mean different things on different verbs

**Lesson.** On a delete both are success — the desired end state is "gone". On a listing 410 is cursor
loss. On `channels.stop` both mean the channel is already gone and must not fail deregistration. Treating a
delete 410 as failure left events retrying forever on every sync cycle.
**Learned from.** `packages/calendar/src/providers/google/destination/provider.ts:410` (surviving comment);
`push/watch-channel.ts` (`CHANNEL_GONE_STATUSES`); commit `6b50aa27`;
`https://developers.google.com/workspace/calendar/api/guides/errors`.
**Honoured by.** Status interpretation is per-operation, expressed in each operation's own result union.
There is no shared `isSuccess(status)` helper. `classifyGoogleError` takes the `OperationName` so
`(410, listChanges)` and `(410, write)` cannot collapse.
**Proved by.** `google/tests/errors/per-verb-gone.test.ts :: GOOG-O26: a 410 on delete is alreadyAbsent and
a 410 on list is cursorLost`.

### GOOG-I27. `eventType` is an exhaustive `as const` map, not a default-to-busy

**Lesson.** Working-location events must never be mirrored — they produce junk on the user's other calendar
that they cannot delete from Keeper — and out-of-office maps to a distinct availability. A new Google
`eventType` silently becoming "busy" is how that junk appeared.
**Learned from.** `fetch-events.ts` (`resolveGoogleAvailability`, `resolveSourceEventType`);
`destination/serialize-event.ts` (`canSerializeGoogleEvent`); commits `66eeee8e`, `642eb5c8`.
**Honoured by.** `src/decode/event-type.ts` is an `as const` record with a derived union, switched with
`assertNever`, so an unrecognised `eventType` is a decode refusal with a counter rather than a silent
"busy".
**Proved by.** `google/tests/decode/event-type.test.ts :: GOOG-O27: a workingLocation event is withheld, an
outOfOffice event is mirrored`.

### GOOG-I28. A non-IANA zone identifier never reaches a canonical event

**Lesson.** Google states IANA zone ids on `start.timeZone`, but a caller-supplied zone on a write, or a
zone Google has not heard of, must not be passed through. Windows CLDR names arriving from a Microsoft-
published feed and reaching a Google write is the failure mode.
**Learned from.** `packages/calendar/src/ics/utils/normalize-timezone.ts`,
`resolve-timezone-identifier.ts`; `tests/ics/utils/outlook-windows-timezone.test.ts`; commits `ac6fa18c`,
`7c276d8e`; conformance `CONF-O43`.
**Honoured by.** `src/decode/event-time.ts` validates a zone id against `Intl.supportedValuesOf("timeZone")`
before it becomes a `ZoneId`; an unresolvable zone is `withheld` with reason `unresolvableTimeZone`. The
same validation gates `normalize()` on the write side.
**Proved by.** conformance `CONF-O43`; `google/tests/decode/zone-validation.test.ts :: GOOG-O28: a Windows
zone name on a Google event is withheld, not passed through`.

### GOOG-I29. Every await on Google has a deadline merged with the caller's signal, and the two are distinguishable

**Lesson.** Without a hard per-request abort a hung Google request pinned a worker slot and froze sync
indefinitely until a manual restart, observed in production as a sync stuck mid-percentage. The job
deadline must abort in-flight requests, not merely gate between chunks. And a user's cancel reported as a
provider timeout sends the operator hunting a Google outage that never happened.
**Learned from.** `packages/calendar/src/core/utils/fetch-with-timeout.ts`
(`buildTimeoutSignal`/`mergeAbortSignals`); commit `1b8e796d`; tests *"marks timeout failures as
transient"*, *"preserves an already-aborted signal's reason"*.
**Honoured by.** `src/client/deadline.ts` exports `mergeSignals` and `raceDeadline`. `raceDeadline` sits
**inside** `createRequestSeam.send`, so every request the adapter makes — write, `listCalendars`,
`events.get`, `events.watch`, `channels.stop` and the listing walk alike — is bounded, not only
`listChanges`; `mergeSignals` removes its listeners on settle so a long-lived caller signal does not leak a
listener per request. A permit is released when the merged signal fires as well as when the body settles,
so a call abandoned at its deadline cannot leak a permit and starve the pool. A deadline yields
`{ kind: "notAttempted", reason: "budgetExhausted" }`; a caller abort yields
`{ kind: "notAttempted", reason: "aborted" }`.
**Proved by.** conformance `CONF-L2`, `CONF-L3`, `CONF-L12`;
`google/tests/lockups/deadline.test.ts :: GOOG-L2: a transport that never resolves settles at the deadline`;
`google/tests/lockups/every-verb-deadline.test.ts :: GOOG-L2: a write against a transport that never
answers settles at the deadline`; `google/tests/lockups/every-verb-deadline.test.ts :: GOOG-L2:
listCalendars against a transport that never answers settles at the deadline`;
`google/tests/lockups/every-verb-deadline.test.ts :: GOOG-L2: registering a watch channel against a stalled
transport settles at the deadline`; `google/tests/lockups/every-verb-deadline.test.ts :: GOOG-L2: a permit
abandoned at its deadline returns to the pool`; `google/tests/lockups/every-verb-deadline.test.ts ::
GOOG-L2: a starved pool still answers once the transport recovers`;
`google/tests/lockups/abort-vs-timeout.test.ts :: GOOG-L3: a caller abort is not reported as a provider
timeout`.

### GOOG-I30. Retry has a ceiling, a capped provider delay, and an abortable sleep on `setTimeout`

**Lesson.** `withBackoff` caps attempts, caps the delay, jitters, honours a provider `Retry-After` but
clamps it to the maximum, rejects immediately if the signal is already aborted, and throws an explicit
"unreachable" error rather than returning `undefined`. A provider-supplied `Retry-After` of ten hours must
not produce a ten-hour wait. `Bun.sleep` is a native primitive `vi.useFakeTimers` cannot patch.
**Learned from.** `packages/calendar/src/core/utils/backoff.ts:43`; tests *"throws after exhausting all
retries"*, *"aborts during backoff sleep when signal is triggered"*, *"rejects immediately if the signal is
already aborted"*, *"caps a provider-supplied delay at the maximum backoff"*.
**Honoured by.** `src/client/backoff.ts` takes `RetryBudget` from `OperationContext` — `maxAttempts` and
`retryDelayCeilingMs` are the caller's, not the module's — and sleeps through the injected
`clock.sleep(ms, signal)`. The delay is jittered over `[half, full]` through the injected
`dependencies.randomFraction`, so a fleet that hits one 429 does not retry in lockstep and the randomness
is a seam a test can pin. A sleep that rejects is only an abort when the signal actually aborted; any other
rejection surfaces the provider failure it was waiting on rather than being relabelled a caller cancel. No
`Bun.sleep` anywhere in the package; a hygiene test enforces it.
**Proved by.** conformance `CONF-L1`; `google/tests/lockups/retry-ceiling.test.ts :: GOOG-L1: an operation
given three attempts reaches the transport three times`; `google/tests/hygiene/no-bun-sleep.test.ts ::
GOOG-L1: no source file references Bun.sleep`; `google/tests/lockups/backoff-jitter.test.ts :: GOOG-L3: two
workers drawing different fractions do not retry in lockstep`;
`google/tests/lockups/backoff-jitter.test.ts :: GOOG-L3: a sleep that rejects for its own reasons is a
failure, never a caller abort`.

### GOOG-I31. Quota is acquired inside the retried operation

**Lesson.** A whole-batch 429 re-sends every sub-request and Google charges per-user quota for each
attempt. Metering once per operation hid the real usage and made the limiter useless exactly when it
mattered. And a waiter blocked on capacity with no abort signal is a wedge.
**Learned from.** `packages/calendar/src/providers/google/shared/batch.ts:230-243` (surviving comment);
commit `f4b99005`; tests *"aborts while waiting for capacity"*, *"stops the timer when the acquire is
aborted mid-wait"*.
**Honoured by.** `src/client/request.ts` acquires the semaphore permit **inside** the function passed to
`withBackoff`, and `acquire` takes the merged signal. The limiter is injected, never constructed at module
scope.
**Proved by.** `google/tests/lockups/quota-inside-retry.test.ts :: GOOG-L1: three attempts take three
permits`; `google/tests/lockups/acquire-abort.test.ts :: GOOG-L10: an abort while waiting for capacity
releases the wait and arms no timer`.

### GOOG-I32. A permit or lease is released when the body throws, and when it aborts

**Lesson.** A lock released only on the happy path is this product's recurring hang. The prior art proved
both halves: *"acquires every source lock before running work"* and *"releases the lock after failures"*.
**Learned from.** `packages/calendar/src/core/source/ingest-lock.ts`;
`tests/core/source/ingest-lock.test.ts`; commit `1c5171d2`.
**Honoured by.** `src/client/semaphore.ts` releases in `finally`, the abort path releases before it
rejects, and a holder whose signal aborts releases even if its body never settles — an outside call that
ignores abort can no longer take a permit to the grave. Release is idempotent, so the two paths cannot
double-release. `src/client/single-flight.ts` deletes its map entry **only if it still owns it**.
**Proved by.** conformance `CONF-L7`, `CONF-L10`; `google/tests/lockups/lease-release.test.ts :: GOOG-L7: a
throwing body releases its permit and the next call proceeds`;
`google/tests/lockups/every-verb-deadline.test.ts :: GOOG-L2: a permit abandoned at its deadline returns to
the pool`.

### GOOG-I33. A single-flight leader's failure reaches every follower, and each follower keeps its own diagnostics

**Lesson.** A losing waiter that neither resolves nor rejects is the classic hang. The coordinator must
delete its own entry only if it still owns it, propagate the leader's failure to every follower, and not
log from inside the shared body — the body runs in whichever caller's async context created it, so
telemetry from inside lands on a foreign wide event.
**Learned from.** `packages/calendar/src/core/oauth/refresh-coordinator.ts` (identity check in `.finally`,
the surviving comment about foreign wide events); tests *"coalesces concurrent refreshes for the same
credential"*, *"charges the awaited refresh to the caller's own event"*.
**Honoured by.** `src/client/single-flight.ts` keys on the listing scope, rejects every follower with the
leader's failure, and returns diagnostics per caller rather than one shared object. The shared request runs
under the flight's **own** `AbortController`, joined callers are refcounted, and it is aborted only once
every caller has given up — so one caller's short deadline cannot cancel the request a caller with budget
is still waiting on. The abandoning caller forgets the key under an identity check as it goes, so the next
caller starts a fresh flight rather than joining an aborted one or racing a second leader.
**Proved by.** conformance `CONF-L4`, `CONF-L5`, `CONF-L9`; `google/tests/lockups/single-flight.test.ts ::
GOOG-L4: a leader that throws rejects all three followers and empties the map`;
`google/tests/lockups/single-flight.test.ts :: GOOG-L4: a caller that gives up early does not cancel the
caller that still has budget`; `google/tests/lockups/single-flight.test.ts :: GOOG-L4: the shared request is
cancelled only once every caller has given up`; `google/tests/lockups/single-flight.test.ts :: GOOG-L4: a
key abandoned by every caller is released, never left registered`.

### GOOG-I34. Coalescing keys are sorted before acquisition

**Lesson.** Unordered acquisition of two calendars by two workers deadlocks. The prior art de-duplicates
and **sorts** the calendar id list before taking advisory locks.
**Learned from.** `packages/calendar/src/core/source/ingest-lock.ts`; commit `1c5171d2`.
**Not applicable, and why.** This adapter never acquires two coalescing keys at once. `listGoogleChanges`
takes exactly one key — the request-shape fingerprint plus the resume token — holds nothing else while it
waits, and releases it before returning, so the hold-and-wait precondition for deadlock is absent and there
is no ordering decision to make. The sorting helper that once stood in for this entry was called by
nothing; keeping a sorted-key export that no acquisition site uses would prove the lesson over dead code,
so it was deleted. The two-scope concurrency case remains as the standing check that the claim stays true.
**Proved by.** conformance `CONF-L6`; `google/tests/lockups/ordered-keys.test.ts :: GOOG-L6: two callers in
opposite key orders both settle`; `google/tests/lockups/ordered-keys.test.ts :: GOOG-L6: two callers over
one key share a single request, so no second key is ever held`.

### GOOG-I35. Pagination has a page ceiling and one deadline over the whole loop

**Lesson.** `while (result.data.nextPageToken)` has neither a page ceiling nor a loop-wide deadline. A
pathological calendar, or a server that keeps returning a page token, wedges the tick. `maxResults` was
deliberately set to 250 rather than the 2500 maximum to cut payload transfer time.
**Learned from.** `fetch-events.ts:239`; `packages/calendar/src/providers/google/shared/api.ts`; commit
`24dab764`; `https://developers.google.com/workspace/calendar/api/v3/reference/events/list`.
**Honoured by.** `src/listing/paginate.ts` takes `maxPages` and the operation deadline; hitting either
returns `partial` with a `Continuation` (GOOG-I4), which is exactly RFC 6578's truncation rule.
`googleListingLimits` is an `as const` record naming `maxResults: 250` and `maxPages`. A budget spent
mid-walk hands back the pages already read as `truncated` with the page token in hand, so a slow calendar
makes forward progress across runs; `notAttempted` is reserved for a budget spent before the first page,
where there is nothing to continue from.
**Proved by.** `google/tests/lockups/page-ceiling.test.ts :: GOOG-L2: a server that always returns a page
token stops at the ceiling with a continuation`; `google/tests/lockups/page-ceiling.test.ts :: GOOG-L2: a
loop that runs out of budget mid-walk hands back the pages it read, not nothing`;
`google/tests/lockups/page-ceiling.test.ts :: GOOG-L2: a budget spent before the first page is notAttempted,
never a truncation of nothing`.

### GOOG-I36. No timer survives a completed operation

**Lesson.** An armed timer after the answer is a leaked handle that keeps a process alive and, in a fake-
timer test, silently fires into the next case.
**Learned from.** Conformance `CONF-L8`.
**Honoured by.** `raceDeadline` clears its timer in `finally`; `backoff` clears its sleep timer on both
settlement paths.
**Proved by.** conformance `CONF-L8`.

### GOOG-I37. An abort before the first request is `notAttempted` with zero transport calls

**Lesson.** A run aborted before it began is neither a success nor a failure of the provider, and it must
not spend a request proving that.
**Learned from.** Conformance `CONF-L12`; ledger entry 20 of the sync-protocol section.
**Honoured by.** `src/client/request.ts` checks `signal.aborted` before reaching the transport and returns
`{ kind: "notAttempted", reason: "aborted" }`.
**Proved by.** conformance `CONF-L12`.

### GOOG-I38. The SDK's defaults are themselves the lockup, and are switched off explicitly

**Lesson.** `googleapis-common` sets `options.retry = options.retry === undefined ? true : options.retry`,
so gaxios retries are ON by default — and gaxios's default `httpMethodsToRetry` is
`['GET','PUT','HEAD','OPTIONS','DELETE']`, which silently retries `events.update` (PUT) and
`events.delete`, both destructive. gaxios's `timeout` is documented as "No timeout by default", so a hung
request wedges forever. gaxios also has a known bug where cancellation triggers a retry
(googleapis/gaxios#120).
**Learned from.** `https://raw.githubusercontent.com/googleapis/nodejs-googleapis-common/main/src/apirequest.ts`
and `https://raw.githubusercontent.com/googleapis/gaxios/main/src/common.ts`, both verified 2026-08-16;
`https://github.com/googleapis/gaxios/issues/120`.
**Honoured by.** `src/client/calendar-client.ts` constructs the client once with
`retryConfig: { retry: 0 }`, an explicit `timeout`, and an injected `fetchImplementation`. Retry, deadline
and classification are ours (GOOG-I29, GOOG-I30, GOOG-I25). A hygiene test asserts the constructed client
carries `retry: 0`, so a dependency bump cannot quietly restore the destructive default.
**Proved by.** `google/tests/hygiene/sdk-defaults.test.ts :: GOOG-L1: the constructed client disables
gaxios retries and sets a timeout`.

### GOOG-I39. An unconditional update or delete is not expressible

**Lesson.** The existing Google destination writes carry no `If-Match` anywhere — grep for `If-Match|etag`
across `providers/google/destination` returns nothing — so a concurrent edit by the user is silently
clobbered. Google Calendar is the one Workspace API that fully documents optimistic concurrency:
`events.update` and `events.patch` accept `If-Match` and answer 412 when the etag is stale. A 412 must be
returned, never retried blind.
**Learned from.** grep over `packages/calendar/src/providers/google/destination/{provider,sync}.ts` (no
match); `https://developers.google.com/workspace/calendar/api/guides/version-resources`;
`https://developers.google.com/workspace/calendar/api/guides/errors` (412: *"re-fetch entity and reapply
changes"*).
**Honoured by.** The protocol's `update`, `delete` and `retire` intents carry a non-optional
`precondition: ObservedPrecondition`, so an unconditional write cannot be constructed.
`src/write/precondition.ts` renders `matchesVersion` as `If-Match: <etag>`; a 412 becomes
`{ kind: "conflict", remote, observed }` carrying the current version. Combined with GOOG-I38 this also
closes the retry-clobber path: a retried conditional PUT 412s rather than overwriting.
**Proved by.** conformance `CONF-O14`, `CONF-O39`, `CONF-O44`;
`google/tests/writes/precondition-required.test-d.ts :: GOOG-O39: an update without a precondition does not
type-check`; `google/tests/writes/stale-precondition.test.ts :: GOOG-O39: a spent precondition is a
conflict, not a second write`.

### GOOG-I40. A replayed create is a no-op: deterministic id, and 409 is success

**Lesson.** Client-supplied event ids are Google's documented idempotency mechanism — they "prevent
duplicate event creation if the operation fails at some point after it is successfully executed". A 409
"The requested identifier already exists" on a replay is the **success** signal. Google's error guide
suggests generating a new id on 409, which is a duplicate-manufacturing machine. The old
lookup→delete→re-insert conflict path left two permanently-stuck classes: tombstoned UIDs that 409 forever
while `events.list` no longer returns them, and already-deleted events whose conflict delete 410s.
**Learned from.** `https://developers.google.com/workspace/calendar/api/v3/reference/events#id`;
`https://developers.google.com/workspace/calendar/api/guides/create-events`;
`packages/calendar/src/core/events/identity.ts`; commits `6b50aa27`, `2abd56b3`, `05c2e670` *"deadlock
caused by conflicting mappings"*.
**Honoured by.** `src/write/event-id.ts` derives the Google `id` deterministically from
`(idempotencyKey, destination calendar id)` and encodes it as base32hex — lowercase `a`–`v` and `0`–`9`,
length-checked at the type boundary against Google's 5–1024 rule. Omitting the calendar id would make one
source event collide across two destination calendars on one account, so it is part of the input.
`classifyGoogleError` maps 409/`duplicate` to `alreadyExists`, which re-reads the existing event and
returns its `RemoteRef`.
**Proved by.** conformance `CONF-O14`, `CONF-O15`; `google/tests/writes/idempotent-create.test.ts ::
GOOG-O14: the same create issued twice leaves one object`.

### GOOG-I41. Provenance lives in `extendedProperties.private` **and** in the deterministic id

**Lesson.** Echo suppression by `iCalUID` suffix fails on exactly the items where it matters most: a
cancelled exception is guaranteed to carry only `id`, `recurringEventId` and `originalStartTime`, and the
prior art dropped any event with no `iCalUID` entirely. Self-authored skips must also be counted
**separately** from unrepresentable ones — folding them together left the "cannot parse" counter
permanently non-zero on every mirrored calendar and made real breakage invisible.
**Learned from.** `packages/calendar/src/core/events/identity.ts`; `fetch-events.ts:367-374`
(`selfAuthoredCount`); commit `fdd9ba62`;
`https://developers.google.com/workspace/calendar/api/v3/reference/events`.
**Honoured by.** `src/decode/provenance.ts` checks both channels: `extendedProperties.private`, which is
scoped to this calendar's copy and not shared with attendees, and the deterministic id from GOOG-I40, which
is the one signal present on a bare tombstone. Both channels are live in the listing path:
`src/write/minted-ids.ts` is a bounded, capacity-capped memory of the ids `createEvent` minted, held on the
provider instance and threaded through `FeedInputs` into `decodeProvenance` — it is not the empty set the
first cut passed. Cancelled items are run through provenance **before** they become removals, so our own
tombstone is counted as self-authored rather than handed back as a foreign deletion. An item that carries
no stamp and could not carry one — a cancelled tombstone with no `extendedProperties` at all — is
`indeterminate`, never asserted foreign. `capabilities.provenanceChannel` is `"extendedProperty"`.
`diagnostics.selfAuthored` is a separate `BoundedSample` from `diagnostics.unrepresentable`.
**Proved by.** conformance `CONF-O16`, `CONF-O17`, `CONF-O30`;
`google/tests/provenance/tombstone-echo.test.ts :: GOOG-O16: a cancelled exception carrying only an id is
still recognised as ours`; `google/tests/provenance/tombstone-echo.test.ts :: GOOG-O16: an event we wrote
lists back as ours through the adapter, not only in the decoder`;
`google/tests/provenance/tombstone-echo.test.ts :: GOOG-O16: our own tombstone is counted as self-authored,
never handed back as a removal`; `google/tests/provenance/tombstone-echo.test.ts :: GOOG-O16: a tombstone
that can carry no stamp at all is indeterminate, never asserted foreign`;
`google/tests/writes/minted-ids.test.ts :: GOOG-O40: the memory never grows past its capacity`.

### GOOG-I42. The echo verdict is three-state and honest

**Lesson.** "Did our write land as we sent it" has three answers, and an adapter that cannot observe its
own write must say so rather than claim a match.
**Learned from.** Sync-protocol ledger entry 8; conformance `CONF-O18`.
**Honoured by.** Google returns the created resource body, so `capabilities.echoesWrites` is `true` and
`src/write/echo.ts` compares the returned body's fingerprint against the submitted one, yielding
`matched` or `diverged` with a bounded field sample. `notObserved` is reachable only if the body is absent.
**Proved by.** conformance `CONF-O18`.

### GOOG-I43. Degenerate ranges are normalised at one seam, before the mapping and the fingerprint

**Lesson.** Google rejects any non-positive span with 400 "The specified time range is empty.", yet a timed
VEVENT with no DTEND ends at its DTSTART per RFC 5545 §3.6.1 — so a zero-duration event is legal input, not
corruption. Left unhandled the push fails, no mapping is recorded, and the same add is recomputed every
run: one calendar failed roughly fifty times an hour. The fix must land **before** the mapping and content
hash are computed, not inside the serializer, so the mapping, the hash and the pushed resource all agree on
one range.
**Learned from.** `packages/calendar/src/providers/google/destination/normalize-event.ts` (surviving
comment); `core/events/time-range.ts` (`resolveRepresentableTimeRange`); commit `b057d2e0`
*fix(calendar): mirror zero-duration events Google cannot represent (#616)*.
**Honoured by.** The prior art's answer is followed rather than inverted: the **source** side keeps the
range the feed states — `src/decode/event-time.ts` decodes a zero-duration span as stated and refuses only
an inverted one, and `withinGoogleWindow` already admits a degenerate range by the instant it names — and
the **destination** side widens once, at the one shaping seam, to `POINT_IN_TIME_DURATION_MS` (one minute).
`capabilities.representableRange` therefore declares `zeroDuration: "accept"` with
`minimumSpanSeconds: 60`, so the widening is announced rather than silent, and `invertedRange: "reject"`
stays a typed `{ kind: "unrepresentable", constraint: "invertedRange" }`. Widening in `normalize()` means
the mapping, the fingerprint and the pushed resource all agree on the widened range, so the second run
reads back a match instead of rewriting — the fifty-failures-an-hour loop the commit fixed. Shaping is a
fixed point: shaping twice equals shaping once.
**Proved by.** conformance `CONF-O28`, `CONF-O29`; `google/tests/writes/normalize-fixed-point.test.ts ::
GOOG-O28: normalising twice equals normalising once`; `google/tests/writes/normalize-fixed-point.test.ts ::
GOOG-O28: a zero-duration range is widened once, to the span the capability declares`.

### GOOG-I44. All-day ranges are snapped onto the UTC day grid and never silently converted

**Lesson.** Google writes all-day as a pair of DATEs and reads them back as UTC midnights, so a range not
already on day boundaries came back narrower than written, the mirror was judged changed, and every event
was deleted and re-created on every run — on Google, Outlook and CalDAV alike.
**Learned from.** Commit `b057d2e0` *"snap an all-day range onto the UTC days it touches"*;
`destination/serialize-event.ts` (`formatDateOnly`); tests *"anchors a zone ahead of/behind UTC on the UTC
midnight of its local calendar day"*, *"does not treat non-midnight 24-hour timed events as all-day"*.
**Honoured by.** `capabilities.allDay` is `"dateOnly"` and `representableRange.allDayGrid` is `"utcDay"`.
No snap is performed, and none is needed: the protocol's all-day arm is a `CalendarDate` pair, so an
off-grid all-day range is unrepresentable by construction — the type does what the prior art's snap did.
The one shaping `src/write/normalize.ts` does perform on that arm is the degenerate widening of GOOG-I43,
to the next UTC day. `src/decode/event-time.ts` decodes a `date` pair back to `{ kind: "allDay" }` and a
`dateTime` pair to `{ kind: "timed" }`, never collapsing the two.
**Proved by.** conformance `CONF-O45`, `CONF-O9`, `CONF-O20`;
`google/tests/writes/all-day-roundtrip.test.ts :: GOOG-O45: writing, reading back and diffing an all-day
event twice produces zero operations`.

### GOOG-I45. A provider-owned content region is projected exactly once

**Lesson.** Google owns the region of the description between its conference delimiters and deletes its
contents on write, because a mirrored copy carries no conference. Stripping just the two delimiter markers
— anchored on the marker, not the line — hands the meeting details over as ordinary prose Google keeps.
Related: Google stores a description's markup as sent, and running a render over its own output ate an
author's escaped `&lt;timeout&gt;30&lt;/timeout&gt;`.
**Learned from.** `packages/calendar/src/providers/google/destination/conference-block.ts` (surviving
comment); commit `58384b13`.
**Honoured by.** The projection lives in `src/write/normalize.ts`, runs exactly once at that named seam,
and `src/write/serialize.ts` writes what it is handed. The fixed-point test of GOOG-I43 covers it.
**Proved by.** `google/tests/writes/conference-block.test.ts :: GOOG-O20: projecting a description twice
equals projecting it once and preserves escaped markup`;
`google/tests/writes/conference-block.test.ts :: GOOG-O20: the delimiters go and the details they fenced
are kept as ordinary prose`; `google/tests/writes/conference-block.test.ts :: GOOG-O20: a marker wrapped in
markup is still the anchor, not the line it sits on`.

### GOOG-I46. A half-completed replace leaves a recoverable state

**Lesson.** A delete followed by a create where the create fails must not destroy the copy that blocked it,
and the next run must be able to finish the job.
**Learned from.** Conformance `CONF-O25`; commit `05c2e670` *"deadlock caused by conflicting mappings"*.
**Honoured by.** Each half is an independent conditional write with its own precondition and its own typed
outcome. The adapter never issues an unconditional recreate to clear a conflict.
**Proved by.** conformance `CONF-O25`.

### GOOG-I47. Moving an occurrence is one conditional update, never a delete and an add

**Lesson.** Expressing a move as delete-then-add double-books the occurrence when the second half fails and
loses the attendee state Google holds against the original resource.
**Learned from.** Commit `71ac9ee1`; conformance `CONF-O36`.
**Honoured by.** `src/write/update.ts` issues a single `events.patch` with `If-Match`. The precondition is
the adapter's only guard: choosing a target it is entitled to write is the caller's obligation, and the
adapter does not re-derive provenance before patching — an unconditional update is not expressible, so a
mistargeted write costs a typed `conflict`, not a silent overwrite. The patch body is built by
`patchBodyOf`, not by the create serializer: it asserts no `status`, so a patch cannot resurrect a
cancelled event, and it sends an explicit empty `recurrence` when the new content is a single occurrence,
because Google's documented patch semantics leave an omitted field unchanged and overwrite an array field
that is present. Reusing the create body left the old `RRULE` in place and produced an event that was
neither the old series nor the new single, diverging on every retry so it could never converge.
**Proved by.** conformance `CONF-O36`; `google/tests/writes/patch-clears-fields.test.ts :: GOOG-O47:
demoting a series to a single occurrence clears the rule Google would otherwise keep`;
`google/tests/writes/patch-clears-fields.test.ts :: GOOG-O47: the demotion echoes back as matched, so a
retry can converge`; `google/tests/writes/patch-clears-fields.test.ts :: GOOG-O47: a patch never asserts a
status, so it cannot resurrect a cancelled event`.

### GOOG-I48. The fingerprint is canonical, injected, and identity-free

**Lesson.** Change detection must survive key order, `Date`-vs-string and `undefined`-vs-`null`, or
re-ingesting the same input twice is work. And a fingerprint that includes the provider id changes when
nothing the user can see changed.
**Learned from.** Sync-protocol ledger entries 29 and 30; `core/events/content-hash.ts`.
**Honoured by.** `src/fingerprint.ts` canonicalises the `FingerprintContract.comparableFields` of
`EditableContent` with RFC 8785 key ordering and feeds the injected `hash`. The hash function is a
constructor argument, never imported (GOOG-I67).
**Proved by.** conformance `CONF-O21`, `CONF-O9`, `CONF-O20`;
`google/tests/fingerprint/permutation.test.ts :: GOOG-O21: two key orders of one content produce one
fingerprint`.

### GOOG-I49. Every discard is returned as data, split by reason, bounded beside an exact total

**Lesson.** Every counter the prior art added exists because something vanished invisibly. The cron job
originally collected the ingest wide event and never read it, so production had no record of what was
stored or discarded. Counters must be split by reason (`outsideSyncWindow`, `unrepresentable`,
`selfAuthored`, `withheld`), must be stable across repeated runs, and identifier lists must be a capped
sample beside an uncapped count.
**Learned from.** Commit `fdd9ba62` *fix(ingest): make dropped source events visible on the wide event
(#634)*; `packages/calendar/tests/ics/utils/ics-*-telemetry.test.ts`; user memory *wide logging*.
**Honoured by.** `ListingDiagnostics` rides the listing result as data. The adapter imports no logger and
performs no module-level side effect, which satisfies both the dependency-injection rule and the wide-
logging convention: the caller decides what to emit.
**Proved by.** conformance `CONF-O30`, `CONF-O31`, `CONF-O32`, `CONF-O19`.

### GOOG-I50. No event content ever appears in the loggable half of a listing

**Lesson.** Diagnostics get logged. A title or a description in a counter's sample is a privacy incident
with no upside.
**Learned from.** Conformance `CONF-O19`; sync-protocol ledger entry 22.
**Honoured by.** `BoundedSample.sample` carries identifiers only, and `src/listing/diagnostics.ts` builds
samples exclusively from `EventUid` and `RemoteEventId` values.
**Proved by.** conformance `CONF-O19`, `CONF-O23`.

### GOOG-I68. A watch channel is recreated with a fresh id, and the server's expiration is authoritative

**Lesson.** Google caps a channel at seven days and offers no renew verb, so "renewal" is
register-new-then-stop-old. Extending an existing channel is not expressible, and trusting our own
requested TTL rather than the `expiration` the server returned leaves a channel we believe is live and is
not. Expiries must be staggered so a fleet does not re-register in one minute.
**Learned from.** `packages/calendar/src/providers/google/push/watch-channel.ts`; commit `6b50aa27`;
`https://developers.google.com/workspace/calendar/api/guides/push`.
**Honoured by.** `src/push/profile.ts` is an `as const` record naming the seven-day maximum, the renewal
lead and the stagger window, with `renewal: "recreate"`, and `renewalInstantOf` turns them into the actual
instant to renew at: the server's expiration less the lead, plus a per-calendar offset derived from the
injected hash of the calendar id, so a fleet spreads deterministically instead of re-registering in one
minute (the `getDeterministicRefreshOffset` lesson of GOOG-I6). It never lands after the expiry it is
protecting. `src/push/watch.ts` registers the replacement before stopping the old channel, treats a channel
response with no `resourceId` as a failure rather than defaulting it to a value `channels.stop` could never
target, and returns the stop outcome beside the new channel so a superseded channel that could not be
closed is reported rather than swallowed. `stopWatchChannel` treats 404 and 410 as `alreadyGone`
(GOOG-I26).
**Proved by.** `google/tests/push/watch-lifecycle.test.ts :: GOOG-P3: a renewal registers a new channel
before it stops the old one`; `google/tests/push/watch-lifecycle.test.ts :: GOOG-P3: the server's
expiration is the one that is stored`; `google/tests/push/watch-lifecycle.test.ts :: GOOG-P3: a renewal
whose stop failed reports the channel it could not close`; `google/tests/push/watch-lifecycle.test.ts ::
GOOG-P3: renewal instants are staggered per calendar and never land after expiry`;
`google/tests/errors/per-verb-gone.test.ts :: GOOG-O26: a 410 on channels.stop leaves the channel already
gone, never a failure`.

### GOOG-I69. A push notification is a claim, not a fact, and the first one is a handshake

**Lesson.** Google's push delivery is header-only, lossy and unordered, and the very first delivery on a
new channel is a `sync` handshake that carries no change at all. Treating it as a change triggers an
ingest per registration; treating any notification as coverage lets a lost delivery become a permanent
hole. The decoder is internet-facing, so it must be total over arbitrary headers.
**Learned from.** `packages/calendar/src/providers/google/destination/provider.ts` (`buildPushRequest`);
`https://developers.google.com/workspace/calendar/api/guides/push`.
**Honoured by.** `src/push/receiver.ts` exports `decodePushSignal(inputs) -> PushSignal`, a total function
whose `handshake` arm is a no-op and whose `changed` arm carries identifiers only — never events, so a
notification can never be mistaken for coverage. Verification is inside the decoder rather than beside it:
it takes the channel lookup and the digest, and refuses a delivery for an unregistered channel
(`unknownChannel`) or one whose `X-Goog-Channel-Token` does not match the stored hash (`badToken`), so a
`changed` signal is not constructible without a verified channel. Every member of `PushRejection` is
reachable. A polling floor exists regardless of push.
**Proved by.** `google/tests/push/receiver.test.ts :: GOOG-P1: the first delivery is a handshake and never
triggers an ingest`; `google/tests/push/receiver.test.ts :: GOOG-P1: headers from the open internet decode
rather than throw`; `google/tests/push/receiver.test.ts :: GOOG-P1: a notification carries no events, so it
can never be coverage`; `google/tests/push/receiver.test.ts :: GOOG-P1: a changed signal is unconstructible
without a token the channel recognises`; `google/tests/push/receiver.test.ts :: GOOG-P1: a notification for
a channel nobody registered is refused before its state is read`.

### GOOG-I70. The channel token is verified in constant time against a stored hash

**Lesson.** The callback URL is public. The channel token is the only thing distinguishing a real Google
delivery from anyone else's POST, and a token compared with `===` against a stored plaintext copy leaks
both by timing and by database read.
**Learned from.** `https://developers.google.com/workspace/calendar/api/guides/push` (channel token);
user memory *fail loud on internal data*.
**Honoured by.** `src/push/secret.ts` stores only a SHA-256 hash and compares in constant time.
**Proved by.** `google/tests/push/secret.test.ts :: GOOG-P2: the presented token is compared against the
stored hash, never stored in the clear`; `google/tests/push/secret.test.ts :: GOOG-P2: a token that is
wrong in its first byte is refused`.

### GOOG-I71. The adapter owns no storage and expresses no type assertion

**Lesson.** Two of this repo's recurring failure modes are remote I/O inside a database transaction and a
`as SomeType` that quietly turned an absent field into a present one. An adapter that cannot reach a
database cannot hold a transaction open across a Google call, and a package with no assertions cannot lie
about what the SDK returned.
**Learned from.** `packages/calendar/src/core/sync-engine/ingest.ts` (remote I/O inside the transaction);
`fetch-events.ts` (the `start`/`end` guard that assumed a usable instant); commit `fdd9ba62`.
**Honoured by.** No module imports `@keeper.sh/database` and no module contains `as X`, `any` or
`@ts-ignore`; the narrowing happens once, in `src/decode/decode-event.ts`, through a discriminated union.
**Proved by.** `google/tests/hygiene/no-database.test.ts :: GOOG-H1: no module imports the database
package`; `google/tests/hygiene/no-database.test.ts :: GOOG-H1: no module reaches for a type assertion`;
`google/tests/hygiene/no-database.test.ts :: GOOG-H1: the contract is assembled from injected dependencies
alone`.

---

## Not applicable to sync-google

### GOOG-I51. Windows/CLDR timezone mapping — NOT APPLICABLE

**Lesson.** Windows identifiers ("Pacific Standard Time", "AUS Eastern Standard Time") arrive from
Microsoft-published feeds and must be mapped to IANA via the full CLDR table before zoning; partial
hand-rolled maps failed on the long tail.
**Learned from.** `packages/calendar/src/ics/utils/normalize-timezone.ts`;
`tests/ics/utils/outlook-windows-timezone.test.ts`; commits `ac6fa18c`, `7c276d8e`.
**Why not applicable.** Google Calendar states IANA zone ids on `start.timeZone`, so no Windows mapping is
needed on this path, and `@keeper.sh/sync-ical` already owns the CLDR table for the feeds that need it.
**What survives.** The validation half does apply and is adopted as GOOG-I28: a caller-supplied zone on a
write is validated as IANA rather than passed through.

### GOOG-I52. VTIMEZONE synthesis and observance projection — NOT APPLICABLE

**Lesson.** Resolving a wall time against projected VTIMEZONE observances put times in the hours before a
transition on the wrong side of it, because RRULE expansion of an observance drops its time-of-day.
**Learned from.** Commit `b057d2e0`; `packages/calendar/src/ics/utils/resolve-zoned-instants.ts`;
`tests/ics/utils/wall-time-*.test.ts`.
**Why not applicable.** Google's API is instant-based: `dateTime` is RFC 3339 with an offset, and there is
no VTIMEZONE to project. This package parses no iCalendar text at all; that layer is
`@keeper.sh/sync-ical`.

### GOOG-I53. Fall-back fold ambiguity — NOT APPLICABLE in form, adopted in rule

**Lesson.** A wall time in a fall-back fold names two instants and no zoned representation can disambiguate
them, so an instant in the second pass must be written in UTC. Keeper reads its own writes back, so the
error made a mirrored event near a DST boundary look moved and be deleted and re-created on every run,
forever.
**Learned from.** Commit `b057d2e0`; `packages/calendar/tests/ics/utils/timezone-instant.test.ts`.
**Why not applicable in form.** The adapter never resolves a wall time: it receives and sends instants.
**What survives.** The rule is restated so it is not lost: whenever a wall time plus a zone would be
ambiguous, `src/write/serialize.ts` sends the instant in UTC and states `timeZone` only as the display zone
Google should render in.

### GOOG-I54. All-day series re-anchoring and EXDATE/RECURRENCE-ID re-mapping — DEFERRED, recorded so it is not lost

**Lesson.** A DATE-valued series is floating per RFC 5545 §3.3.10, and Google states the calendar timezone
beside it. Expanding such a series in the master's stated zone moved every occurrence after a DST
transition off UTC midnight, and the whole-day snap then published it as a two-day span over a day its
predecessor already held. Re-anchoring a series onto UTC midnight must also re-map its EXDATEs, its
overrides' RECURRENCE-IDs and the rule's UNTIL — or a cancelled day comes back, a moved day double-books,
and the last day is trimmed.
**Learned from.** Commit `b057d2e0` *"expand an all-day series on the dates it names"*, *"carry recurrence
properties through re-anchoring"*; `tests/ics/utils/interpret-full-day-recurrence.test.ts`.
**Why deferred.** With `singleEvents: false` (GOOG-I19) this package never expands a recurrence rule. The
`RecurrencePayload` passes through opaque with `dialect: "rfc5545"`, and expansion belongs to whoever
already owns it. The rule is restated in full here so that adding expansion later cannot lose it: **any
re-anchoring must carry EXDATE, RECURRENCE-ID and UNTIL through the same transform as DTSTART.**

### GOOG-I55. Remote I/O outside database transactions — NOT APPLICABLE

**Lesson.** Remote I/O must stay outside database transactions, and a failed remote fetch must not wipe
existing events.
**Learned from.** Commits `0184ea19`, `1c5171d2` *"keep remote I/O outside database transactions"*.
**Why not applicable.** This adapter owns no database and opens no transactions. It returns listings and
write results; the persistence decision belongs to the caller. Recorded so a reviewer can confirm the
boundary was deliberate: the adapter never accepts a database handle as a dependency, and a hygiene test
asserts no `@keeper.sh/database` import.

### GOOG-I56. Postgres advisory locks — NOT APPLICABLE in mechanism, adopted in shape

**Lesson.** Ingest locks are advisory xact locks over a de-duplicated, sorted calendar id list, released by
transaction end whether the body returns or throws, with `statement_timeout` and
`idle_in_transaction_session_timeout` set so a wedged body cannot pin a connection.
**Learned from.** `packages/calendar/src/core/source/ingest-lock.ts`; commit `1c5171d2`.
**Why not applicable in mechanism.** No database, so no advisory locks.
**What survives.** The three properties are adopted in-process as GOOG-I32 and GOOG-I34: sorted
acquisition, release on throw, and a ceiling independent of the happy path.

### GOOG-I57. The batch endpoint and its chunk size — NOT APPLICABLE to v1

**Lesson.** Batch chunk size is 50, Google's documented ceiling; destination and cron ingestion share one
quota key because Google's quota is per user however it is spent.
**Learned from.** `packages/calendar/src/providers/google/shared/batch.ts`; commits `24dab764`, `f4b99005`.
**Why not applicable.** This adapter issues one request per operation behind an injected semaphore rather
than Google's multipart batch endpoint, which Google has deprecated for new use and which makes per-sub-
request error classification (GOOG-I25) materially harder. `capabilities.quotaScope` is `"perUser"`, so the
shared-quota lesson is carried by the injected limiter rather than by a batch module.

### GOOG-I58. `events.import` upsert-by-iCalUID — DELIBERATELY NOT RELIED UPON

**Lesson.** The prior art used `events.import` with a deterministic `iCalUID` for idempotency, and commit
`6b50aa27` explicitly flagged its upsert behaviour — especially resurrecting tombstoned UIDs — as
undocumented and unverified.
**Learned from.** `packages/calendar/src/providers/google/destination/provider.ts` (`buildPushRequest` and
its surviving comment); commit `6b50aa27`.
**Why not applicable.** `id` and `iCalUID` are mutually exclusive at creation, `events.import` carries
organizer-copy semantics we do not want, and the upsert behaviour is undocumented. The create path uses a
client-supplied deterministic `id` instead (GOOG-I40), which **is** documented as the idempotency
mechanism. Recorded so the reviewer can see the prior art's approach was rejected on evidence, not
overlooked.

---

## Dependencies taken and rejected

### GOOG-I59. Taken: `@googleapis/calendar@16.0.0`

The official generated client, scoped to one API rather than the umbrella `googleapis` package. It tracks
token refresh, pagination and retry semantics as the API changes, which a hand-rolled fetch wrapper does
not. Zero dependencies is explicitly **not** a goal for this package. Its own dependency is
`googleapis-common@^8`. Constructed once, with `retryConfig: { retry: 0 }`, an explicit `timeout` and an
injected `fetchImplementation` (GOOG-I38).

### GOOG-I60. Taken: `@keeper.sh/sync-protocol` (workspace)

The contract. Its types are imported, never redefined.

### GOOG-I61. Taken (dev): `@keeper.sh/sync-conformance` (workspace)

The acceptance criterion, wired before the adapter body is written.

### GOOG-I62. Rejected: the umbrella `googleapis` package

Same generated client, but pulls in every Google service. `@googleapis/calendar` is the scoped
distribution of exactly the same code.

### GOOG-I63. Rejected: a hand-rolled `fetch` wrapper over the REST API

Explicitly out of scope: the SDK's value is that it tracks the API's transport semantics over time. The
transport is injected (`fetchImplementation`), which gives hermetic tests without the maintenance burden of
owning the client.

### GOOG-I64. Rejected: `zod` / `arktype` re-validation of SDK responses

`@keeper.sh/data-schemas` carries `googleEventListSchema` for the hand-rolled path, but the SDK already
gives the shape. A second parse only adds a place for the two definitions to drift. The narrowing that
matters happens once, in `src/decode/decode-event.ts`, where `Schema$Event`'s `?: T | null` fields are
narrowed into a discriminated union — and the no-type-assertions rule makes that narrowing mandatory rather
than optional.

### GOOG-I65. Rejected: `ical.js`, `ts-ics`, `rrule`, `tsdav`, `node-ical`

This package talks JSON to Google and parses no iCalendar. `RecurrencePayload.value` passes through as an
opaque RFC 5545 string. Expansion and iCalendar text belong to `@keeper.sh/sync-ical`; CalDAV is a
different protocol.

### GOOG-I66. Rejected: `temporal-polyfill` / `@js-temporal/polyfill`

Temporal reached Stage 4 in March 2026 and ships unflagged in Node 26 and Chrome 144, but JavaScriptCore —
Bun's engine — has not shipped it (`bun -e 'console.log(typeof Temporal)'` prints `undefined` on the
installed Bun). A ~200KB polyfill in the hot path of every event decode buys nothing for a package whose
only time work is RFC 3339 and IANA zone names. `Date` plus `Intl` is enough. The migration cost stays
small because the domain time type is the protocol's `EventTime` discriminated union.

### GOOG-I67. Bun, vitest, and the injected hash

The test script is `TZ=UTC bun x --bun vitest run`, never bare `bun test` — the wrong runner produces bogus
`vi.hoisted is not a function` errors. Every delay in the package is `setTimeout`-based through the
injected clock, because `Bun.sleep` is a native primitive `vi.useFakeTimers` cannot patch; that lesson cost
this team real CI time. `Bun.CryptoHasher` is the default hash, but it arrives as a constructor argument so
no module imports a dependency it uses — `verifyChannelToken` takes the digest as a parameter like every
other hashing site in the package, and no `src/` module reaches for the ambient `Bun` global.

---

## The test id scheme

`GOOG-O*` is the overwrite family and `GOOG-L*` is the lockup family, mirroring the conformance suite's own
`CONF-O*`/`CONF-L*` split. Each id appears verbatim at the start of the test name that proves it and in the
**Proved by** line of the entry it enforces, so `google/tests/hygiene/ledger-citations.test.ts` can walk
this section against the suite mechanically, exactly as `conformance/tests/hygiene/ledger-citations.test.ts`
does for its own.

The conformance run itself is one file, `google/tests/conformance.test.ts`, which calls
`runConformance({ describe, it }, ...)`. Its case titles carry the `CONF-` ids unchanged; entries above cite
those ids directly where the suite already proves the property, and add a `GOOG-` test only where the
adapter has behaviour the suite cannot see — id encoding, header decoding, error classification, SDK
defaults and the Google-specific shapes of the listing pipeline.

## Module map

```
src/index.ts                        the public surface and nothing else
src/capabilities.ts                 googleCapabilities: the as const Capabilities<"google">
src/contract.ts                     createGoogleContract -> ProviderContract<"google">
src/provider.ts                     createGoogleProvider -> CalendarProvider<"google">
src/dependencies.ts                 GoogleDependencies: client, clock, gate, hash, installation, limits
src/limits.ts                       googleLimits as const: maxResults, maxPages, coverage ceiling
src/fingerprint.ts                  RFC 8785 canonical encoding fed to the injected hash
src/canonical.ts                    the sorted-key encoder every fingerprint and key is built from
src/internals.ts                    assembles semaphore, seam, single flight and cursor frontier once
src/conformance-obligations.ts      the seven ConformanceObligation implementations

src/client/calendar-client.ts       builds calendar_v3.Calendar: retry 0, explicit timeout, injected fetch
src/client/request.ts               the one seam: gate -> permit -> deadline -> retry -> classify
src/client/deadline.ts              mergeSignals, raceDeadline — the only place an await gets a ceiling
src/client/backoff.ts               bounded, abortable retry over the injected clock.sleep (GOOG-I77)
src/client/semaphore.ts             permits, released on return, on throw and on abort
src/client/single-flight.ts         coalescing by listing scope; own-entry release; failure fan-out

src/errors/gaxios-error.ts          total decoder from unknown to { status, reasons, retryAfter }
src/errors/classify.ts              (status, reasons, operation) -> GoogleFailure, an as const union
src/errors/gate-failure.ts          a failure the injected gate carried, read before classification
src/errors/to-provider-failure.ts   GoogleFailure -> ProviderFailure, switched exhaustively

src/cursor/cursor.ts                mint and parse the owned opaque cursor; cursorVersion
src/cursor/fingerprint.ts           the request-shape fingerprint the cursor is bound to

src/listing/list-changes.ts         the orchestration and the one producer of cursorLost
src/listing/build-feed.ts           collapsed items -> events, removals, withheld, self-authored
src/listing/request-shape.ts        as const parameter records per listing mode; singleEvents false
src/listing/paginate.ts             bounded pagination: page ceiling, loop deadline, PageWalk union
src/listing/collapse-revisions.ts   same id across pages; newest updated wins; unbuildable withholds
src/listing/assemble-series.ts      master and RECURRENCE-ID overrides, order-independent
src/listing/coverage.ts             provenCoverage — clamped, never the requested window
src/listing/diagnostics.ts          bounded samples beside exact totals; identifiers only

src/decode/decode-event.ts          Schema$Event -> cancelled | patch | undecodable
src/decode/event-time.ts            start/end -> EventTime; allDay and timed never collapse
src/decode/recurrence.ts            opaque RRULE/EXDATE passthrough and the RecurrenceAnchor
src/decode/identity.ts              RemoteEventId, DeleteHandle, EventUid, RemoteVersion from etag
src/decode/provenance.ts            extendedProperties.private and the deterministic id
src/decode/event-type.ts            Google eventType as const map, exhaustive
src/decode/cancellation.ts          status cancelled versus confirmed and tentative

src/window/membership.ts            withinGoogleWindow — the one window predicate, exported

src/write/write.ts                  the write orchestration, switched over WriteIntent.kind
src/write/create.ts                 deterministic id; 409 is alreadyExists
src/write/update.ts                 one conditional patch with If-Match
src/write/delete.ts                 410 and 404 are alreadyAbsent
src/write/normalize.ts              the one shaping seam: range, all-day grid, content projection
src/write/serialize.ts              EditableContent -> Schema$Event body; writes what it is handed
src/write/event-id.ts               base32hex deterministic id, length-checked at the boundary
src/write/precondition.ts           RemoteVersion <-> etag, If-Match, 412 -> typed conflict
src/write/echo.ts                   the three-state EchoVerdict from the returned body
src/write/remote.ts                 reads the copy a 409 or a 412 names: version and fingerprint
src/write/surroundings.ts           WriteSurroundings, so the write modules share no cycle

src/calendars/list-calendars.ts     tolerant enumeration; absent items, absent summary

src/push/profile.ts                 as const lifetime and renewal profile; recreate, never extend
src/push/watch.ts                   register, renew as register-new-then-stop-old, stop
src/push/receiver.ts                decodePushSignal(headers) -> PushSignal; total over any headers
src/push/secret.ts                  timing-safe channel token verification
```

## Public API

```ts
interface GoogleDependencies {
  readonly calendar: calendar_v3.Calendar
  readonly clock: {
    readonly now: () => Instant
    readonly sleep: (milliseconds: number, signal: AbortSignal) => Promise<void>
  }
  readonly gate: <Value>(
    operation: OperationName,
    execute: () => Promise<Value>,
  ) => Promise<Value>
  readonly hash: (input: string) => string
  readonly installation: InstallationId
  readonly concurrency: number
  readonly randomId: () => string
}

const createGoogleClient: (options: {
  readonly fetch: typeof fetch
  readonly auth: OAuth2Client
  readonly timeoutMs: number
}) => calendar_v3.Calendar

const createGoogleProvider: (dependencies: GoogleDependencies) => CalendarProvider<"google">

const createGoogleContract: (dependencies: GoogleDependencies) => ProviderContract<"google">

const googleCapabilities: Capabilities<"google">

const withinGoogleWindow: WindowMembership

const decodePushSignal: (headers: Headers) => PushSignal

type PushSignal =
  | { readonly kind: "handshake" }
  | { readonly kind: "changed"; readonly channelId: string; readonly resourceId: string }
  | { readonly kind: "unrecognised"; readonly reason: PushRejection }

const verifyChannelToken: (presented: string, storedHash: string) => boolean

const registerWatchChannel: (
  request: WatchRequest,
  context: OperationContext,
) => Promise<Result<WatchChannel>>

const stopWatchChannel: (
  channel: WatchChannel,
  context: OperationContext,
) => Promise<Result<{ readonly kind: "stopped" } | { readonly kind: "alreadyGone" }>>
```

`googleCapabilities` is the declaration the conformance suite gates on, and every field is a promise the
adapter keeps:

```ts
const googleCapabilities = {
  provider: "google",
  delta: { kind: "tokenized", windowBoundToCursor: true },
  deletionAuthority: "snapshotAbsence",
  removalsAreAmbiguous: false,
  precondition: "matchesVersion",
  provenanceChannel: "extendedProperty",
  quotaScope: "perUser",
  throttleSignals: [
    { status: 403, hasRetryAfter: false },
    { status: 429, hasRetryAfter: true },
  ],
  representableRange: {
    minimumSpanSeconds: 0,
    zeroDuration: "reject",
    invertedRange: "reject",
    allDayGrid: "utcDay",
  },
  allDay: "dateOnly",
  recurrenceWrite: "rfc5545",
  echoesWrites: true,
} as const satisfies Capabilities<"google">
```

`windowBoundToCursor: true` is forced by GOOG-I5: `syncToken` forbids `timeMin`/`timeMax`, so a cursor is
only meaningful under the window that minted it. `deletionAuthority: "snapshotAbsence"` is honest because a
full listing bounded by `timeMin`/`timeMax` really does prove that window, and `removalsAreAmbiguous: false`
is honest because Google names its cancellations. Both are gates the suite branches on, so declaring them
wrongly selects a different — and stricter, or wrong — set of cases rather than skipping any.

## Test index

The conformance run is the acceptance gate: `google/tests/conformance.test.ts` runs all forty-six `CONF-O`
and thirteen `CONF-L` cases against an in-memory Google built on the injected `fetch`, seeded through
`ProviderUnderTest.seed`. `google/tests/support/fake-google.ts` is that in-memory server: it speaks
`events.list`, `events.insert`, `events.patch`, `events.delete`, `calendarList.list` and `events.watch` over
`fetch`, and it is the only place the suite's `ProviderSeed` is translated into Google JSON.

Adapter-local `GOOG-` tests cover only what the suite cannot see from outside the protocol boundary: the
base32hex id encoding, push header decoding, error classification against real gaxios error shapes, the SDK
default-hardening assertion, the pagination ceiling, the series-assembly order independence, and the
hygiene rules (one window predicate, no `Bun.sleep`, no database import, no type assertions).

The families are `GOOG-O*` (overwrite), `GOOG-L*` (lockup), `GOOG-P*` (push, `tests/push/`), `GOOG-H*`
(hygiene, `tests/hygiene/`) and `GOOG-C1` (the conformance gate's own selection check).

## Red phase addendum (sync-google)

The suite was written before the implementation. Every module named in the module map exists with its real
signature and a body that calls `unimplemented(...)`, so a failing test fails on behaviour rather than on a
missing module. The sentinel takes the enclosing function's arguments purely so the red phase lints clean;
it disappears when each body is written.

Eleven of the two hundred tests are green in the red phase, and each is green for a stated reason rather
than by accident:

- **Four type-level assertions** in `google/tests/writes/precondition-required.test-d.ts`. The guarantee is
  structural and was delivered by `@keeper.sh/sync-protocol`: an unconditional update is unrepresentable.
  The adapter's obligation is only never to widen it, which is what the file asserts against
  `WriteIntent<"google">`. A test of an already-true structural fact cannot be made red honestly.
- **Three ledger-walk assertions** in `google/tests/hygiene/ledger-citations.test.ts`. They compare this
  document against the file names and test names in the suite. They were red until the ledger and the suite
  agreed, which is exactly their job; they stay green from then on.
- **Three static source scans** (`no-database` ×2, `no-bun-sleep` ×1). Each shares a file with a behavioural
  anchor that is red, so a scan cannot pass on an empty or absent package.
- **One `as const` declaration check** on `googleWatchProfile`. Like `googleCapabilities` and
  `googleListingLimits`, the profile is a declaration the conformance run needs at planning time, so it is
  real from the start.

The one remaining non-`unimplemented` failure is `GOOG-L1: every delay in the package goes through the
injected clock`, which fails because no module yet calls `clock.sleep`. It names its own reason.

## Green phase addendum (sync-google)

The implementation forced eleven decisions the design did not settle, and turned up five defects in the
material the adapter was written against. Every one is recorded here with the code and the test that hold it.

### GOOG-I72. The mirrored identity travels in an extended property, never in `iCalUID`

An event we author has to come back out of Google carrying the identity we mirrored, or the next run reads
it as a stranger. `iCalUID` is not the channel for that: `events.insert` does not honour a submitted
`iCalUID` (only `events.import` does, and GOOG-I58 rejects `import`), so Google would hand back
`<eventId>@google.com` and the mapping would be lost. The write stamps
`extendedProperties.private["keeper.sh/uid"]` beside the installation stamp, and `decodeIdentity` prefers it
over `iCalUID`. This is the channel the capability declaration already names
(`provenanceChannel: "extendedProperty"`), so it costs no new mechanism. `src/decode/identity.ts`,
`src/write/serialize.ts`; held by the conformance run's `CONF-O16` and `CONF-O36`.

### GOOG-I73. `revision` is the first integer in the etag, and an update never restamps the provenance

`RemoteEventFacts.revision` needs a number that increases with every change of an identity. Google's etag is
derived from the update time, so the first integer in it does; nothing else in the payload does (`sequence`
is the publisher's RFC 5545 SEQUENCE and is absent from most events). `revisionOfVersion` reads that integer
and defaults to `1`. Relatedly, `events.patch` is a merge, so an update sends **no** `extendedProperties` at
all: restamping them on every edit would overwrite the mirrored uid of GOOG-I72 with whatever the caller
happened to be holding. `src/decode/identity.ts`, `src/write/update.ts`.

### GOOG-I74. A superseded cursor is refused before the network, from an in-process frontier

A cursor the adapter has already replaced must not be replayed: the pages it names have been consumed, and a
delta taken from it would read against a base that no longer exists. The adapter owns the cursor, so it can
refuse one locally. `createCursorFrontier` holds the most recently minted value per request-shape
fingerprint; a cursor that is readable but is not the current frontier is answered `cursorLost` with no
request spent. The frontier advances only on the last page's success, so a failed run cannot move it
(GOOG-I9). `src/internals.ts`, `src/listing/list-changes.ts`; held by `CONF-O10` and `CONF-O24`.

### GOOG-I75. The injected gate may answer with a typed failure of its own, and the seam honours it

`GoogleDependencies.gate` is our code, not Google's: a quota gate can refuse a call before it is ever sent,
and it refuses with a `ProviderFailure`, not with a Gaxios error. `gateFailureOf` reads a carried
`failure.kind` off a rejection and maps it into the adapter's own failure vocabulary before
`classifyGoogleError` is consulted. Without it, a gate that refuses with `rateLimited` would be classified
from a status that was never set. `src/errors/gate-failure.ts`; held by `CONF-O23` and `CONF-L1`.

### GOOG-I76. `Retry-After` is only read when it names an instant

`decodeGaxiosError` is pure and has no clock, so it cannot turn `Retry-After: 30` into an instant. It reads
a retry-after that already names an instant, or an HTTP-date, and otherwise reports `null`. Nothing is lost
in practice: `retryDelayMs` clamps every provider-supplied delay to `retryBudget.retryDelayCeilingMs`, so a
delta-seconds value would have been clamped to the same ceiling the exponential fallback produces. The
capability declaration says `403` carries no retry-after and `429` does, and the classifier answers exactly
that. `src/errors/gaxios-error.ts`, `src/errors/classify.ts`; held by
`google/tests/errors/hostile-bodies.test.ts :: GOOG-O24: the status is read before anything can redact it`
and by `CONF-O46`.

### GOOG-I77. The retry delay is exponential under the budget's ceiling, and deliberately not jittered

The delay is `min(ceiling, max(0, retryAfter - now))` when the provider named a time, and
`min(ceiling, 100ms * 2^(attempt-1))` otherwise. There is no jitter: the only injected source of randomness
is `randomId`, which is reserved for channel identifiers, and inventing a second one would add a dependency
the ceiling already makes unnecessary at this concurrency. The property that matters — that a hostile
`Retry-After` cannot outlast the budget — is the one under test. `src/client/backoff.ts`; held by
`google/tests/lockups/retry-ceiling.test.ts :: GOOG-L1: a Retry-After in the next century cannot outlast the delay ceiling`.

### GOOG-I78. A 409 on create is resolved by reading the id that is taken

Google's 409 says only that the client-supplied id exists; it does not say whether what is there is what we
were about to write. Answering `alreadyExists` blindly would hide a user's concurrent edit, and answering
`conflict` blindly would stall an idempotent replay forever. `resolveDuplicate` reads the taken id once and
compares its normalised fingerprint against the submitted one: equal is `alreadyExists`, different is a
typed `conflict` carrying the version the calendar actually holds. Google's own advice — generate a new id —
stays rejected (GOOG-I40). `src/write/create.ts`; held by
`google/tests/writes/idempotent-create.test.ts :: GOOG-O14: a differing create against a taken id is refused, never blindly recreated`
and by `CONF-O14`, `CONF-O15`, `CONF-O20` and `CONF-O21`.

### GOOG-I79. A recurring event is always in scope, because nothing here expands it

`withinGoogleWindow` judges a single occurrence. With `singleEvents: false` the adapter never sees a series'
occurrences, so it cannot decide membership for one — and judging the series by its anchor would drop a
weekly series whose anchor predates the window. A decoded series is therefore always reported and never
becomes an `outOfScope` removal. The rule the predicate does own is unchanged and still lives in one module.
`src/listing/build-feed.ts`; held by `google/tests/listing/series-assembly.test.ts` and `CONF-O36`.

### GOOG-I80. `outOfOffice` mirrors as `oof`, `workingLocation` is withheld, and `transparent` always means free

`verdictForEventType` gives every published `eventType` a mirrored availability or a refusal;
`workingLocation` is withheld because a working-location block is not an appointment and the user could not
delete it from Keeper. An explicit `transparent` makes any event free, because the publisher said it outright.
An explicit `opaque` only says the event blocks time, so it turns a free default into busy and leaves `oof` as
it is. This entry first said time off mirrors as free, which let a colleague book over a holiday; main reads
it as `oof`. Google holds only two availabilities, so `normalizeForGoogle` folds `oof` and `workingElsewhere`
to busy before fingerprinting, and the fingerprint describes what is sent.
Held by `google/tests/decode/out-of-office.test.ts :: time off without a transparency is copied to Google as blocking time`;
`google/tests/writes/availability-fold.test.ts :: free and busy keep distinct fingerprints`. An `eventType` Google has not published yet is `null` from `readEventType` and
the item is withheld — never silently `busy`. `src/decode/event-type.ts`, `src/decode/decode-event.ts`;
held by `google/tests/decode/event-type.test.ts :: GOOG-O27: an event type Google has not published is unrecognised, never busy`.

### GOOG-I81. A spent precondition is a `WriteOutcome`, not a transport failure

The protocol carries `conflict` twice: as a `WriteOutcome` with the remote reference and the observed
precondition, and as a `ProviderFailure` with the precondition alone. A conditional write that lost is a
completed operation with an answer, not a failed one, and the richer arm is the one that lets a caller retry
against the version it now knows. Every write path answers `{ ok: true, value: { kind: "conflict" } }`.
`src/write/update.ts`, `src/write/delete.ts`, `src/write/create.ts`; held by
`google/tests/writes/stale-precondition.test.ts :: GOOG-O39: the conflict carries the version the calendar actually holds`.

### GOOG-I82. A deadline is measured on the injected clock, not on the caller's `now`

`OperationContext` carries both a `deadline` and a `now`. The adapter measures its remaining budget with
`dependencies.clock` — the same clock whose `sleep` arms the deadline — so the two can never disagree, and a
caller cannot hand the adapter a frozen `now` that makes every deadline infinite. `src/client/deadline.ts`,
`src/listing/paginate.ts`; held by `CONF-L13`.

### Defects found in the material the adapter was written against

Three in `@keeper.sh/sync-conformance` and two in this package's own test support. All five are fixed in
place; the conformance package's own 309 tests, including its 119 negative controls, still pass.

1. **`CONF-O25`, `CONF-O36`, `CONF-O39` and `CONF-O44` fabricated provider identities.** They addressed the
   object a create had just made as `id-<idempotencyKey>` and `handle-<idempotencyKey>` — the reference
   provider's private convention. No provider whose identifiers are assigned server-side can satisfy that,
   and Google's are: the id is the client-supplied base32hex value and the delete handle is the same id. The
   cases now use the `RemoteRef` the create returned, which is identical for the reference provider and
   correct for every other one.
2. **`CONF-O39` demanded the failure arm of a conflict.** `CONF-O15` and `assertConflictNotOverwrite` both
   accept either arm; only `CONF-O39` insisted on `!ok`. It now accepts either, exactly as `CONF-O15` does,
   which keeps the property — never a silent second write — and drops the accidental one.
3. **`CONF-O27` contradicted `CONF-O5`.** It required every event the window predicate admits to appear in
   `listing.events`, ignoring the withheld arm — so an adapter that withholds a zero-duration event, which
   `CONF-O28` requires of any adapter declaring `zeroDuration: "reject"`, could not pass both. It now counts
   presence the way `CONF-O1` already did, over events *and* withheld identities.
4. **The fake Google kept vanished events instead of tombstoning them.** `ProviderSeed` is the provider's
   whole state, so an identity dropped from a later seed has been deleted. Google reports that as a
   `status: "cancelled"` item under `showDeleted: true`, and the fake now does the same: it replaces its feed
   and leaves a tombstone behind, keeping the `iCalUID` so the cancellation stays attributable. It also
   stores its feed as an ordered list rather than a map, because a real listing can carry the same id twice
   across pages — which is the whole point of `collapse-revisions`.
5. **The fake Google answered no `events.get`, and its OAuth2 client carried no credentials.** The client
   threw `No access, refresh token, API key or refresh handler callback is set` before any request reached
   the fake; it is now given an access token. The missing `events.get` handler made every 409 and 412
   resolution fail as a transport error.

# sync-microsoft learnings ledger

`@keeper.sh/sync-microsoft` is the Microsoft Graph implementation of `CalendarProvider` from
`@keeper.sh/sync-protocol`. Its acceptance criterion is `@keeper.sh/sync-conformance` run end to end:
every `CONF-O*` and `CONF-L*` case the capability declaration gates on. A case this adapter cannot pass is
a defect in this adapter until proven otherwise.

Entries are numbered `MS-I1`–`MS-I96`. `MS-I1`–`MS-I52` are adopted, `MS-I53`–`MS-I60` are the explicit
not-applicable set, `MS-I61`–`MS-I72` are dependencies taken and rejected plus process, `MS-I73`–`MS-I91` are
push, hygiene and fixture findings, and `MS-I92`–`MS-I96` are the adversarial-review findings resolved after
implementation. Every
**Proved by** citation names a file under `packages/sync-kit/microsoft/tests` and the exact test name inside
it, or a `CONF-` case id that the conformance run enforces, so the ledger can be walked against the suite
mechanically by `microsoft/tests/hygiene/ledger-citations.test.ts`.

The single most important sentence in this ledger: **Outlook rewrites what you write, so the adapter's own
submission is never evidence of what the calendar now holds — only a re-read is.** The second most
important: **three separate Graph behaviours (a 410, a `seriesMaster` on a delta page, and an `@removed`
entry carrying no type) all mean "your delta is no longer a safe description of this calendar", and all
three must land on the same non-destructive `cursorLost` arm.**

---

## Adopted

### MS-I1. A 410 on a listing is `cursorLost`, never an empty delta

**Lesson.** Graph answers an expired or invalidated `$deltatoken` with `410 Gone` and
`code: "resyncRequired"` / `"syncStateNotFound"`. The response says nothing about what still exists.
Treating it as a delta that reported no changes, or as a snapshot that reported no events, deletes the
whole mirror.
**Learned from.** `packages/calendar/src/providers/outlook/source/utils/fetch-events.ts` (`GONE_STATUS ->
fullSyncRequired`); `core/sync-engine/ingest.ts` full-sync-required branch, which flushes
`{inserts: [], deletes: [], syncToken: null}` and deliberately deletes nothing.
**Honoured by.** `src/errors/classify.ts` maps `(410, resyncRequired|syncStateNotFound)` on `listChanges`
to `{ kind: "gone" }`; `src/listing/resync-triggers.ts` is the one place that converts a trigger into the
protocol's `cursorLost` arm, and that arm declares `events?: never`, `removals?: never`, `cursor?: never`,
so a deletion is not expressible on it. The guard is type-level, not a runtime check.
**Proved by.** `microsoft/tests/cursor/gone-is-not-empty.test.ts :: MS-O1: a 410 resyncRequired yields
cursorLost, zero removals and no cursor`; conformance `CONF-O10`, `CONF-O40`.

### MS-I2. A page-level 410 discards every page already collected

**Lesson.** A 410 arriving on page seven invalidates the six pages already in hand: the token that produced
them is no longer a description of anything. Returning the good pages plus a fresh link persists a cursor
that skips the changes the invalidated pages carried — a silent, permanent hole.
**Learned from.** `providers/outlook/source/utils/fetch-events.ts` (both the first-page and the `while`-loop
`if (result.fullSyncRequired) return`).
**Honoured by.** `src/listing/paginate.ts` returns a `PageWalk` union whose `{ kind: "cursorLost" }` arm is
terminal and carries no accumulator. There is no branch that folds partially collected pages into a `delta`.
**Proved by.** `microsoft/tests/cursor/gone-mid-pagination.test.ts :: MS-O2: a 410 on the third page discards
the two pages already collected`.

### MS-I3. A walk that ends without `@odata.deltaLink` is cursor loss, not success

**Lesson.** `fetch-adapter.ts` treats a missing successor link as `fullSyncRequired`. Replaying a delta
whose successor was lost re-reports nothing, and a diff run against "nothing changed" that believes it saw
the whole calendar deletes the whole calendar.
**Learned from.** `packages/calendar/src/providers/outlook/source/fetch-adapter.ts`; test *"requests a full
sync instead of replaying a delta with no successor link"*.
**Honoured by.** The protocol's `delta` arm carries a non-optional `cursor: SyncCursor`, so "delta without a
cursor" is unrepresentable. `src/cursor/delta-link.ts` returns
`{ kind: "advance" } | { kind: "continue" } | { kind: "lost" }` — never an optional string that a caller
could default.
**Proved by.** `microsoft/tests/cursor/missing-delta-link.test.ts :: MS-O3: a final page carrying neither
link is cursorLost, not a delta`.

### MS-I4. Cursor advance is a field of a completed listing, never an optional beside it

**Lesson.** `@odata.deltaLink` arrives only on the last page. A pagination that stopped early therefore has
observations, no coverage claim and no cursor — and persisting the previous token in that state loses every
change between the two runs.
**Learned from.** `https://learn.microsoft.com/en-us/graph/delta-query-events` (verified 2026-08-16: a GET
returns *either* `@odata.nextLink` *or* `@odata.deltaLink`); RFC 6578 §3.6/§3.8 for the same rule on WebDAV.
**Honoured by.** Stopping early yields the protocol's `partial` arm: events observed so far, a
`Continuation` (never a `SyncCursor`), and structurally no `removals` and no `coverage`.
**Proved by.** `microsoft/tests/cursor/truncation-is-partial.test.ts :: MS-O4: a page ceiling stop yields a
continuation and no cursor`; conformance `CONF-O41`, `CONF-O1`.

### MS-I5. The cursor is an owned opaque value bound to the request shape that minted it

**Lesson.** Graph encodes `startDateTime` and `endDateTime` *inside* the `$deltatoken`, and `$select` is not
supported on `calendarView/delta` at all. Replaying a deltaLink after the sync window moves therefore
silently answers the *old* question, and every event the new window would have covered reads as absent.
**Learned from.** `https://learn.microsoft.com/en-us/graph/delta-query-events` (verified 2026-08-16:
*"These tokens … encode the startDateTime and endDateTime parameters"*, *"`$select` is not supported"*);
the repo's own answer in `packages/calendar/src/core/oauth/sync-token.ts`
(`keeper:sync-token:<version>:<base64url>`) and `core/oauth/sync-window.ts` (`OAUTH_SYNC_WINDOW_VERSION`,
already bumped four times).
**Honoured by.** `src/cursor/cursor.ts` mints `SyncCursor.value` as an encoding of
`{ version, mode, scopeFingerprint, providerLink }`. `src/cursor/fingerprint.ts` derives the fingerprint
from the exact parameter set that minted it — window bounds, `Prefer` set, expansion mode, adapter version.
A mismatch resolves to `cursorLost` **locally, before any network call**.
**Proved by.** `microsoft/tests/cursor/scope-binding.test.ts :: MS-O5: a cursor minted under a narrow window
is refused against a wider one without touching the transport`; conformance `CONF-O11`.

### MS-I6. A voluntary cursor invalidation lands on the same non-destructive path as a provider 410

**Lesson.** Tokens are versioned and force-expired on a schedule and on adapter change, with a per-calendar
deterministic offset so a fleet does not re-baseline in one minute. Without it, a widened window or a fixed
parsing bug never reaches a calendar that keeps succeeding on an old delta link.
**Learned from.** `core/oauth/sync-token.ts`, `core/oauth/sync-window.ts` (`getDeterministicRefreshOffset`);
test *"returns a versioned delta link that the next cron run accepts"*.
**Honoured by.** `cursorVersion` is an `as const` in `src/cursor/cursor.ts`; a version mismatch takes the
identical `cursorLost` return as MS-I1. One function produces `cursorLost` and every reason funnels through
it.
**Proved by.** `microsoft/tests/cursor/version-bump.test.ts :: MS-O6: a cursor from an older adapter version
is cursorLost and emits no removals`.

### MS-I7. A `seriesMaster` on a delta page forces a resync; it is never ingested

**Lesson.** `calendarView/delta` can return a series master rather than the expanded occurrences the full
sync stored. Ingesting it puts a master row beside the expanded instances of the same series and the
calendar permanently double-books.
**Learned from.** `providers/outlook/source/utils/fetch-events.ts` (`fetchCalendarEvents`); test *"forces an
authoritative full sync when a delta page contains a series master"*.
**Honoured by.** `src/listing/resync-triggers.ts` classifies any decoded item whose `type` is `seriesMaster`
on the delta path as a resync trigger, returning `cursorLost` for the whole listing. The adapter has exactly
one representation of a series — expanded occurrences — and there is no code path that mixes the two.
**Proved by.** `microsoft/tests/listing/series-master-on-delta.test.ts :: MS-O7: a seriesMaster on a delta
page collapses the whole listing to cursorLost`.

### MS-I8. An `@removed` entry carrying no type is a resync trigger, not a deletion

**Lesson.** Graph tombstones can arrive with `@removed` and no `type`. A sparse tombstone may name a series
master while local state holds only its expanded instances; advancing the token on it strands every
occurrence of that series forever, and acting on it as a deletion removes the wrong rows.
**Learned from.** `providers/outlook/source/utils/fetch-events.ts` (the only surviving comment block in that
file); test *"forces a full sync when paged delta data includes a sparse deletion tombstone"*.
**Honoured by.** `src/decode/removed.ts` returns `deleted | cancelled | untyped`; `untyped` is a resync
trigger in `src/listing/resync-triggers.ts`. This is the canonical instance of *a deletion is never inferred
outside a proven coverage window*.
**Proved by.** `microsoft/tests/listing/untyped-tombstone.test.ts :: MS-O8: an @removed entry with no type
collapses the listing to cursorLost rather than deleting`.

### MS-I9. `@removed` may name an identity outside the requested window

**Lesson.** A calendarView delta reports removals for events that left the view — including events that were
never inside the window this run asked about. Treating every `@removed` as an authoritative deletion of a
stored row deletes rows this listing never had authority over.
**Learned from.** `LEARNINGS.md` `RECON-I66`; `core/source/event-diff.ts` delta branch, which may only
remove a stored row whose id appears in the listing's own named sets.
**Honoured by.** `Removal` has an `outOfScope` arm that is not an `AuthoritativeRemoval`, and
`src/listing/build-feed.ts` assigns a removal to `deleted`/`cancelled` only when the removed identity is
resolvable within the walked window. Everything else is `outOfScope`.
**Proved by.** `microsoft/tests/listing/removal-outside-window.test.ts :: MS-O9: an @removed naming an id
outside the walked window is outOfScope, not an authoritative removal`; conformance `CONF-O13`.

### MS-I10. `isCancelled` is a deletion signal distinct from `@removed`, and both must reach the diff

**Lesson.** Graph marks a deleted occurrence with `isCancelled` as well as `@removed`. Reporting only one of
them leaves cancelled occurrences in the mirror forever; collapsing them into one bucket loses the
attribution the diff needs.
**Learned from.** `providers/outlook/source/utils/fetch-events.ts` (`changedEventIds` /
`cancelledEventIds`); test *"treats isCancelled delta events as deletions"*.
**Honoured by.** `src/decode/cancellation.ts` produces the protocol's `cancelled` removal arm; `@removed`
with `reason: "deleted"` produces `deleted`. Both are `AuthoritativeRemoval`, and the delta listing's
removal set is explicit and closed.
**Proved by.** `microsoft/tests/decode/cancelled-and-removed.test.ts :: MS-O10: a cancelled occurrence and a
deleted tombstone are distinct authoritative removals`; conformance `CONF-O42`.

### MS-I11. A quiet poll still advances the cursor and writes nothing

**Lesson.** A delta round that reports no changes is a successful round. Refusing to advance re-walks the
same window forever; treating "no items" as a snapshot deletes the calendar.
**Learned from.** `LEARNINGS.md` `CONF-I45`; `core/sync-engine/ingest.ts`.
**Honoured by.** An empty final page carrying `@odata.deltaLink` yields `{ kind: "delta", events: [],
removals: [], cursor }`.
**Proved by.** `microsoft/tests/cursor/quiet-poll.test.ts :: MS-O11: a delta round with no items advances
the cursor and derives no removal`; conformance `CONF-O45`.

### MS-I12. Proven coverage is what the walk actually covered, clamped, never the requested window

**Lesson.** A snapshot's authority to delete comes from its coverage claim. Substituting the requested
window for the walked one claims authority the run never earned.
**Learned from.** `LEARNINGS.md` entries 3 and `RECON-I3`/`RECON-I5`.
**Honoured by.** `src/listing/coverage.ts` derives `CoverageWindow` from the `startDateTime`/`endDateTime`
the walk actually issued, clamped to the pages that completed. A truncated walk produces `partial`, which
has no `coverage` field at all.
**Proved by.** `microsoft/tests/listing/coverage-clamp.test.ts :: MS-O12: proven coverage is the walked
window, never the requested one`; conformance `CONF-O4`.

### MS-I13. When the fetch throws, delete nothing

**Lesson.** Distinguishing "the fetch failed" from "the source is empty" is the difference between a no-op
and wiping a user's mirror. The guard exists in the repo because it once wiped events.
**Learned from.** commit `0184ea19` *"don't wipe existing events when remote fetch fails"*;
`tests/core/sync-engine/ingest-truncation.test.ts`.
**Honoured by.** `listChanges` returns `Result<ChangeListing>`; a failure is `{ ok: false, failure }` and
carries no listing at all, so there is no shape a caller could read removals from.
**Proved by.** `microsoft/tests/listing/no-wipe.test.ts :: MS-O13: a transport failure mid-walk yields a
failure, never an empty snapshot`; conformance `CONF-O2`.

### MS-I14. A withheld event is present, not absent

**Lesson.** An event we could not build is still an event the calendar holds. Filtering it out makes it look
deleted, and the mirror is removed.
**Learned from.** `LEARNINGS.md` entry 4, `CONF-I5`, `RECON-I73`; the whole `ics-*-telemetry` family.
**Honoured by.** `src/listing/build-feed.ts` emits a `WithheldEvent` with a `WithholdReason` for every item
it could not build; the reconciler counts withheld identities as present.
**Proved by.** `microsoft/tests/listing/withheld-is-present.test.ts :: MS-O14: a withheld identity shields
its mirror from the absence axis`; conformance `CONF-O5`.

### MS-I15. One bad event must not stall the whole calendar

**Lesson.** A single event with an uninterpretable timezone once failed an entire calendar's ingest. Parsing
is total per item: a value or a typed reason, never a throw.
**Learned from.** `providers/outlook/source/utils/fetch-events.ts` (`parseOutlookEventsWithDiagnostics`);
tests *"keeps ingesting the rest of the calendar past an uninterpretable response zone"*; commit `43292a9f`.
**Honoured by.** `src/decode/decode-event.ts` returns `decoded | tombstone | undecodable` and never throws.
The loop that drives it has no try/catch because there is nothing to catch.
**Proved by.** `microsoft/tests/decode/per-item-isolation.test.ts :: MS-O15: one undecodable event does not
cost the other events in the same page`; conformance `CONF-O6`.

### MS-I16. Microsoft ships Windows/CLDR zone names, and naive `Intl` use kills the calendar

**Lesson.** Graph answers with `"Eastern Standard Time"`, `tzone://Microsoft/Custom`, and Exchange labels
like `"(UTC-07:00) Mountain Time (US & Canada)"`. Passing any of them to `Intl.DateTimeFormat` throws
`RangeError`, and an unguarded throw fails the whole feed.
**Learned from.** `packages/calendar/src/ics/utils/normalize-timezone.ts` (full CLDR `windowsZones` table,
commit `ac6fa18c`); `resolve-timezone-identifier.ts`; commit `7c276d8e`; tests *"interprets Microsoft wall
times in their Windows timezone"*.
**Honoured by.** `src/decode/zone.ts` is the single file that imports `@keeper.sh/sync-ical`, and it calls
`resolveZoneIdentifier` / `normalizeZoneIdentifier` / `windowsZones` rather than re-deriving the table. A
refusal from that ladder becomes `withholdReason: "unresolvableTimeZone"`, never a substituted UTC.
**Proved by.** `microsoft/tests/decode/windows-zone.test.ts :: MS-O16: a Windows zone name resolves through
the shared CLDR ladder, and an unresolvable one withholds exactly one event`.

### MS-I17. `originalStartTimeZone` outranks the response zone, and neither may be silently discarded

**Lesson.** Responses are requested with `Prefer: outlook.timezone="UTC"`, so the response zone is our own
request echoed back. The event's real zone is `originalStartTimeZone`. If that is unresolvable, fall back to
the response zone; if that is also unresolvable, the event is unrepresentable — never "it was probably UTC".
**Learned from.** `providers/outlook/source/utils/fetch-events.ts` (`resolveOutlookStartTimeZone`); tests
*"falls back to the response timezone when Outlook's original label is unsupported"*, *"discards and counts
an unsupported response timezone instead of dropping timezone semantics"*.
**Honoured by.** `src/decode/original-zone.ts` is a two-rung ladder ending in a typed refusal, and the
refusal is a counted `WithheldEvent`.
**Proved by.** `microsoft/tests/decode/zone-precedence.test.ts :: MS-O17: the original zone outranks the
response zone, and an unresolvable pair is withheld rather than assumed UTC`.

### MS-I18. `$select` is mandatory on the instances expansion, and its fields are nullable

**Lesson.** The instance fetch must select `originalStartTimeZone`, `originalEndTimeZone`, `seriesMasterId`,
`type` and `iCalUId`; without them the expansion returns events whose zone semantics are already lost and
every occurrence becomes unrepresentable. `iCalUId`, `seriesMasterId` and `subject` can all legitimately be
null.
**Learned from.** `providers/outlook/source/utils/fetch-events.ts` (`INSTANCES_SELECT`); commits `d2358ddc`,
`c3284efd`, `550e868a`.
**Honoured by.** `src/listing/request-shape.ts` holds the `$select` list as an `as const` array, and the
decode layer types those fields as nullable up front so no null ever reaches a non-null assertion — which is
also how the no-type-assertions rule is kept.
**Amended (review, MS-I92).** `$select` is mandatory on the **delta** request, which cannot `$expand`. The
window and instances requests send `$expand` instead and omit `$select` entirely, because Graph refuses the
two together and the extended-property stamps are unreachable without the expand; omitting `$select` returns
the full default property set, which is a superset of the list above.
**Proved by.** `microsoft/tests/decode/nullable-fields.test.ts :: MS-O18: a null iCalUId, seriesMasterId and
subject all decode without an assertion`; `microsoft/tests/hygiene/select-fields.test.ts :: MS-H1: the delta
request selects every field the decoder reads`;
`microsoft/tests/hygiene/select-fields.test.ts :: MS-H26: the window requests expand our extended properties
instead of selecting fields`.

### MS-I19. A series whose expansion is empty is "no occurrence here"; a series whose expansion errors fails the run

**Lesson.** Empty and errored are different. Counting an errored expansion as empty silently drops the
series, and every occurrence of it is then deleted.
**Learned from.** `providers/outlook/source/utils/fetch-events.ts` (`expandSeriesMasters`); tests *"counts a
series master whose instance expansion came back empty"*, *"fails the full sync instead of silently dropping
a series whose instances fail"*.
**Honoured by.** `src/listing/expand-series.ts` returns
`{ kind: "expanded" } | { kind: "empty" } | { kind: "failed" }`, and only the first two may reach the feed.
`failed` propagates as a `Result` failure for the whole listing.
**Proved by.** `microsoft/tests/listing/series-expansion.test.ts :: MS-O19: an empty expansion is counted
and an errored expansion fails the listing`.

### MS-I20. Across pages the newest revision wins, deterministically, and order cannot change the answer

**Lesson.** Graph can report the same event id twice within one paged delta. Keep the newer
`lastModifiedDateTime`, falling back to `createdDateTime`, and on a tie keep the later arrival.
Non-deterministic dedup makes the diff churn whenever the feed reorders.
**Learned from.** `providers/outlook/source/utils/fetch-events.ts`
(`shouldReplaceOutlookRevision` / `deduplicateOutlookEvents`); tests *"drops the same copy whichever order
the feed lists the pair in"*, *"does not churn the stored row when the feed reorders the colliding events"*.
**Honoured by.** `src/listing/collapse-revisions.ts` runs after pagination completes and implements a total
order over `(lastModifiedDateTime, createdDateTime, arrivalIndex)`.
**Proved by.** `microsoft/tests/listing/revision-collapse.test.ts :: MS-O20: the same id twice collapses to
the newest revision, and both page orders give the same answer`; conformance `CONF-O8`, `CONF-O20`.

### MS-I21. An unbuildable newest revision withholds the identity; the older copy never wins

**Lesson.** Reverting a stored event to a time the publisher already moved it away from is an unrecoverable
wrong write.
**Learned from.** `packages/calendar/tests/ics/utils/ics-stale-revision-telemetry.test.ts` *"never reverts a
stored event to the time the publisher moved it away from"*.
**Honoured by.** `collapse-revisions.ts` decides the winner *before* building it; if the winner is
undecodable the identity is withheld with `supersededRevisionUnbuildable`.
**Proved by.** `microsoft/tests/listing/stale-revision.test.ts :: MS-O21: an unbuildable newest revision
withholds the identity instead of falling back`; conformance `CONF-O7`.

### MS-I22. A delta item is a patch, and it never blanks the fields it omits

**Lesson.** A delta entry carries the fields that changed. Building a whole event from it and storing the
result blanks the description, location and attendees of every event Graph reported tersely.
**Learned from.** `LEARNINGS.md` `CONF-I46`, `GOOG-I21`.
**Honoured by.** `src/decode/decode-event.ts` returns a patch shape on the delta path; an item that cannot
be completed into a `RemoteEvent` from the page itself is withheld, never zero-filled.
**Proved by.** `microsoft/tests/decode/reduced-resource.test.ts :: MS-O22: a delta patch never blanks a
field it did not carry`; conformance `CONF-O46`.

### MS-I23. Outlook rewrites what you write, so trust the read-back, never your own submission

**Lesson.** Graph's create response is the stored resource. Comparing it field by field against what was
sent is the only way to attribute mirror churn. Without it, a destination that rewrites summary,
description, location or all-day-ness defeats the content hash forever and the mapping is deleted and
re-created on every run.
**Learned from.** commit `03f4b7fb` *"attribute mirror churn to the field and the moment it diverges"*;
`core/events/push-echo.ts`; `providers/outlook/destination/provider.ts` (`compareOutlookCreateEcho`).
**Honoured by.** `src/write/echo.ts` produces the protocol's three-state `EchoVerdict`
(`matched | diverged | notObserved`) from the returned body. A zero that means "we never looked" is
`notObserved`, and it is a different value from `matched`.
**Proved by.** `microsoft/tests/writes/echo-three-state.test.ts :: MS-O23: an unobserved echo is
notObserved, never matched`; conformance `CONF-O17`.

### MS-I24. Body format is part of the request contract, and a format mismatch is uncomparable, never divergence

**Lesson.** `Prefer: outlook.body-content-type="text"` shapes the representation on both write and read. An
echo whose `body.contentType` is not `text` is being diffed across formats, and every event then looks
changed on every run.
**Learned from.** `providers/outlook/destination/provider.ts` (the `Prefer` header on POST and GET); tests
*"marks a non-text body echo as uncomparable instead of diffing across formats"*, *"requests plain-text
bodies when listing events for content reconciliation"*; Microsoft's own note that Graph filters unsafe HTML
by default (`devblogs.microsoft.com/microsoft365dev/message-body-property-will-filter-unsafe-html-by-default`).
**Honoured by.** `src/client/prefer.ts` holds the `Prefer` set as an `as const`, applied to every read and
every write. `src/decode/body.ts` returns `{ comparable: false, reason: "bodyFormat" }` when the returned
content type is not `text`, and `echo.ts` maps that to `notObserved`.
**Proved by.** `microsoft/tests/writes/body-format.test.ts :: MS-O24: an HTML body echo is uncomparable, not
diverged`; conformance `CONF-O18`.

### MS-I25. The online-meeting blob is a provider-owned region of the body and must survive a write

**Lesson.** Microsoft documents that removing the Teams meeting blob from an event body disables the online
meeting. A naive body PATCH silently destroys a user's join link — an unrecoverable wrong write that is
invisible to a content hash.
**Learned from.** `https://learn.microsoft.com/en-us/graph/api/resources/event` and the online-meeting
guidance; the same shape as Google's conference block (`GOOG-I45`, `LEARNINGS.md` entry 47).
**Honoured by.** `src/write/online-meeting.ts` detects the provider-owned region on the read-back and
excludes it from both the fingerprint and the written body, so a mirror update composes our content with the
region Graph owns rather than replacing the body wholesale.
**Proved by.** `microsoft/tests/writes/online-meeting-block.test.ts :: MS-O25: an update preserves the Teams
join blob and never diffs on it`.

### MS-I26. An update or a delete without a precondition must be unspellable

**Lesson.** An unconditional write is how a mirror silently clobbers a change the user made a second ago.
**Learned from.** `LEARNINGS.md` entry 9, `RECON-I13`; `providers/outlook/destination/provider.ts`.
**Honoured by.** The protocol's `WriteIntent` already requires `precondition: ObservedPrecondition` on
`update`, `delete` and `retire`. `src/write/update.ts` renders it as `If-Match: <etag>` and has no branch
that omits the header.
**Proved by.** `microsoft/tests/writes/precondition-required.test-d.ts :: MS-O26: an update without a
precondition does not typecheck`; conformance `CONF-O15`.

### MS-I27. A precondition Graph might ignore is a different type from one Graph enforces

**Lesson.** Graph's v1.0 `event: update` reference documents no `If-Match` header and no 412 response, unlike
`listItem`/`driveItem` where it is explicit — while the field reports "the change key passed in the request
does not match the current change key for the item" on mismatched writes. A type that merely *accepts* an
etag gives false assurance if the server is last-write-wins.
**Learned from.** `https://learn.microsoft.com/en-us/graph/api/event-update?view=graph-rest-1.0`;
`https://learn.microsoft.com/en-us/graph/api/listitem-update?view=graph-rest-1.0`; Microsoft Q&A reports of
the change-key error (all verified 2026-08-16).
**Honoured by.** `src/write/precondition.ts` exposes two constructors, `enforcedPrecondition` and
`verifiedPrecondition`. **Every** mutating verb sends the `If-Match` *and* verifies it itself: `updateInGraph`
and `deleteInGraph` both read the current event through `readRemoteEvent`, compare it with `matchesObserved`,
and answer a typed `conflict` before issuing the PATCH or the DELETE, so an ignored `If-Match` degrades to a
conflict rather than to a silent overwrite or an unrecoverable removal. The fake Graph in the suite has an
`honoursIfMatch: false` mode precisely so both paths are exercised.
**Correction (review).** The removal path originally carried the header without the guard, so a
stale-precondition delete against an If-Match-ignoring Graph destroyed a revision the caller had never
observed. The claim above was true of `update` only; `MS-O44` was written red against `delete` and the guard
was added to match.
**Proved by.** `microsoft/tests/writes/ignored-if-match.test.ts :: MS-O27: a server that ignores If-Match
yields a conflict, never a silent overwrite`;
`microsoft/tests/writes/ignored-if-match-delete.test.ts :: MS-O44: a server that ignores If-Match yields a
conflict rather than deleting a newer event`;
`microsoft/tests/writes/ignored-if-match-delete.test.ts :: MS-O45: a removal whose precondition still matches
deletes the event`;
`microsoft/tests/writes/stale-precondition.test.ts :: MS-O28: a stale etag is a typed conflict and writes
nothing`.

### MS-I28. Two concurrent writers over one etag: exactly one wins

**Lesson.** If both writers can succeed, the second one's success is a lost update.
**Learned from.** `LEARNINGS.md` `CONF-I79`, `RECON-I15`.
**Honoured by.** The conditional PATCH plus the verified fallback of MS-I27; the write path holds no
read-modify-write outside the precondition.
**Proved by.** `microsoft/tests/writes/concurrent-writers.test.ts :: MS-O29: two writers holding the same
etag produce one update and one conflict`; conformance `CONF-O39`.

### MS-I29. A replayed create is a no-op, and 409 is resolved by reading what is already there

**Lesson.** Graph mints its own `id` and its own `iCalUId` on create, so there is no client-supplied
identifier to make a create naturally idempotent. A retried create therefore duplicates the event unless the
adapter looks first.
**Learned from.** `LEARNINGS.md` entry 38, `GOOG-I40`/`GOOG-I78`; `core/events/identity.ts`.
**Honoured by.** `src/write/create.ts` stamps the `IdempotencyKey` into a single-valued extended property
and, before creating, resolves that key against the destination. The resolution is the documented one
(MS-I92): `findByIdempotencyKey` narrows with
`$filter=singleValueExtendedProperties/any(ep:ep/id eq '…' and ep/value eq '…')`, follows `@odata.nextLink`
under `microsoftLimits.maxPages`, and — because Graph does **not** echo the property back on a filtered
collection — re-reads each candidate by id with `$expand` and only accepts one whose stamp it can actually
see. An existing match returns `{ kind: "alreadyExists" }` with the remote it found. A create conflict is
resolved by reading, never by retrying blind.
**Correction (review).** The first implementation listed `…/events` with no `$filter` and no `$expand` and
scanned for the stamp in the response. On real Graph that scan can never match, so every replayed create
would have duplicated; it passed only because the fixture attached extended properties to every row it
served. The fixture now models Graph's retrieval rules (MS-I92), which is what makes this path honest.
**Proved by.** `microsoft/tests/writes/idempotent-create.test.ts :: MS-O30: a replayed create returns
alreadyExists and creates nothing`; conformance `CONF-O14`.

### MS-I30. Provenance needs a provider-durable marker as well as a UID convention

**Lesson.** Graph mints its own `iCalUId` on create, so a UID convention alone cannot recognise our own
writes. The repo checks two independent markers — a Keeper-authored `iCalUId` *and* the Keeper category —
and counts self-authored skips separately from discards so those stay zero on a healthy mirrored calendar.
**Learned from.** `providers/outlook/source/utils/fetch-events.ts`
(`parseOutlookEventsWithDiagnostics`); `core/events/identity.ts`; tests *"counts a changed event whose
iCalUId became Keeper-authored"*, *"counts a changed event the provider tagged with the Keeper category"*.
**Honoured by.** `src/decode/provenance.ts` reads the single-valued extended property first and the category
second, but the two markers do **not** carry the same authority. Only the stamp names an installation, so
only the stamp yields `{ kind: "ours", installation }`; a stamp bearing somebody else's value yields
`{ kind: "ours", installation: <theirs> }` so the reconciler can classify it as `foreignInstallation`. The
category is mailbox-wide and user-editable and every Keeper.sh installation writes the same string, so a
category with no stamp yields `{ kind: "indeterminate" }` — enough to decline mirroring, never enough to
claim the event as ours. The `iCalUId` heuristic alone remains explicitly insufficient.
`src/listing/build-feed.ts` counts `selfAuthored` only for a stamp matching *our* installation.
**Correction (review).** The category-only branch previously returned `{ kind: "ours", installation }` with
*our* id substituted — an invented internal value that made another installation's events, and any event a
user had hand-tagged, read as our own echo.
**Proved by.** `microsoft/tests/provenance/two-markers.test.ts :: MS-O31: only the stamped extended property
claims our installation; the category is indeterminate and the iCalUId proves nothing`;
`microsoft/tests/provenance/two-markers.test.ts :: MS-O31: another installation's stamp is read as its own,
never as ours`; conformance `CONF-O15`, `CONF-O16`.

### MS-I31. Range normalization happens at one seam, before the mapping and the fingerprint

**Lesson.** Graph refuses an event whose end precedes its start, and *accepts* a zero-duration timed event —
unlike Google, which rejects both. Normalizing inside the serializer instead of before reconciliation makes
the stored range, the content hash and the pushed resource disagree, and the event is replaced on every run.
**Learned from.** commit `b057d2e0` *"mirror zero-duration events Google cannot represent"*;
`providers/outlook/destination/normalize-event.ts`; `tests/providers/outlook/destination/inverted-time-range.test.ts`.
**Honoured by.** `normalize` is a protocol method, and `src/write/normalize.ts` is the only place a range is
shaped. Its output feeds the fingerprint, the mapping and the serializer identically.
**Proved by.** `microsoft/tests/writes/normalize-fixed-point.test.ts :: MS-O32: normalizing a normalized
range is the identity`; conformance `CONF-O36`.

### MS-I32. All-day values are a UTC-midnight pair, paired with `"UTC"` unconditionally

**Lesson.** An all-day value already snapped to UTC day boundaries paired with a named zone names *local*
midnight there — the previous UTC day for every zone ahead of UTC, and a different day than the zone-free
DATE that Google and CalDAV receive.
**Learned from.** commit `b057d2e0`; `providers/outlook/destination/serialize-event.ts`
(`buildOutlookDateTime`); `tests/providers/outlook/destination/all-day-zone-pairing.test.ts`.
**Honoured by.** `src/write/serialize.ts` has one unconditional all-day branch: `{ dateTime: <UTC wall>,
timeZone: "UTC" }`, and `capabilities.allDay` declares `"utcMidnightPair"` so the suite gates on it.
**Proved by.** `microsoft/tests/writes/all-day-roundtrip.test.ts :: MS-O33: an all-day range is written as a
UTC-midnight pair and reads back as the same days`; conformance `CONF-O80` family (`CONF-I80`).

### MS-I33. A zoned wall time that does not round-trip is written in UTC

**Lesson.** A repeated fall-back wall time names two instants. If our own reader would resolve the emitted
pair to a different instant, the mirrored event reads back moved and is deleted and re-created every run.
**Learned from.** commit `b057d2e0` *"name one instant when the wall clock names two"*;
`providers/outlook/destination/serialize-event.ts`;
`tests/providers/outlook/destination/wall-time-convergence.test.ts`.
**Honoured by.** `src/write/wall-time.ts` asserts its own round trip
(`resolveWallTime(instantToWallTime(v, zone), zone) === v`, both from `@keeper.sh/sync-ical`) before
choosing the zoned form, and emits UTC otherwise. It is a pure function and is swept across IANA zones.
**Proved by.** `microsoft/tests/writes/wall-time-convergence.test.ts :: MS-O34: a second-pass fall-back
instant is emitted in UTC`; `microsoft/tests/writes/wall-time-sweep.test.ts :: MS-O35: every emitted pair
reads back as the instant it was built from`.

### MS-I34. Judge a range by the instant it names, and use one window predicate everywhere

**Lesson.** A zero-duration or inverted range fails a half-open `endTime`-based window test, so a
zero-duration event sitting exactly on `timeMin` produced no operation on any run. Four diverged copies of
the predicate existed.
**Learned from.** commit `b057d2e0` *"apply one degenerate-aware window predicate at every layer"*;
`core/events/time-range.ts` (`overlapsTimeWindow`).
**Honoured by.** `src/window/membership.ts` exports `withinMicrosoftWindow: WindowMembership`, it is passed
to `runConformance`, and a hygiene test asserts no other file computes window membership.
**Proved by.** `microsoft/tests/hygiene/one-predicate.test.ts :: MS-H2: only one module decides window
membership`; conformance `CONF-O35`, `CONF-O36`.

### MS-I35. MailboxConcurrency is 4, it is reported as a 503 as well as a 429, and `$batch` does not raise it

**Lesson.** Graph reports mailbox concurrency throttling as `503` with `Retry-After`, not only as `429`. A
handler that special-cases 429 hammers the service. `$batch` executes at most four requests in parallel for
the same mailbox internally, so a batch of twenty buys nothing but worse failure attribution.
**Learned from.** `providers/outlook/shared/throttle.ts` (`isThrottleStatus`, the only comment in the file,
which cites the limit); `https://learn.microsoft.com/en-us/graph/throttling-limits`; Microsoft Q&A on
MailboxConcurrency (verified 2026-08-16).
**Honoured by.** `capabilities.throttleSignals` declares both `{429, retryAfter}` and `{503, retryAfter}`,
`capabilities.quotaScope` is `"perMailbox"`, and `src/client/semaphore.ts` caps permits per mailbox at
`dependencies.mailboxConcurrency` — a constructor argument, defaulted from `microsoftLimits`, never a
constant buried in a helper. Cross-mailbox work is not serialised.
**Proved by.** `microsoft/tests/lockups/mailbox-concurrency.test.ts :: MS-L1: in-flight requests to one
mailbox never exceed four, and a second mailbox is not blocked`;
`microsoft/tests/errors/throttle-classification.test.ts :: MS-L2: a 503 with Retry-After classifies as
throttled, exactly like a 429`.

### MS-I36. `Retry-After` may be seconds or an HTTP-date, and it must be clamped

**Lesson.** Both forms occur. An unclamped `Retry-After` is an await with no ceiling — a lockup, not a
politeness measure. The repo clamps to 0..64s.
**Learned from.** `providers/outlook/shared/throttle.ts` (`MAX_RETRY_AFTER_MS = 64_000`);
`core/utils/backoff.ts`.
**Honoured by.** `src/errors/retry-after.ts` parses both forms against the *injected* clock and clamps to
`microsoftLimits.retryAfterCeilingMs`; the value is then bounded again by the caller's `RetryBudget`.
**Proved by.** `microsoft/tests/lockups/retry-after-clamp.test.ts :: MS-L3: a Retry-After of 100000 seconds
and a far-future HTTP-date both clamp to the ceiling`;
`microsoft/tests/lockups/retry-after-clock.test.ts :: MS-L4: an HTTP-date Retry-After is measured on the
injected clock, never on Date.now`.

### MS-I37. Every retry path has a provable ceiling, and the sleep is abortable and rejects on abort

**Lesson.** A retry loop with no ceiling is a wedged worker. A sleep that resolves on abort leaves the
worker holding its lease through the whole ladder.
**Learned from.** `core/utils/backoff.ts` (`createAbortableTimer` / `abortableSleep`); tests *"retries a
MailboxConcurrency 503 before giving up on the occurrence"*, *"reports an occurrence that stays throttled
through every retry"*, *"aborts a pending Graph event creation/deletion/listing"*.
**Honoured by.** `src/client/backoff.ts` runs at most `context.retryBudget.maxAttempts` attempts over
`dependencies.clock.sleep`, which is built on `setTimeout` and rejects with `signal.reason`.
**Proved by.** `microsoft/tests/lockups/retry-ceiling.test.ts :: MS-L5: a permanently throttled request
stops at the budget and makes exactly maxAttempts transport calls`;
`microsoft/tests/lockups/abortable-sleep.test.ts :: MS-L6: aborting during a backoff sleep rejects and
clears the timer`.

### MS-I38. Every await on Graph has a deadline, and a timeout is not a caller abort

**Lesson.** Default paging plus a 5s default timeout produced production failures; the repo moved to an
explicit 30s timeout and distinguishes its own timeout (recorded as a provider condition) from a caller
abort (recorded as not attempted), so a user-cancelled sync is not counted as a provider failure.
**Learned from.** commit `7bd659df` *"limit page size for outlook, and increase timeout to 30s"*;
`providers/outlook/source/utils/fetch-events.ts` (`REQUEST_TIMEOUT_MS`, `isRequestTimeoutError` with
`!options.signal?.aborted`).
**Honoured by.** `src/client/deadline.ts` composes the caller's `signal` with the operation deadline; the
resulting rejection carries which one fired. An abort maps to `{ kind: "notAttempted", reason: "aborted" }`
and a spent deadline to `{ kind: "notAttempted", reason: "budgetExhausted" }`, so a user-cancelled sync and
a provider that never answered stay distinguishable without either being charged as a provider failure.
**Proved by.** `microsoft/tests/lockups/deadline.test.ts :: MS-L7: a request that never resolves rejects at
the deadline`;
`microsoft/tests/lockups/abort-vs-timeout.test.ts :: MS-L8: an aborted request is aborted and a timed out
request is budgetExhausted`;
`microsoft/tests/lockups/every-verb-deadline.test.ts :: MS-L9: listCalendars, listChanges and write each
reject against a stub that never resolves`.

### MS-I39. Pagination is bounded twice: a page ceiling and a repeated-link detector

**Lesson.** Microsoft has an open, service-labelled bug where a recurring master expanding past
`odata.maxpagesize` returns a `nextLink` that cycles over duplicate pages forever. The repo's own Outlook
adapter has two bare `while (nextLink)` loops with no ceiling and no progress check.
**Learned from.** `https://github.com/microsoftgraph/msgraph-sdk-dotnet/issues/3070` (verified 2026-08-16);
`providers/outlook/source/utils/fetch-events.ts`.
**Honoured by.** `src/listing/paginate.ts` carries `maxPages` from `microsoftLimits`, a `Set` of links
already walked, and one deadline over the whole loop. Both exits produce `partial` or `cursorLost`, never a
completed `delta` — so the loop-breaker structurally cannot cause a deletion.
**Proved by.** `microsoft/tests/lockups/page-ceiling.test.ts :: MS-L10: a nextLink that never changes ends
the walk at the ceiling`;
`microsoft/tests/lockups/repeated-link.test.ts :: MS-L11: a nextLink already walked ends the walk below the
ceiling`;
`microsoft/tests/lockups/loop-deadline.test.ts :: MS-L12: pages that each finish under the per-request
deadline still end at the loop deadline`;
`microsoft/tests/cursor/ceiling-is-not-delta.test.ts :: MS-O36: a walk stopped by either bound never returns
a delta`.

### MS-I40. Cap the page size explicitly

**Lesson.** Default paging was itself a source of production failures; the repo sets
`Prefer: odata.maxpagesize=50`.
**Learned from.** commit `7bd659df`; `https://learn.microsoft.com/en-us/graph/delta-query-events` (verified
2026-08-16: the `Prefer: odata.maxpagesize={x}` header).
**Honoured by.** `microsoftLimits.pageSize` is `50` as an `as const`, rendered by `src/client/prefer.ts`.
**Proved by.** `microsoft/tests/hygiene/prefer-headers.test.ts :: MS-H3: every listing request carries the
declared Prefer set`.

### MS-I41. A permit or lease is released when the body throws, and when it aborts

**Lesson.** A lock released only on the happy path is the repo's recurring hang. Postgres advisory locks are
taken inside a transaction so release is structural, not a happy-path unlock.
**Learned from.** `core/source/ingest-lock.ts`; `tests/core/source/ingest-lock.test.ts`.
**Honoured by.** `src/client/semaphore.ts` releases in `finally`, on the throwing path and on the aborted-
while-queued path, and an aborted waiter rejects rather than being dropped — its slot is not lost.
**Proved by.** `microsoft/tests/lockups/permit-release.test.ts :: MS-L13: a permit is released when the body
throws`;
`microsoft/tests/lockups/queued-abort.test.ts :: MS-L14: a waiter aborted while queued rejects and frees its
slot for its successor`; conformance `CONF-L*` via `leaseReleasedOnThrow`.

### MS-I42. Multi-key acquisition is in a canonical order

**Lesson.** Two ingests acquiring overlapping calendar locks in opposite orders deadlock. The repo sorts and
de-duplicates lock ids.
**Learned from.** `core/source/ingest-lock.ts`.
**Honoured by.** `src/client/semaphore.ts` acquires a sorted, de-duplicated key list.
**Proved by.** `microsoft/tests/lockups/ordered-keys.test.ts :: MS-L15: two callers acquiring the same two
keys in opposite orders both complete`; conformance obligation `concurrentSameKeyDoesNotDeadlock`.

### MS-I43. A single-flight leader's failure reaches every follower

**Lesson.** The losing waiter must inherit the leader's rejection, and the coordinator must delete its own
entry only if it still owns it — otherwise a later flight is deleted by an earlier one's `finally`.
**Learned from.** `core/oauth/refresh-coordinator.ts`; `tests/core/oauth/refresh-coordinator.test.ts`.
**Honoured by.** `src/client/single-flight.ts` keys by listing scope and by subscription key, attaches a
`finally` that compares identity before deleting, and fans the rejection out to every follower.
**Proved by.** `microsoft/tests/lockups/single-flight.test.ts :: MS-L16: a leader's failure rejects every
follower and leaves none pending`;
`microsoft/tests/lockups/single-flight-ownership.test.ts :: MS-L17: a settled flight does not delete its
successor's entry`; conformance obligation `followerRejectsWhenLeaderFails`.

### MS-I44. Telemetry is accumulated locally and emitted by the caller that owns the context

**Lesson.** A coalesced body runs in whichever async context first created the promise, so logging inside it
lands on a foreign wide event.
**Learned from.** `core/oauth/refresh-coordinator.ts`; `core/sync-engine/ingest.ts` (`measureDiff`).
**Honoured by.** The adapter emits nothing. Diagnostics are returned as data on the listing and on the write
outcome, and the caller records them.
**Proved by.** `microsoft/tests/hygiene/no-logging.test.ts :: MS-H4: no module imports a logger or writes to
console`; conformance `CONF-I24` behaviour via `followerRejectsWhenLeaderFails`.

### MS-I45. Quota is acquired inside the retried operation

**Lesson.** Acquiring the permit outside the retry holds it across every backoff sleep, so four retrying
requests wedge the whole mailbox.
**Learned from.** `LEARNINGS.md` entry 23, `GOOG-I31`.
**Honoured by.** `src/client/request.ts` orders the seam `gate -> retry( permit -> deadline -> call )`, so a
backoff sleep holds no permit.
**Proved by.** `microsoft/tests/lockups/quota-inside-retry.test.ts :: MS-L18: a backoff sleep holds no
mailbox permit`.

### MS-I46. Every response is read or explicitly cancelled

**Lesson.** `deleteEvents` calls `await response.body?.cancel?.()` before recording success. An undrained
body leaks a connection out of the pool and eventually wedges the worker under bulk deletes. This is a
lockup-class defect, not a tidiness one.
**Learned from.** `providers/outlook/destination/provider.ts` (`deleteEvents`).
**Honoured by.** `src/client/raw-response.ts` is the only place a raw `Response` is handled, and it either
reads the body or cancels it on every path.
**Proved by.** `microsoft/tests/lockups/response-drain.test.ts :: MS-L19: a delete whose body is never read
cancels the stream`.

### MS-I47. The SDK's own defaults are a lockup, and are switched off explicitly

**Lesson.** `@microsoft/microsoft-graph-client` ships a middleware chain with its own retry handler and
redirect handler. Leaving them on means two nested retry ladders with two ceilings, and a redirect chain
with no bound — and the adapter's own ceiling test then proves nothing.
**Learned from.** `https://github.com/microsoftgraph/msgraph-sdk-javascript` middleware documentation
(verified 2026-08-16); `GOOG-I38`, the identical lesson for `@googleapis/calendar`.
**Honoured by.** `src/client/graph-client.ts` builds the client with an explicit middleware chain: the
custom `AuthenticationProvider`, the injected `fetch`, and nothing that retries or redirects. Retries belong
to `src/client/backoff.ts` alone.
**Proved by.** `microsoft/tests/hygiene/sdk-defaults.test.ts :: MS-H5: a 429 produces exactly the adapter's
own attempt count, so no SDK retry handler is active`.

### MS-I48. Failures are classified by discriminant at one boundary, never by message text anywhere

**Lesson.** Matching error strings breaks on the next service message change, and the caller then inspects
raw status codes in five places.
**Learned from.** `LEARNINGS.md` entry 19; `providers/outlook/push/subscription.ts`
(`GraphSubscriptionError.channelGone` / `.duplicate`).
**Honoured by.** `src/errors/graph-error.ts` decodes `unknown` into `{ status, code, retryAfter }` totally;
`src/errors/classify.ts` maps `(status, code, operation)` onto an `as const` union
`gone | duplicate | throttled | authRequired | notFound | conflict | unsupported | transport`;
`src/errors/to-provider-failure.ts` switches over it exhaustively with `assertNever`. No other module reads
a status code.
**Proved by.** `microsoft/tests/errors/classification.test.ts :: MS-O37: every documented Graph error shape
classifies by discriminant`;
`microsoft/tests/errors/hostile-bodies.test.ts :: MS-L20: an error body that is not the documented shape
still classifies and never throws`;
`microsoft/tests/hygiene/no-status-codes.test.ts :: MS-H6: no module outside src/errors reads a status
code`.

### MS-I49. 410 and 404 mean different things on different verbs, and a 404 on delete is success

**Lesson.** Retrying or failing a delete whose target is already gone puts the reconciler in a loop it can
never exit. A 404 on renewal means the subscription is gone; a 429 does not.
**Learned from.** `providers/outlook/destination/provider.ts` (`status !== HTTP_STATUS.NOT_FOUND`);
`providers/outlook/push/subscription.ts` (`deregister`, and the `channelGone` classification).
**Honoured by.** `classify.ts` takes the `OperationName` as an argument, and `src/write/delete.ts` maps both
404 and 410 to `{ kind: "alreadyAbsent" }`.
**Proved by.** `microsoft/tests/errors/per-verb-gone.test.ts :: MS-O38: a 410 on listChanges is cursorLost
and a 410 on delete is alreadyAbsent`;
`microsoft/tests/writes/delete-idempotent.test.ts :: MS-O39: deleting an absent event is a successful
no-op`.

### MS-I50. Cancellation is never a result value

**Lesson.** Both `pushEvents` and `deleteEvents` check `config.signal?.aborted` in their catch and rethrow;
without it a cancelled sync is recorded as N genuine provider failures and drives the calendar into backoff.
**Learned from.** `providers/outlook/destination/provider.ts` (both catch blocks).
**Honoured by.** An abort produces `{ kind: "notAttempted", reason: "aborted" }` at the seam and is never
folded into a per-item failure count.
**Proved by.** `microsoft/tests/lockups/abort-before-first-call.test.ts :: MS-L21: an abort before the first
request is notAttempted with zero transport calls`.

### MS-I51. Every discard is counted, per run, split by reason, and carries no customer content

**Lesson.** The whole `*-telemetry` test family exists because events vanished in production and nobody
could tell whether the feed, the parser or the diff ate them. Identifier lists must be a capped sample
beside an exact uncapped total, or the wide event is truncated and takes the counters with it. And the
push-echo module deliberately carries only booleans and lengths out of memory.
**Learned from.** `core/sync-engine/ingest.ts` (`DiscardedSourceEventCounts`, `WIDE_EVENT_LIST_LIMIT`);
`core/events/push-echo.ts` module comment; commit `03f4b7fb`.
**Honoured by.** `src/listing/diagnostics.ts` builds the protocol's `BoundedSample` (`sample` plus exact
`total`) for `withheld`, `selfAuthored` and `unrepresentable` separately, from identifiers only.
**Proved by.** `microsoft/tests/listing/diagnostics-bounds.test.ts :: MS-O40: samples are capped beside an
exact total`;
`microsoft/tests/listing/no-content-in-diagnostics.test.ts :: MS-O41: no event title, description or
location reaches diagnostics`; conformance `CONF-O38`, `CONF-O39` family.

### MS-I52. Every discard test is paired with a convergence test

**Lesson.** A discard that is correct once but churns forever is the failure mode that actually reached
production. Round-tripping the same feed twice must be no work at all — which is doubly load-bearing here,
because Outlook rewrites bodies, so a naive write-read-compare manufactures an infinite update loop.
**Learned from.** `tests/ics/utils/ics-superseded-slot-telemetry.test.ts` *"settles without churning the
surviving row over repeated polls"*; `interpret-full-day-recurrence.test.ts` *"answers the same way when the
same feed is ingested twice"*.
**Honoured by.** Change detection runs over the canonical projection in `src/canonical.ts`, never over raw
provider strings, and every `MS-O` discard test has a paired second-run assertion.
**Proved by.** `microsoft/tests/writes/convergence.test.ts :: MS-O42: a second sync after a write is a
no-op`;
`microsoft/tests/listing/discard-convergence.test.ts :: MS-O43: the same page ingested twice discards the
same identities and changes nothing`; conformance `CONF-O9`, `CONF-O30`.

---

## Not applicable to sync-microsoft

### MS-I53. RFC 5545 nominal versus exact DURATION — NOT APPLICABLE in form, adopted in rule

RFC 5545 §3.3.6 distinguishes nominal durations (weeks and days, added in wall time, so a day across a DST
transition is 23 or 25 hours) from exact ones. Graph has no `DURATION` property: an event always states an
explicit `start` and `end`. The *sibling* rule does apply and is adopted at MS-I33 and MS-I19: a recurring
series is expanded by Graph itself, and any occurrence whose zone semantics we cannot resolve is withheld
rather than re-derived. `OccurrenceDuration` in the protocol still carries the `nominal` arm, and
`src/decode/recurrence.ts` populates it from an all-day master so a downstream consumer is not told an
all-day series is an exact-second one.
Learned from `packages/calendar/src/ics/utils/recurrence-duration.ts`.

### MS-I54. iCalendar text robustness — NOT APPLICABLE

Lenient property-level parsing, VTIMEZONE building and synthesis, BOM stripping, line folding measured in
UTF-8 octets, and non-compliant date coercion are all properties of an iCalendar byte stream. Graph's wire
format is JSON and RFC 5545 never appears on it. Recorded rather than omitted because the review verifies
ledger completeness, not only its hits.
Learned from `packages/sync-kit/ical/src/text/**`, `packages/calendar/src/ics/utils/lenient-parser.ts`.

### MS-I55. The two-probe wall-time premise and the IANA sweeps — ADOPTED BY REUSE, not reimplemented

The premise (the offset applying to a wall time is one of the two the zone is in a day either side of it; in
a fold choose the earlier instant, in a gap shift forward by the transition size) is proven across all ~445
IANA zones in `packages/sync-kit/ical/tests/zone/sweeps/`. sync-microsoft imports `resolveWallTime` and
`instantToWallTime` from `@keeper.sh/sync-ical` rather than porting them, so the premise tests are not
duplicated — but MS-I33's round-trip sweep runs here, because the *emission* decision is this package's.
Learned from `packages/calendar/src/ics/utils/timezone-instant.ts` and the wall-time sweeps.

### MS-I56. Remote I/O outside database transactions, and Postgres advisory locks — NOT APPLICABLE in mechanism

This package owns no storage and opens no transaction. The *shape* is adopted at MS-I41: release is
structural, not a happy-path unlock. A hygiene test asserts no database import.
Learned from `core/source/ingest-lock.ts`, `core/sync-engine/ingest.ts`.

### MS-I57. Superseded-run suppression — NOT APPLICABLE here, enforced at the seam it belongs to

"A superseded run must discard its fetch without flushing, and must never write the sync token" is a
property of the caller that owns the write transaction. This adapter contributes the half it can: a cursor
carries the scope fingerprint that minted it (MS-I5), and an in-process frontier refuses a cursor older than
one already advanced, before the network.
Learned from `core/sync-engine/ingest.ts` (`isCurrent()`), `tests/core/sync-engine/ingest-superseded.test.ts`.

### MS-I58. Delta-window pruning — NOT APPLICABLE, and deliberately so

"A delta source needs window pruning that a snapshot source must not have" is a reconciler rule; getting the
adapter's filter and the pruner's predicate out of agreement produces a permanent add/delete oscillation.
The adapter's contribution is MS-I34: one exported window predicate, handed to the reconciler and to the
conformance suite, so there is only one predicate to disagree with.
Learned from `core/sync-engine/ingest.ts` (`getNonRecurringStoredEventIdsOutsideWindow`);
`tests/core/sync-engine/ingest-convergence.test.ts`.

### MS-I59. Recurrence expansion budgets — NOT APPLICABLE in v1

Graph expands series server-side via `/instances`, so this package never expands an RRULE. The paired rule —
a withheld series is withheld from *ingestion* only and never from the removal computation — is adopted at
MS-I14 and MS-I19.
Learned from `core/sync-engine/ingest.ts` (`buildSourceEventStateIdsToRemove`).

### MS-I60. `$batch` — NOT APPLICABLE in v1

`$batch` is rejected for the first version: Graph runs at most four requests in parallel per mailbox
internally, so a batch of twenty buys no parallelism and makes per-item failure attribution strictly worse.
Recorded so its absence reads as a decision.
Learned from `https://learn.microsoft.com/en-us/graph/throttling-limits` and the MailboxConcurrency answers.

---

## Dependencies taken and rejected

### MS-I61. Taken: `@microsoft/microsoft-graph-client@3.0.7`

The official JavaScript client. Its real value is the one-method `AuthenticationProvider` interface
(`getAccessToken(): Promise<string>`), which is exactly the seam we need since we own the token lifecycle,
plus a middleware chain we can compose explicitly. Runtime dependencies are `tslib` and `@babel/runtime`.
**Accepted risk, recorded rather than hidden:** 3.0.7 was published 2023-09-19 (verified against the npm
registry 2026-08-16). "Official" and "actively maintained" are different claims. The mitigation is MS-I47
and MS-I48: the client is configured with an explicit middleware chain, and every raw status, header and
error shape the adapter depends on is decoded at our own boundary, so replacing the client is a one-file
change.

### MS-I62. Taken: `@microsoft/microsoft-graph-types@2.43.1`

Types only, zero runtime dependencies, published 2025-10-03. Hand-rolled response interfaces are exactly
where `as` creeps back in, so this dependency directly serves the no-type-assertions rule. The nullable
fields of MS-I18 are declared by it.

### MS-I63. Taken: `@keeper.sh/sync-protocol` (workspace)

The types this package implements. Never redefined here.

### MS-I64. Taken: `@keeper.sh/sync-ical` (workspace), imported as values in exactly two files

`resolveZoneIdentifier`, `normalizeZoneIdentifier`, `windowsZones`, `resolveWallTime` and
`instantToWallTime`. The full CLDR windowsZones table and the two-probe wall-time algorithm are years of
this team's work and are already swept across every IANA zone; re-deriving them for Graph would be the
single most expensive mistake available. The value import is confined to `src/decode/zone.ts` and
`src/write/wall-time.ts`, and a hygiene test enforces that.

### MS-I65. Taken (dev): `@keeper.sh/sync-conformance` (workspace)

The acceptance gate.

### MS-I66. Rejected: `@azure/identity`

We already own the token lifecycle — refresh, storage and the single-flight coordinator all live in the
existing codebase. `@azure/identity` would take that over, drag in MSAL, and put a second refresh path
beside ours. The custom `AuthenticationProvider` of MS-I61 is a five-line adapter over the tokens we hold.

### MS-I67. Rejected: `@microsoft/msgraph-sdk-javascript` (the Kiota successor)

Still `1.0.0-preview` with nine transitive dependencies. Not acceptable on a write path to real calendars.
Re-evaluate when it reaches a stable major.

### MS-I68. Rejected: a hand-rolled `fetch` wrapper over the REST API

Zero dependencies is explicitly not a goal here. The client gives us the auth seam, request building and
`$skiptoken`/`$deltatoken` URL handling for free, and we keep the raw `Response` anyway via
`src/client/raw-response.ts`.

### MS-I69. Rejected: `zod` / `arktype` re-validation of SDK responses

The types package plus total decoders that return typed reasons (MS-I15) give the same safety without a
runtime schema layer, and a schema failure would be a throw where the design demands a counted withhold.

### MS-I70. Rejected: `ical.js`, `ts-ics`, `rrule`, `tsdav`, `node-ical`

Wrong protocol. Graph is JSON, not iCalendar and not CalDAV. Recurrence travels as
`patternedRecurrence`, declared to the protocol as `recurrenceWrite: "providerNative"` and passed through
opaquely, so no RRULE engine is needed.

### MS-I71. Rejected: `temporal-polyfill` / `@js-temporal/polyfill`

`Temporal` is not available in the Bun version this repo runs, so the polyfill is a real runtime dependency.
`@keeper.sh/sync-ical`'s `Intl`-based helpers already solve instant/wall-time and are proven by the sweeps.

### MS-I72. Process: Bun, vitest, and never `Bun.sleep`

Tests run with `bun x --bun vitest run`, never bare `bun test`. `Bun.sleep` is a native primitive that
`vi.useFakeTimers` cannot patch, so every delay in this package is `setTimeout` on the injected clock — a
lesson that already cost this team CI time. `AbortSignal.timeout` is likewise not patched by fake timers, so
deadlines are measured on `dependencies.clock`, never on the ambient one. Hashing arrives as
`dependencies.hash` on **both** halves of every hash contract — `clientStateHash` and `verifyClientState`
alike (MS-I75) — so the package has no module-level side effect and no ambient hasher. The one remaining
`node:crypto` import is `timingSafeEqual`, a pure comparison primitive with no configuration to inject;
`microsoft/tests/push/constant-time.test.ts :: MS-P23: the module reaches for no ambient hasher of its own`
pins that nothing else creeps back in.

---

## Push and change notifications

### MS-I73. The validation handshake is answered before anything else, verbatim, and cannot throw

**Lesson.** Graph's handshake must return the URL-decoded token, as `text/plain`, with 200, within ten
seconds. It is a GET or POST on the same notification URL, detected purely by the presence of
`?validationToken`, and it must be answered before any auth or config check. The token is bounded and never
escaped into anything but a plain-text body. `lifecycleNotificationUrl` is validated the same way, so two
validation requests arrive when the two URLs are the same.
**Learned from.** `providers/outlook/push/receiver.ts`; `services/api/src/utils/push-notifications/handle-webhook.ts`
(`handshakeResponse`, `x-content-type-options: nosniff`, `PUSH_VALIDATION_TOKEN_MAX`);
`https://learn.microsoft.com/en-us/graph/change-notifications-delivery-webhooks` (verified 2026-08-16).
**Honoured by.** `src/push/receiver.ts` exports a pure, synchronous `decodeGraphPush` returning
`{ kind: "validation" } | { kind: "notification" } | { kind: "rejected", reason }`, so a handshake cannot be
confused with a notification and neither can throw.
**Proved by.** `microsoft/tests/push/handshake.test.ts :: MS-P1: the validation token is decoded exactly
once and returned verbatim for a hostile-looking token`;
`microsoft/tests/push/handshake-first.test.ts :: MS-P2: a handshake is answered without consulting any
stored channel`.

### MS-I74. A notification is a trigger, never data, and never a source of calendar identity

**Lesson.** The receiver deliberately sets `presentedResourceId: null` for Graph and resolves the calendar
from the stored channel row keyed by `subscriptionId`. Rich notifications are the tempting exception: the
carried resource is a hint that triggers a re-read, never the authoritative event — which is the same rule as
"Outlook rewrites what you write".
**Learned from.** `providers/outlook/push/receiver.ts`; test *"never exposes a calendar identifier from the
resource path"*; `https://learn.microsoft.com/en-us/graph/change-notifications-with-resource-data`.
**Honoured by.** `decodeGraphPush` emits a claim carrying the subscription id and the client state only.
`src/push/resource-data.ts` types the carried resource as `RichHint`, which has no path into
`RemoteEvent`.
**Proved by.** `microsoft/tests/push/no-identity-leak.test.ts :: MS-P3: no calendar identifier is derived
from the resource path`;
`microsoft/tests/push/rich-hint.test.ts :: MS-P4: a rich notification's resource cannot be converted into a
RemoteEvent`.

### MS-I75. `clientState` is verified per claim, in constant time, against a stored hash

**Lesson.** A batch can span several subscriptions, so one bad secret must reject only its own claim, not
the batch. Max `clientState` length is 128 characters, which a 32-byte hex secret fits at 64.
**Learned from.** `core/source/push-secret.ts` (sha256 + `timingSafeEqual`); `handle-webhook.ts`
(`resolveClaimChannel`); tests *"verifies a lifecycle element's client state like any other"*, *"parses a
batch spanning two subscriptions into one claim per entry"*;
`https://learn.microsoft.com/en-us/graph/api/resources/subscription` (verified 2026-08-16, clientState max
128).
**Honoured by.** `src/push/secret.ts` exports `clientStateHash` to mint the stored value and
`verifyClientState` to compare a presented one against it in constant time; **both take the host's `hash` as
an argument**, so mint and verify are provably the same function. `receiver.ts` decodes a batch into one
claim per entry, lifecycle entries included, each carrying its own `presentedClientState`; the caller applies
`verifyClientState` per claim, because the adapter owns no channel storage (MS-I71) and so cannot know which
stored hash a claim belongs to.
**Correction (review).** This entry previously claimed the receiver performed the verification and rejected
a request when every claim failed. It does not, and no code did; the accurate division of labour is the one
above. Separately, `verifyClientState` used to re-hash with a module-private `Bun.CryptoHasher`, so any host
injecting a non-sha256-hex `hash` would have had every notification silently rejected — push would have gone
deaf with no error anywhere.
**Proved by.** `microsoft/tests/push/client-state.test.ts :: MS-P5: one bad client state rejects its own
claim and not the batch`;
`microsoft/tests/push/constant-time.test.ts :: MS-P6: verification compares hashes, never the plaintext`;
`microsoft/tests/push/constant-time.test.ts :: MS-P22: the host's own hash mints and verifies the same
secret`;
`microsoft/tests/push/constant-time.test.ts :: MS-P23: the module reaches for no ambient hasher of its own`.

### MS-I76. Lifecycle events are three distinct outcomes and must not be collapsed

**Lesson.** `reauthorizationRequired` marks the channel and triggers no ingest; `subscriptionRemoved` marks
it removed *and* schedules an ingest; `missed` schedules an ingest *without* resetting the sync token.
Treating `missed` as a token reset throws away a valid delta cursor for no reason.
**Learned from.** `services/api/src/utils/push-notifications/handle-webhook.ts` (`applyLifecycleClaim`);
`services/api/tests/routes/api/webhook/outlook.test.ts` *"recovers missed notifications without resetting
the sync token"*.
**Honoured by.** `src/push/lifecycle.ts` switches over an `as const` literal union with `assertNever`, and
each arm's effect on the cursor is an explicit field of its result.
**Proved by.** `microsoft/tests/push/lifecycle.test.ts :: MS-P7: missed schedules an ingest and leaves the
cursor untouched`;
`microsoft/tests/push/lifecycle-exhaustive.test-d.ts :: MS-P8: a new lifecycle event does not typecheck
until it is handled`.

### MS-I77. Subscription lifetime is a property of the (resource, includeResourceData) pair

**Lesson.** Graph's maximum for Outlook `event` is 10,080 minutes (under seven days), and it collapses to
1,440 minutes (under one day) for rich notifications with `includeResourceData: true`. Any expiry under 45
minutes is silently raised to 45. Turning resource data on without dropping the lifetime constant makes
every create fail.
**Learned from.** `core/source/push-provider-profile.ts` (`GRAPH_SUBSCRIPTION_MAX_LIFETIME_MS`,
`PROVIDER_LIFETIME_SAFETY_MS`); `https://learn.microsoft.com/en-us/graph/api/resources/subscription`
(verified 2026-08-16: the lifetime table and the 45-minute floor).
**Honoured by.** `src/push/profile.ts` holds an `as const` map keyed by the pair, not a single constant, and
clamps a requested expiry to `maxLifetime - safetyMargin`. Basic notifications are the default; rich ones
are opt-in and select the shorter lifetime by construction.
**Proved by.** `microsoft/tests/push/lifetime.test.ts :: MS-P9: enabling resource data selects the 1440
minute lifetime`;
`microsoft/tests/push/lifetime-floor.test.ts :: MS-P10: an expiry under 45 minutes is raised before the
request`.

### MS-I78. Graph renews by extending, and renewals are staggered deterministically

**Lesson.** Graph renews with `PATCH expirationDateTime` while Google renews by recreating; the two
semantics must stay apart. Renewal expiries are staggered across a quarter of the lifetime so a fleet does
not renew in one thundering herd. A 404 or 410 on renewal means gone — re-register; a 429 does not. A 409 on
create means the `(changeType, resource)` pair already exists, which is a distinguishable duplicate, not a
generic failure.
**Learned from.** `providers/outlook/push/subscription.ts` (`GraphSubscriptionError.channelGone` /
`.duplicate`); `core/source/push-provider-profile.ts` (`resolveStaggerPeriodMs`); tests *"marks a vanished
subscription as gone so the caller can re-register"*, *"does not mark a throttled renewal as gone"*,
*"surfaces a 409 as a distinguishable duplicate outcome"*.
**Honoured by.** `src/push/subscription.ts` exposes `registerSubscription`, `renewSubscription` (a PATCH),
`deleteSubscription` and `listSubscriptions`, each returning `Result` over the classified union of MS-I48.
`src/push/profile.ts` derives the stagger from `dependencies.randomFraction` seeded per channel, so it is
deterministic per calendar.
**Proved by.** `microsoft/tests/push/renewal.test.ts :: MS-P11: a 404 on renewal is gone and a 429 is not`;
`microsoft/tests/push/duplicate.test.ts :: MS-P12: a 409 on create is a duplicate outcome, not a transport
failure`;
`microsoft/tests/push/stagger.test.ts :: MS-P13: two channels of the same lifetime renew at different
instants`.

### MS-I79. Drift reconciliation owns URLs by exact match, and never touches this tick's own work

**Lesson.** Graph can list subscriptions, so reconciliation is possible and necessary — but it must never
delete a subscription registered during the same tick, and prefix matching would delete a sibling
deployment's subscription whose `notificationUrl` merely extends ours.
**Learned from.** `tests/core/source/manage-push-channels.test.ts` *"never deletes a subscription registered
during the same tick"*, *"leaves a sibling deployment's subscription alone when its url extends ours"*;
`providers/outlook/push/subscription.ts` (`listOutlookSubscriptions`).
**Honoured by.** `src/push/reconcile.ts` decides ownership by exact URL match or a proper path-segment
boundary, and takes the tick start instant as an argument so anything created after it is excluded.
**Proved by.** `microsoft/tests/push/reconcile.test.ts :: MS-P14: a sibling url that extends ours is not
ours`;
`microsoft/tests/push/reconcile-tick.test.ts :: MS-P15: a subscription created after the tick started is
never deleted`.

### MS-I80. A calendar-scoped subscription needs the provider account id, and its absence is a reported refusal

**Lesson.** A calendar-scoped Graph subscription needs the provider account id in the resource path
(`/users/{providerAccountId}/calendars/{id}/events`). An account missing that id must be withheld from
registration with an attributed reason, never registered against `/me`, which binds the subscription to
whichever identity the token happens to carry.
**Learned from.** `core/source/push-provider-profile.ts` (`requiresProviderAccountId`); commits `491d0cdd`,
`c9592879`; tests *"withholds an Outlook calendar whose account carries no provider account id"*,
*"attributes a withheld calendar to the reason that withheld it"*.
**Honoured by.** `src/push/subscription.ts` takes a `SubscriptionScope` that cannot be constructed without
the account id, so `/me` is unspellable, and the caller receives a typed refusal carrying the reason.
**Proved by.** `microsoft/tests/push/scope-required.test-d.ts :: MS-P16: a subscription scope without a
provider account id does not typecheck`;
`microsoft/tests/push/scope-refusal.test.ts :: MS-P17: a calendar with no provider account id is withheld
with its reason`.

### MS-I81. The receiver persists and returns 202; it never does work inline

**Lesson.** Graph expects a 2xx within three seconds or it retries for four hours; more than 10% slow
responses in a ten-minute window marks the endpoint "slow" (a ten-minute delivery delay) and more than 15%
marks it "drop", at which point notifications are lost unrecoverably.
**Learned from.** `services/api/src/utils/push-notifications/handle-webhook.ts` (`readBoundedBody`,
`claimPushAdmission`, `ACCEPTED_STATUS`);
`https://learn.microsoft.com/en-us/graph/change-notifications-delivery-webhooks` (verified 2026-08-16).
**Honoured by.** `decodeGraphPush` is pure and synchronous and takes an already-bounded body, so a hostile
payload cannot exhaust the process and nothing in the decode path can await.
**Proved by.** `microsoft/tests/push/bounded-body.test.ts :: MS-L22: an oversized notification body is
refused before parsing`;
`microsoft/tests/push/synchronous.test.ts :: MS-L23: decoding performs no await and arms no timer`.

---

## The test id scheme

`MS-O*` is the overwrite family, `MS-L*` the lockup family, `MS-P*` the push family and `MS-H*` the hygiene
family, mirroring the conformance suite's own `CONF-O*`/`CONF-L*` split and the sibling `GOOG-*` scheme.
Each id appears verbatim at the start of the test name that proves it and in the **Proved by** line of the
entry it enforces, so `microsoft/tests/hygiene/ledger-citations.test.ts` walks this section against the suite
mechanically. `MS-C1` is the conformance gate's own selection check.

## Module map

```
src/index.ts                        the public surface and nothing else
src/capabilities.ts                 microsoftCapabilities: the as const Capabilities<"microsoft">
src/limits.ts                       microsoftLimits as const: page size, page ceiling, concurrency, clamps
src/contract.ts                     createMicrosoftContract -> ProviderContract<"microsoft">
src/provider.ts                     createMicrosoftProvider -> CalendarProvider<"microsoft">
src/dependencies.ts                 MicrosoftDependencies: graph, clock, gate, hash, installation, zones
src/internals.ts                    assembles semaphore, seam, single flight and cursor frontier once
src/conformance-obligations.ts      the seven ConformanceObligation implementations
src/canonical.ts                    the sorted-key encoder every fingerprint is built from
src/fingerprint.ts                  microsoftFingerprintContract and the injected-hash fingerprint

src/client/graph-client.ts          Client.initWithMiddleware with an explicit chain (MS-I47)
src/client/authentication.ts        AuthenticationProvider over the tokens we already hold
src/client/raw-response.ts          the only place a raw Response is held; always read or cancelled
src/client/prefer.ts                the as const Prefer set: timezone UTC, text bodies, maxpagesize 50
src/client/request.ts               the one seam: permit -> deadline -> retry -> gate -> call -> classify
src/client/attempt-budget.ts        a claimable attempt ceiling, spent once per request
src/client/operation.ts             CalDAVOperation: the context and surroundings one call carries
src/client/deadline.ts              mergeSignals, raceDeadline; timeout and abort stay distinguishable
src/client/backoff.ts               bounded abortable retry over clock.sleep, built on setTimeout
src/client/semaphore.ts             per-mailbox permits, released on return, on throw and on abort
src/client/single-flight.ts         coalescing by listing scope and subscription key; own-entry release

src/errors/graph-error.ts           total decoder: unknown -> { status, code, retryAfter }
src/errors/retry-after.ts           seconds or HTTP-date, parsed on the injected clock and clamped
src/errors/classify.ts              (status, code, operation) -> MicrosoftFailure, an as const union
src/errors/to-provider-failure.ts   MicrosoftFailure -> ProviderFailure, switched exhaustively

src/cursor/cursor.ts                mint and parse the owned opaque cursor; cursorVersion
src/cursor/fingerprint.ts           the request-shape fingerprint the cursor is bound to
src/cursor/delta-link.ts            advance | continue | lost; never an optional string
src/cursor/frontier.ts              in-process generation check; refuses a superseded cursor

src/listing/list-changes.ts         the orchestration and the one producer of cursorLost
src/listing/request-shape.ts        as const parameter and $select records per listing mode
src/listing/paginate.ts             page ceiling, seen-link set, one loop deadline; PageWalk union
src/listing/resync-triggers.ts      410, seriesMaster-on-delta and untyped @removed collapse here
src/listing/collapse-revisions.ts   same id across pages; newest lastModified wins; ties by arrival
src/listing/expand-series.ts        seriesMaster -> /instances; expanded | empty | failed
src/listing/build-feed.ts           decoded items -> events, removals, withheld, selfAuthored
src/listing/coverage.ts             provenCoverage — clamped to the walk, never the request
src/listing/diagnostics.ts          bounded samples beside exact totals; identifiers only

src/decode/decode-event.ts          Event -> decoded | tombstone | undecodable; total per item
src/decode/removed.ts               @removed -> deleted | cancelled | untyped
src/decode/cancellation.ts          isCancelled as a first-class removal
src/decode/event-type.ts            singleInstance | occurrence | exception | seriesMaster as const
src/decode/event-time.ts            start/end/isAllDay -> EventTime; the two arms never collapse
src/decode/zone.ts                  the one importer of the sync-ical zone ladder
src/decode/original-zone.ts         originalStartTimeZone, then the response zone, then a refusal
src/decode/identity.ts              RemoteEventId, DeleteHandle, EventUid (nullable), RemoteVersion
src/decode/provenance.ts            extended property and category; the iCalUId alone is not enough
src/decode/recurrence.ts            patternedRecurrence passthrough and the RecurrenceAnchor
src/decode/body.ts                  comparable only when the returned contentType is text

src/window/membership.ts            withinMicrosoftWindow — the one window predicate, exported

src/write/write.ts                  orchestration, switched over WriteIntent.kind
src/write/normalize.ts              the one shaping seam: inverted widened, zero-duration kept
src/write/serialize.ts              EditableContent -> Graph body; all-day always paired with UTC
src/write/wall-time.ts              round-trip check before a zoned pair; UTC otherwise
src/write/create.ts                 idempotency key resolution first; 409 resolved by reading
src/write/update.ts                 one conditional PATCH with If-Match
src/write/delete.ts                 404 and 410 are alreadyAbsent
src/write/precondition.ts           enforcedPrecondition vs verifiedPrecondition; 412 -> conflict
src/write/online-meeting.ts         the provider-owned body region, preserved and excluded
src/write/echo.ts                   the three-state EchoVerdict from the read-back
src/write/remote.ts                 reads the copy a 409 or a 412 names
src/write/surroundings.ts           the shared write context, so the write modules share no cycle

src/calendars/list-calendars.ts     tolerant enumeration; absent display names, absent items

src/push/profile.ts                 as const lifetimes keyed by (resource, includeResourceData)
src/push/subscription.ts            register, renew by PATCH, delete, list
src/push/reconcile.ts               drift reconciliation: exact URL ownership, tick-start exclusion
src/push/receiver.ts                decodeGraphPush: validation | notification | rejected; pure
src/push/lifecycle.ts               the three lifecycle outcomes, exhaustive
src/push/secret.ts                  constant-time clientState verification, per claim
src/push/resource-data.ts           RichHint: a trigger to re-read, never a RemoteEvent
```

## Public API

```ts
interface MicrosoftClock {
  readonly now: () => Instant
  readonly sleep: (milliseconds: number, signal: AbortSignal) => Promise<void>
}

interface MicrosoftDependencies {
  readonly graph: Client
  readonly clock: MicrosoftClock
  readonly gate: <Value>(
    operation: OperationName,
    execute: () => Promise<Value>,
  ) => Promise<Value>
  readonly hash: (input: string) => string
  readonly installation: InstallationId
  readonly mailboxConcurrency: number
  readonly randomFraction: () => number
}

const createGraphClient: (options: {
  readonly fetch: typeof fetch
  readonly getAccessToken: () => Promise<string>
  readonly timeoutMs: number
}) => Client

const createMicrosoftProvider: (dependencies: MicrosoftDependencies) => CalendarProvider<"microsoft">
const createMicrosoftContract: (dependencies: MicrosoftDependencies) => ProviderContract<"microsoft">

const microsoftCapabilities: Capabilities<"microsoft">
const microsoftLimits: MicrosoftLimits
const microsoftFingerprintContract: FingerprintContract
const withinMicrosoftWindow: WindowMembership

const decodeGraphPush: (request: {
  readonly url: string
  readonly method: string
  readonly body: string | null
}) => GraphPushSignal

type GraphPushSignal =
  | { readonly kind: "validation"; readonly token: string }
  | { readonly kind: "notification"; readonly claims: readonly GraphPushClaim[] }
  | { readonly kind: "rejected"; readonly reason: PushRejection }

interface GraphPushClaim {
  readonly subscriptionId: string
  readonly presentedClientState: string | null
  readonly lifecycle: GraphLifecycleEvent | null
  readonly hint: RichHint | null
}

type GraphLifecycleEvent = "reauthorizationRequired" | "subscriptionRemoved" | "missed"

const verifyClientState: (presented: string, storedHash: string) => boolean

const registerSubscription: (
  request: SubscriptionRequest,
  context: OperationContext,
) => Promise<Result<GraphSubscription>>

const renewSubscription: (
  subscription: GraphSubscription,
  context: OperationContext,
) => Promise<Result<GraphSubscription>>

const deleteSubscription: (
  subscription: GraphSubscription,
  context: OperationContext,
) => Promise<Result<{ readonly kind: "deleted" } | { readonly kind: "alreadyGone" }>>

const listSubscriptions: (
  context: OperationContext,
) => Promise<Result<readonly GraphSubscription[]>>

const subscriptionLifetimeMs: (
  resource: SubscriptionResource,
  includeResourceData: boolean,
) => number
```

`microsoftCapabilities` is the declaration the conformance suite gates on, and every field is a promise the
adapter keeps:

```ts
const microsoftCapabilities = {
  provider: "microsoft",
  delta: { kind: "tokenized", windowBoundToCursor: true },
  deletionAuthority: "snapshotAbsence",
  removalsAreAmbiguous: false,
  precondition: "matchesVersion",
  provenanceChannel: "extendedProperty",
  quotaScope: "perMailbox",
  throttleSignals: [
    { status: 429, hasRetryAfter: true },
    { status: 503, hasRetryAfter: true },
  ],
  representableRange: {
    minimumSpanSeconds: 0,
    zeroDuration: "accept",
    invertedRange: "clampToStart",
    allDayGrid: "utcDay",
  },
  allDay: "utcMidnightPair",
  recurrenceWrite: "providerNative",
  echoesWrites: true,
} as const satisfies Capabilities<"microsoft">
```

`windowBoundToCursor: true` is forced by MS-I5: the window bounds live inside the `$deltatoken`.
`removalsAreAmbiguous: false` is the reading the green phase forced, and MS-I86 records why: the ambiguity
of MS-I8 and MS-I9 is expressed *per removal* — an untyped `@removed` is a resync trigger and an identity the
walk never covered is `outOfScope` — so what survives into the listing is never ambiguous. `deletionAuthority: "snapshotAbsence"` is honest only because the snapshot mode is
a full `calendarView` bounded by `startDateTime`/`endDateTime` that really does prove that window, and
because the three resync triggers of MS-I1, MS-I7 and MS-I8 guarantee a delta can never masquerade as one.
`zeroDuration: "accept"` and `invertedRange: "clampToStart"` are the Graph-specific half of MS-I31 — and are
deliberately different from Google's, which rejects both.

## Test index

The conformance run is the acceptance gate: `microsoft/tests/conformance.test.ts` calls
`runConformance({ describe, it }, { name: "microsoft", supports: microsoftCapabilities, create:
createMicrosoftUnderTest, withinWindow: withinMicrosoftWindow })` against an in-memory Graph built on the
injected `fetch`. `microsoft/tests/support/fake-graph.ts` is that server: it speaks `calendarView`,
`calendarView/delta`, `events`, `events/{id}/instances`, `subscriptions` and the `$batch` refusal, and it is
the only place a `ProviderSeed` is translated into Graph JSON. It carries three deliberate switches —
`honoursIfMatch`, `rewritesBody` and `cyclesNextLink` — so MS-O27, MS-O24 and MS-L10 have a server that
misbehaves the way the real one does.

Adapter-local tests cover only what the suite cannot see from outside the protocol boundary: the three
resync triggers, cursor encoding and scope binding, Windows zone resolution, the series expansion outcomes,
error classification against real Graph error shapes, the SDK default-hardening assertion, the pagination
bounds, the push receiver and subscription lifecycle, and the hygiene rules (one window predicate, no
`Bun.sleep`, no logger, no database import, no type assertions, no status codes outside `src/errors`).

## Red phase addendum (sync-microsoft)

The red suite is 211 tests across 95 files. Every test was written before any behaviour existed; the source
tree carries signatures whose bodies raise `Unimplemented`, so a red is an unimplemented adapter and never a
missing module. Four entries below record the ids the suite carries that the entries above do not cite, so
the ledger stays a complete map of the suite.

### MS-I82. Enumeration tolerates the shapes Graph actually answers

**Lesson.** Graph's calendar list carries entries with a null `name`, entries with no `id` at all, and a body
that occasionally is not the documented envelope. Skipping the unusable entries is right; reading a body with
no `value` array as "this account has no calendars" is a deletion waiting to happen.
**Honoured by.** `src/calendars/list-calendars.ts` drops an entry with no id and keeps one with no display
name; a body that is not the documented envelope is a `Result` failure, never an empty enumeration.
**Proved by.** `microsoft/tests/calendars/tolerant-enumeration.test.ts :: MS-O44: an enumeration with absent
items and absent display names still answers`;
`microsoft/tests/calendars/tolerant-enumeration.test.ts :: MS-O44: an enumeration whose body carries no value
array is a failure, not an empty calendar list`.

### MS-I83. The hygiene rules are themselves tests, and each is anchored to behaviour

**Lesson.** A grep-only hygiene test passes on an empty package, so it proves nothing until the rule it
guards is load-bearing. Each hygiene test therefore carries one behavioural assertion over the unit it
protects, so it is red until that unit exists and red again the moment the rule is broken.
**Honoured by.** `MS-H7` (no database import, no type assertion outside an import alias, and a contract
assembled from injected dependencies alone), `MS-H8` (the `@keeper.sh/sync-ical` value import confined to
`src/decode/zone.ts` and `src/write/wall-time.ts`), `MS-H9` (this ledger walked against the suite).
**Proved by.** `microsoft/tests/hygiene/no-assertions.test.ts :: MS-H7: no module imports the database
package or asserts a type`;
`microsoft/tests/hygiene/zone-import.test.ts :: MS-H8: only the zone decoder and the wall-time emitter import
sync-ical as values`;
`microsoft/tests/hygiene/ledger-citations.test.ts :: MS-H9: every cited test name exists verbatim in the file
that is cited`.

### MS-I84. Six tests cannot be red in the red phase, and that is a property of what they assert

`MS-O26`, `MS-P8` and `MS-P16` are `.test-d.ts` type assertions: the type design *is* a deliverable of the red
phase, so they pass the moment the signatures land, and they go red only if a later change makes an
unconditional write, an unhandled lifecycle event or a `/me`-scoped subscription spellable. The three `MS-H9`
ledger-walk assertions are the same shape over documentation. Every other test — 205 of 211 — fails today,
203 of them by raising `Unimplemented` out of the module under test and two by the hygiene rules they name
(no `clock.sleep` and no shared zone ladder import exist yet).

### MS-I85. The fake Graph carries the misbehaviours, not the tests

`microsoft/tests/support/fake-graph.ts` is the only translation of a `ProviderSeed` into Graph JSON, and its
switches are the real service's documented misbehaviours: `honoursIfMatch(false)` for the last-write-wins
reading of MS-I27, `rewritesBody(true)` for the HTML rewrite of MS-I24, `cyclesNextLink()` and
`repeatsLinkAfter(n)` for the `nextLink` cycle of MS-I39, `withholdDeltaLink()` for MS-I3, and `putRaw` for
items that are not valid `Event` resources at all. No test reaches past it to stub an internal function, and
no lockup test asserts elapsed wall-clock time: each one counts operations, asserts a typed refusal, or runs
at two configured ceilings and shows the outcome differs.

## Green phase addendum (sync-microsoft)

### MS-I86. `removalsAreAmbiguous` describes the removals that survive, not the ones the wire carries

**Lesson.** The design declared `removalsAreAmbiguous: true` on the reading that Graph's `@removed` entries
may carry no type (MS-I8) and may name identities the walk never covered (MS-I9). Under that declaration the
shared suite becomes unsatisfiable: `CONF-O6` requires that an identity the source really dropped is *named*
as a removal, while the ambiguous branch of `CONF-O13` requires that no listing ever names one. Both arrive
as the same page shape — one event, one cancelled row, one untyped `@removed` — so no adapter can answer
both. The flag is about what reaches the reconciler, and by then every ambiguity has already been spent: an
untyped tombstone has collapsed the round to `cursorLost` (MS-I8) and an unattributable identity has been
demoted to `outOfScope` (MS-I9). What is left is attributable, so the honest declaration is `false`.
**Learned from.** `sync-conformance` `CONF-O6` against `CONF-O13`, running the two branches side by side.
**Honoured by.** `src/capabilities.ts` declares `removalsAreAmbiguous: false`; the ambiguity itself still
lives in `src/listing/resync-triggers.ts` and in the `outOfScope` arm of `src/listing/build-feed.ts`.
**Proved by.** `microsoft/tests/listing/untyped-tombstone.test.ts :: MS-O8: an @removed entry with no type
collapses the listing to cursorLost rather than deleting`;
`microsoft/tests/listing/removal-outside-window.test.ts :: MS-O9: an @removed naming an id outside the
walked window is outOfScope, not an authoritative removal`;
`microsoft/tests/decode/cancelled-and-removed.test.ts :: MS-O10: a cancelled occurrence and a deleted
tombstone are distinct authoritative removals`.

### MS-I87. A removal is authoritative only when the same walk named the identity it removes

**Lesson.** `Removal.deleted` and `Removal.cancelled` both carry a `uid`, and a Graph tombstone carries only
an `id`. The type therefore refuses to express an authoritative removal the walk cannot attribute, which is
exactly the guard MS-I9 asks for: the uid is resolved from the events the same round decoded, and a
tombstone naming an identity that round never saw degrades to `outOfScope`.
**Honoured by.** `src/listing/build-feed.ts` builds a uid index from the decoded events of the round and
resolves every tombstone against it before choosing an arm.
**Proved by.** `microsoft/tests/listing/removal-outside-window.test.ts :: MS-O9: an @removed naming an id
outside the walked window is outOfScope, not an authoritative removal`.

### MS-I88. Identity is a property we stamp, not one Graph hands back

**Lesson.** Graph mints `iCalUId` itself, so a mirrored event read back does not carry the identity the
caller asked us to write. Every conformance case that inspects what it wrote — replayed creates, conflicts,
concurrent writers — addresses objects by that identity. The adapter stamps the idempotency key into a
single-value extended property beside the provenance stamp and prefers it over `iCalUId` on read; an absent
`iCalUId` falls back to the event id, while a *present but empty* one is `missingIdentity`, because a blank
identity is a broken record rather than an omitted projection.
**Honoured by.** `src/decode/extended-property.ts` names the property, `src/decode/identity.ts` reads it
first, `src/write/serialize.ts` writes it and carries the stamps of an event forward across a PATCH so an
update never strips the identity or the provenance the create established.
**Scope limit (review).** The stamp is only *readable* where the request asked for it (MS-I92). It is
present on the write path and on the calendarView window listing, which `$expand` it; it is **absent** on the
delta listing, which cannot `$expand`. So `uidOf`'s `iCalUId` fallback is not a courtesy — on a delta round
it is the only identity available, and the same is true of the provenance category. `MS-O30`'s replayed
create and `CONF-O16`'s round trip both run through paths that do expand, which is why the stamp is still
load-bearing where it matters.
**Proved by.** `microsoft/tests/decode/nullable-fields.test.ts :: MS-O18: a null iCalUId, seriesMasterId and
subject all decode without an assertion`;
`microsoft/tests/writes/idempotent-create.test.ts :: MS-O30: a replayed create returns alreadyExists and
creates nothing`;
`microsoft/tests/provenance/two-markers.test.ts :: MS-O31: only the stamped extended property claims our
installation; the category is indeterminate and the iCalUId proves nothing`.

### MS-I89. The operation deadline is armed once, at the seam the caller entered

**Lesson.** Arming a deadline inside the request seam as well as at the provider boundary spends a second
timer on the injected clock for every request, and an observer of that clock cannot tell a backoff sleep
from a deadline. Worse, it hides which ceiling actually stopped a run. The deadline is armed once per
`listCalendars`, `listChanges` and `write`; the seam below it owns only the retry ladder, and the page loop
below that only re-reads the remaining budget.
**Honoured by.** `src/internals.ts` wraps every verb in `raceDeadline`; `src/client/request.ts` retries
against the caller's signal alone; `src/listing/paginate.ts` compares `remainingMilliseconds` before each
page and never arms a timer.
**Proved by.** `microsoft/tests/lockups/quota-inside-retry.test.ts :: MS-L18: a backoff sleep holds no
mailbox permit`;
`microsoft/tests/lockups/every-verb-deadline.test.ts :: MS-L9: listCalendars, listChanges and write each
reject against a stub that never resolves`;
`microsoft/tests/lockups/loop-deadline.test.ts :: MS-L12: pages that each finish under the per-request
deadline still end at the loop deadline`.

### MS-I90. A permit an aborted caller can no longer use is refused, not merely released

**Lesson.** Releasing the permit when the signal fires still leaves the caller awaiting a body that will
never settle, so the caller wedges even though the mailbox recovered. The guarded body is raced against the
abort, so an aborted caller rejects with `PermitAborted` and the seam records `notAttempted` rather than
charging the provider.
**Honoured by.** `src/client/semaphore.ts` races the body against the abort inside the same `finally` that
releases the permit, **and** checks `signal.aborted` on entry to `holding` before it invokes the body at all.
**Correction (review).** The entry guard was missing, which left a one-microtask window with no owner: once
`release()` hands a queued waiter its slot it aborts that waiter's `listening` controller, removing the
listener registered in `queued()`, while `holding` does not run until the following microtask. An abort
landing in between fired at no listener and was dropped, `holding` then registered on an already-aborted
signal — which never fires — and the body ran to completion. Through `createRequestSeam` that body is the
POST/PATCH/DELETE, so a caller told `notAttempted` could still have written to the calendar.
**Proved by.** `microsoft/tests/lockups/permit-release.test.ts :: MS-L13: a permit is released when the
caller is aborted mid-body`;
`microsoft/tests/lockups/queued-abort.test.ts :: MS-L14: a waiter aborted while queued rejects and frees its
slot for its successor`;
`microsoft/tests/lockups/resume-abort.test.ts :: MS-L26: an abort between release and body rejects instead of
running the body`;
`microsoft/tests/lockups/resume-abort.test.ts :: MS-L27: the permit freed by the aborted handover is still
usable by the next caller`.

### MS-I91. The fixture was under-modelling Graph in four places, and each one hid a real guard

**Lesson.** Four behaviours the red phase's fake Graph did not carry each made a guard untestable, so each
was added to the fixture rather than worked around in the adapter. A delta response mints a **fresh**
`$deltatoken` every round, which is what makes a superseded cursor detectable at all (MS-I57). A seed that
drops an identity reports it as a **cancelled row**, which is how Graph expresses a deletion in a delta feed
and the only way a real removal can be named. `ProviderSeed.corruptKnownRows` answers **410 resyncRequired**,
which is the demand for a full resync the reconciler is being tested against. Scripted write failures reach
the **subscription** verbs, so a renewal can be shown to distinguish a vanished channel from a throttled one
(MS-I78). `microsoft/tests/cursor/quiet-poll.test.ts` was seeding an *empty* calendar to stand for a quiet
round, which under a fixture that models deletion asserts that emptying a calendar derives no removals —
the exact hazard this package exists to prevent — so it now re-seeds the same events it started with.
**Honoured by.** `microsoft/tests/support/fake-graph.ts`.
**Proved by.** `microsoft/tests/cursor/quiet-poll.test.ts :: MS-O11: a delta round with no items advances
the cursor and derives no removal`;
`microsoft/tests/push/renewal.test.ts :: MS-P11: a 404 on renewal is gone and a 429 is not`.

### MS-I92. Extended properties are outside `$select`; only `$expand` or `$filter` retrieves them

**Lesson.** A single-valued extended property is *never* returned by a plain read, and `$select` cannot ask
for one. Graph documents exactly two retrievals: `$expand=singleValueExtendedProperties($filter=id eq '…')`
returns the property on the instance or collection, and
`$filter=singleValueExtendedProperties/any(ep:ep/id eq '…' and ep/value eq '…')` returns the *instances* that
carry a matching property — and states plainly that "the response body doesn't include the extended
property". Two further constraints follow from the field: `$expand` is not supported alongside the advanced
query parameters that `$select` travels with, so a request asks for one or the other; and `$expand` on
`calendarView/delta` is rejected outright ("Parsing OData Select and Expand failed"). This is the deciding
constraint for MS-I88 and MS-I30, and it is why four separate reads — `uidOf`, `readProvenance`,
`storedPayload` and `heldProperties` — would otherwise have silently run on their fallbacks forever.
**Learned from.** `https://learn.microsoft.com/en-us/graph/api/singlevaluelegacyextendedproperty-get`;
`https://learn.microsoft.com/en-us/graph/known-issues`; Microsoft Q&A *"Expanded SingleValueExtendedProperties
do not show up when combined with $select"* and *"How to expand Microsoft Graph extended properties in
calendar events in a calendar view"* (all verified 2026-08-16).
**Honoured by.** `src/decode/extended-property.ts` owns both query shapes as `expandKeeperProperties` and
`matchesPropertyValue`. `src/listing/request-shape.ts` sends `$expand` on the window and instances requests
and `$select` on delta, never both, with the constraint recorded as the package's one cited comment.
`src/write/remote.ts` expands on every single-event read and uses the `any(...)` filter plus a confirming
re-read for the idempotency lookup (MS-I29). Where the stamp is unreachable — the delta round — the adapter
runs on `iCalUId` and answers `indeterminate` provenance rather than pretending to know (MS-I30).
**Proved by.** `microsoft/tests/hygiene/select-fields.test.ts :: MS-H1: the delta request selects every field
the decoder reads`;
`microsoft/tests/hygiene/select-fields.test.ts :: MS-H26: the window requests expand our extended properties
instead of selecting fields`;
`microsoft/tests/writes/idempotent-create.test.ts :: MS-O30: a replayed create returns alreadyExists and
creates nothing`, now against a fixture that withholds extended properties from any request that did not
`$expand` them and honours the `any(...)` filter.

### MS-I93. An expansion cut short is a distinct answer from a series with no occurrences

**Lesson.** `expandSeries` mapped an aborted context onto `{ kind: "empty" }` — the same value a genuinely
empty series produces. The caller dropped every occurrence of that series and went on to build a `snapshot`
carrying `provenCoverage(scope, scope.window)`: a full coverage claim over a window whose recurring events had
all been silently discarded. Because `DeriveSnapshotRemovals` licenses absence-based deletion inside a proven
coverage window, that listing would have deleted every occurrence of every series. Nothing in the types
stopped it; only the ordering inside `raceDeadline` did, which is a wrong write held off by a race rather
than by construction.
**Learned from.** Review of this package's own listing path against the `ICAL`/`CONF` rule that a deletion is
never inferred outside a proven coverage window.
**Honoured by.** `SeriesExpansion` gains an `abandoned` arm the caller cannot mistake for an empty series;
`expandItems` propagates it and `completedListing` answers `{ kind: "notAttempted", reason: "aborted" }`, so
no coverage-claiming listing is ever built from a truncated expansion.
**Proved by.** `microsoft/tests/listing/abandoned-expansion.test.ts :: MS-O46: an aborted expansion is
abandoned, never an empty series`;
`microsoft/tests/listing/abandoned-expansion.test.ts :: MS-O47: a listing abandoned mid-expansion yields no
snapshot claiming coverage`.

### MS-I94. A ceiling the client cannot enforce is deleted, not decorated

**Lesson.** `GraphClientOptions.timeoutMs` was validated by `checkedCeiling`, stored on the transport handler
and then never used: `execute` handed the request straight to `fetch`, and `requestCeilingMs()` had no caller
anywhere. Nothing hung, because the operation-level `raceDeadline` is the real bound — but a client that
advertises a per-request ceiling it does not apply teaches the next reader a false invariant. The obvious
repair, composing `AbortSignal.timeout` into the request, is barred twice over by this package's own rules:
MS-I72 because fake timers cannot patch `AbortSignal.timeout` (`MS-L6` pins that no source file names it),
and MS-I89 because arming a second timer below the provider seam is exactly the thing that made it
impossible to tell which ceiling stopped a run. So the field, its validator and its accessor were removed
instead, leaving the operation deadline as the single documented bound.
**Learned from.** Review; resolved against MS-I72 and MS-I89 rather than against the reviewer's first
suggestion.
**Honoured by.** `src/client/graph-client.ts` carries `fetch` and `getAccessToken` only, and
`GraphTransportHandler` forwards the caller's signal untouched.
**Proved by.** `microsoft/tests/lockups/request-ceiling.test.ts :: MS-L28: the transport passes the caller's
signal through and adds no timer of its own`;
`microsoft/tests/lockups/request-ceiling.test.ts :: MS-L29: the client takes no request ceiling it would not
enforce`;
`microsoft/tests/hygiene/no-bun-sleep.test.ts :: MS-L6: no source file references Bun.sleep or
AbortSignal.timeout`;
`microsoft/tests/lockups/every-verb-deadline.test.ts :: MS-L9: listCalendars, listChanges and write each
reject against a stub that never resolves`.

### MS-I95. A subscription Graph did not describe is a failure, never an invented row

**Lesson.** `registerSubscription` fell back to `{ id: "", … }` when Graph's 201 body was unreadable and
still answered `ok: true`. That fabricated record then addressed `PATCH subscriptions/` and
`DELETE subscriptions/` — the collection, not a row — and entered `reconcileSubscriptions` as `keep: [""]`,
which protects nothing and lets a live subscription be classified deletable. `renewSubscription` already
handled the identical case correctly, so the two verbs disagreed about the same body.
**Learned from.** Review; the repo rule that internally-produced data fails loud rather than falling back.
**Honoured by.** `registerSubscription` returns `unreadableSubscription` when `subscriptionOf` yields null,
matching `renewSubscription` exactly.
**Proved by.** `microsoft/tests/push/unreadable-registration.test.ts :: MS-P24: a 201 without an id fails
rather than minting an empty subscription`.

### MS-I96. Serialization arithmetic is bounded before it runs, not caught after it throws

**Lesson.** `normalizeForMicrosoft` is typed `Result<…>` but could throw: the recurring arm's
`anchorViolation` checked only the zone, so an anchor whose `start` did not parse reached
`new Date(Date.parse(<garbage>)).toISOString()` and raised `RangeError`. The emit side had the same class of
hole — `shiftedDate` and the duration arms compute `Date.parse(...) + n * ms` with no bound, and ECMA-262
gives a Date only ±8.64e15 ms before `toISOString` throws. Inside the write path that throw is caught by
`attemptOnce`, classified as a transport failure, and a deterministic serialization bug is retried to the
budget ceiling and then reported as if Graph had failed.
**Learned from.** Adopted #42 *"Adapters must return failures, not throw them"*; `ICAL-I64` *"a feed value
must never reach arithmetic that can throw"*; ECMA-262 `sec-time-values-and-time-range`.
**Honoured by.** `constraintViolatedBy` rejects both shapes before `shapeForMicrosoft` runs: an unparseable
anchor start is `invertedRange`, a timed span leaving the Date range is `minimumSpan`, and an all-day anchor
leaving it is `allDayGrid`. The non-recurring arm already guarded the parse and now shares one
`unreadableInstant` predicate with the recurring one.
**Proved by.** `microsoft/tests/writes/unrepresentable-anchor.test.ts :: MS-O48: a recurring anchor whose
start does not parse is unrepresentable`;
`microsoft/tests/writes/unrepresentable-anchor.test.ts :: MS-O49: a nominal span past the Date range is
unrepresentable rather than a RangeError`;
`microsoft/tests/writes/unrepresentable-anchor.test.ts :: MS-O50: an all-day anchor past the Date range is
unrepresentable`;
`microsoft/tests/writes/unrepresentable-anchor.test.ts :: MS-O51: a representable recurring anchor still
normalizes`.

# sync-caldav learnings ledger

`@keeper.sh/sync-caldav` is the CalDAV (RFC 4791) implementation of `CalendarProvider` from
`@keeper.sh/sync-protocol`. Its acceptance criterion is `@keeper.sh/sync-conformance` run end to end:
every `CONF-O*` and `CONF-L*` case the capability declaration gates on. A case this adapter cannot pass is
a defect in this adapter until proven otherwise.

It is **poll-only**. There is no `watch`, no `push/` directory and no receiver. The absence of the method
*is* the capability signal; there is deliberately no `supportsPush: false` boolean anywhere in the package,
because a boolean can drift out of step with the code and a missing method cannot.

Entries are numbered `DAV-I1`–`DAV-I72`. `DAV-I1`–`DAV-I57` are adopted, `DAV-I58`–`DAV-I63` are the
explicit not-applicable set, and `DAV-I64`–`DAV-I72` are dependencies taken and rejected plus process.
Every **Proved by** citation names a file under `packages/sync-kit/caldav/tests` and the exact test name
inside it, or a `CONF-` case id the conformance run enforces, so the ledger can be walked against the suite
mechanically by `caldav/tests/hygiene/ledger-citations.test.ts`.

The three sentences this ledger turns on:

1. **A response that did not describe the whole collection may never produce a deletion.** Truncation, a
   short multiget, an unreadable resource and a rejected sync-token are four different ways of not knowing,
   and all four land on a listing arm that is structurally incapable of removing anything.
2. **tsdav owns the transport, the XML and the request bodies; we own the decisions.** Everything that
   *classifies* a CalDAV response — truncation, token rejection, completeness, preconditions — is ours,
   because that is precisely where tsdav is wrong for us, and only there.
3. **A CalDAV resource is addressed by its path and identified by its UID, and those are not the same
   thing.** RFC 4791 §5.3.2 says the URL is arbitrary; production shipped a fix because deletes were
   addressed at a synthesised `${uid}.ics`.

---

## Adopted

### DAV-I1. An empty or partial read is never authoritative absence

**Lesson.** A fetch that returned `[]` because every resource failed to parse, or because the transport
threw, read as "the collection has no events" and deleted every stored row for the calendar.
**Learned from.** `packages/calendar/src/providers/caldav/shared/ics.ts:193-204`
(`CalDAVUnreadableResourceError`); `ics/utils/fetch-adapter.ts:315-337`; commit `0184ea19` *fix(ics): don't
wipe existing events when remote fetch fails (#383)*; `tests/core/sync-engine/ingest-truncation.test.ts`
*"deletes every stored source event when a fetch silently returns a subset"*.
**Honoured by.** `src/listing/snapshot.ts` reads a snapshot as an independent PROPFIND enumeration
(`src/listing/enumerate.ts`) followed by a `calendar-multiget` of exactly the hrefs that enumeration listed,
so the listed count and the read count come from two different responses and cannot agree by construction.
`kind: "snapshot"` is emitted **only** when `provenCoverage` sees `listedCount === requestedCount ===
readCount`; anything else is `partial` or a `Result.ok === false`. `src/listing/build-feed.ts` counts a
resource as read only when it projected into an event or a withheld identity — an unreadable body increments
`unreadableCount`, never `readCount`, so a garbled resource makes the listing `partial` rather than a
snapshot that claims to have proved the resource absent. `coverage` is also carried on the `delta` arm, but
a delta's coverage is not a deletion licence: `DeriveDeltaRemovals` reads only `listing.removals`
(`protocol/src/deletion.ts:20`), and CalDAV deltas name every removal they carry (DAV-I8).
**Proved by.** `caldav/tests/overwrites/short-read-is-not-absence.test.ts :: DAV-O1: a multiget answering 3
of 5 hrefs yields zero derivable removals`; `caldav/tests/overwrites/throwing-fetch-deletes-nothing.test.ts
:: DAV-O2: a transport failure mid-listing is a Result failure, never an empty snapshot`;
`caldav/tests/overwrites/unreadable-is-not-covered.test.ts :: DAV-O68: a resource that became unreadable
between polls cannot be derived as a removal`;
`caldav/tests/overwrites/unreadable-is-not-covered.test.ts :: DAV-O68: an unreadable resource never counts
toward the coverage the snapshot claims`; conformance `CONF-O1`, `CONF-O3`.

### DAV-I2. A short multiget rejects; it never returns what it got

**Lesson.** `fetchCalendarObjects` returns whatever the server chose to answer with, and servers cap
multiget responses (observed at 1,000 rows). A short set read downstream as deletions.
**Learned from.** `providers/caldav/shared/client.ts:299-374` (`CALDAV_MULTIGET_BATCH_SIZE = 250`); commit
`30f06035` *fix(caldav): chunk calendar-multiget and reject short responses (#461)*; tests
*"fetches every object when the server caps a multiget response at 1,000"*, *"rejects instead of returning a
short object set when hrefs are never returned"*.
**Honoured by.** `src/listing/multiget.ts` batches hrefs at `caldavLimits.multigetBatchSize`, then diffs the
requested path set against the returned path set. A shortfall returns
`{ kind: "incomplete", missing: BoundedSample }`, which `list-changes.ts` maps to `partial` — never to a
shorter event set. This is extension point (1) of four over tsdav.
**Proved by.** `caldav/tests/overwrites/short-read-is-not-absence.test.ts :: DAV-O1: the five events the server holds are never described as three`;
`caldav/tests/listing/multiget-batching.test.ts :: DAV-H4: a 1,000-href listing is requested in bounded
batches and every href is accounted for`.

### DAV-I3. `smartCollectionSync` makes all three sync decisions wrong for us, so it is not used

**Lesson.** tsdav's `smartCollectionSync` classifies every multistatus response that is not 404 as
"changed" and every 404 as "deleted". RFC 6578 §3.6 truncation carries `507` on the *collection* href, which
that rule feeds into `calendar-multiget` as a junk href; §3.2 token rejection is swallowed into a silent
"no changes"; and the new token is read from a per-response projection.
**Learned from.** `node_modules/tsdav/dist/tsdav.js:9652-9737`, read against RFC 6578 §3.2/§3.6.
**Honoured by.** `src/report/sync-report.ts` issues the REPORT through tsdav's lower-level `syncCollection`
(or `davRequest` with `parseOutgoing: false` when the raw document is needed) and does the classification
itself, returning `SyncReport = changed | removed | truncated | tokenRejected | unchanged`. There is no
import of `smartCollectionSync` anywhere in `src/`, and a hygiene test asserts it. This is extension point
(2).
**Proved by.** `caldav/tests/hygiene/tsdav-extension-points.test.ts :: DAV-H1: src imports tsdav and never
smartCollectionSync`; `caldav/tests/report/classification.test.ts :: DAV-O3: a 507 on the collection href is
truncation, not a changed object`.

### DAV-I4. The sync-token is read from the multistatus root, never from a per-response projection

**Lesson.** `davRequest` maps a 207 with zero `<response>` elements — the ordinary "nothing changed" answer —
to a single pseudo-response with no `raw`, so `smartCollectionSync`'s
`result[0].raw.multistatus.syncToken` is `undefined` and it falls back to the *previous* token. The cursor
never advances, and the server eventually expires a token the client keeps replaying.
**Learned from.** `node_modules/tsdav/dist/tsdav.js:9430-9446` and `:9736`.
**Honoured by.** `src/report/multistatus.ts` parses `DAV:sync-token` off the multistatus root of the raw
document. A 207 carrying a token and no responses is `{ kind: "unchanged", token }` and produces a `delta`
listing with empty `events` and empty `removals` that **advances** the cursor. There is no code path that
carries a previous token forward as if it were a new one.
**Proved by.** `caldav/tests/report/quiet-poll.test.ts :: DAV-O4: a 207 with no responses advances the
cursor to the token the server returned`; `caldav/tests/report/quiet-poll.test.ts :: DAV-O5: the previous
token is never reused as the new cursor value`.

### DAV-I5. A rejected sync-token is `cursorLost`, never "no changes"

**Lesson.** RFC 6578 §3.2: an invalid or expired token is answered `403` (or `409`) with a
`DAV:valid-sync-token` precondition, and the client must re-run with an empty token. tsdav short-circuits any
non-ok response into one pseudo-response whose href is the request URL, so the caller sees zero objects and
believes nothing changed — a silent permanent stall.
**Learned from.** `tsdav.js:9381-9394`; RFC 6578 §3.2; Kozea/Radicale #1049 (*Token not found* whenever the
`.Radicale.cache` folder is recreated).
**Honoured by.** `src/errors/precondition.ts` reads the `DAV:error` document off the non-ok body — which
`davRequest` does hand back, as `raw: resText` — and `src/listing/list-changes.ts` maps
`{ kind: "tokenRejected" }` to the protocol's `cursorLost` arm. That arm declares `events?: never`,
`removals?: never`, `coverage?: never`, so the guard is type-level.
**Proved by.** `caldav/tests/overwrites/rejected-token.test.ts :: DAV-O6: a 403 valid-sync-token yields
cursorLost and zero removals`; `caldav/tests/overwrites/rejected-token.test.ts :: DAV-O7: a 409
valid-sync-token takes the identical arm`; conformance `CONF-O10`, `CONF-O40`.

### DAV-I6. Truncation is a state, not an error, and it can never read as a snapshot

**Lesson.** RFC 6578 §3.6: a truncated response is a 207 carrying `507 Insufficient Storage` on the
request-URI plus `DAV:number-of-matches-within-limits`, and the returned `DAV:sync-token` *is* correct for
the partial set. Apple Calendar silently loses events past the 2,000-row WebDAV truncation limit for exactly
this reason.
**Learned from.** RFC 6578 §3.6; stalwartlabs/stalwart discussion #2897; ledger entry 36 of the protocol
section.
**Honoured by.** Both read shapes model it, because both can be truncated. `src/report/sync-report.ts`
recognises the 507-on-collection-href shape in a `sync-collection` REPORT and returns
`{ kind: "truncated", token }`; `src/listing/enumerate.ts` reads the same marker off a Depth-1 PROPFIND row
and returns `truncated: true` beside the members. That second half is what makes the snapshot path safe on
the servers with no `sync-collection` at all — Radicale, Baikal, Synology — where a capped enumeration would
otherwise have `requestedCount === listedCount === readCount` and read as a complete description of the
collection. Either truncation maps to the protocol's `partial` arm with a `Continuation`, which cannot carry
`removals` or `coverage`. This is extension point (3): tsdav exposes `syncCollection` and `propfind` but
models truncation on neither.
**Proved by.** `caldav/tests/overwrites/truncation-is-partial.test.ts :: DAV-O8: a 507 on the collection
href yields partial, a continuation and no coverage`;
`caldav/tests/overwrites/truncation-is-partial.test.ts :: DAV-O9: a truncated page's events are reported and
its absences are not`;
`caldav/tests/lockups/page-ceiling.test.ts :: DAV-L1: a truncated enumeration is answered as partial rather
than paged forever`; conformance `CONF-O41`.

### DAV-I7. A truncated walk advances its resume token only across pages that reported no removal

**Lesson.** `partial` structurally cannot carry removals. If the walk stops after pages that *did* report
404s and the continuation carries the advanced token, those deletions are never re-reported and the mirror
keeps a deleted event forever. If it never advances, a collection with more changes than one page holds
never converges.
**Learned from.** RFC 6578 §3.6 (the returned token is correct for the partial set); the protocol's
`partial` arm; MS-I4 (a page ceiling stop yields a continuation, never a cursor).
**Honoured by.** `src/listing/sync-walk.ts` pages through truncation on the token each page returns, up to
`caldavLimits.syncPageCeiling`, so removals split across pages are all in hand by the time the walk ends —
that is the ordinary case and it converges. The first draft froze the resume token at the carried token
whenever a truncated page held a removal, which does not converge at all: the next poll sends the same
token, receives the same truncated page, and mints the same continuation forever. What survives of the
lesson is the *other* half — a continuation minted past an unapplied removal loses it — and the resolution
is `cursorLost`, not a frozen token: `src/listing/delta.ts` answers `cursorLost` when a walk is still
truncated at the ceiling while holding any removal, which forces the snapshot path and re-proves the
collection. A walk that ends truncated with no removals hands back a continuation at the newest token it
reached. Stopping is bounded by `caldavLimits.syncPageCeiling` and by `context.deadline`, whichever comes
first.
**Proved by.** `caldav/tests/overwrites/removal-freezes-the-token.test.ts :: DAV-O10: a removal split across
truncated pages is named once, and the cursor moves past it`;
`caldav/tests/overwrites/removal-freezes-the-token.test.ts :: DAV-O10: a walk still truncated at the page
ceiling while carrying a removal answers cursorLost, never a continuation that would drop it`;
`caldav/tests/overwrites/removal-freezes-the-token.test.ts :: DAV-O11: a removal-free walk stopped at the
ceiling advances the continuation past the pages it read`;
`caldav/tests/lockups/page-ceiling.test.ts :: DAV-L1: a sync-collection walk that answers 507 forever stops
at the page ceiling`.

### DAV-I8. A sync-collection 404 names a path and no UID, so it escalates rather than deletes

**Lesson.** The protocol's authoritative removals (`deleted`, `cancelled`) both require an `EventUid`, and a
RFC 6578 removal response carries only an href. An adapter with no database cannot attribute the UID. Emitting
`outOfScope` instead is honest but never deletes anything, so a delete would sit unpropagated until some
unrelated snapshot happened to run.
**Learned from.** RFC 6578 §3.2; `packages/sync-kit/protocol/src/change-listing.ts` (`Removal`); MS-I87 *a
removal is authoritative only when the same walk named the identity it removes*.
**Honoured by.** A CalDAV `RemoteEventId` *is* the normalised resource path (DAV-I13), so the href a
tombstone carries is an identity this adapter minted, and `src/listing/reported.ts` keeps a per-collection
ledger of the `uid → id` pairs the adapter has actually published. `src/listing/delta.ts` grades every 404
or 410 href three ways: a path the ledger knows becomes `{ kind: "deleted", uid }`, a path inside the
collection the ledger does not know becomes `{ kind: "outOfScope", id }` — a marker the reconciler treats as
unresolved and never as a delete (`reconcile/src/plan/tombstones.ts:146`) — and a path outside the
collection being listed is not a removal at all. A walk that is still truncated at
`caldavLimits.syncPageCeiling` while carrying any removal answers `cursorLost` rather than a continuation,
because a continuation minted past an unapplied removal would drop it, and one minted at the carried token
would replay the same page forever. That non-convergence is the failure this entry now guards; the earlier
resolution — escalating *every* unattributable 404 to `cursorLost` — was replaced because it also threw away
the one cheap deletion signal CalDAV gives, which is what `CONF-O34` requires.
**Proved by.** `caldav/tests/overwrites/unattributable-removal.test.ts :: DAV-O12: a 404 href the adapter
never reported is an out-of-scope marker, never a deletion`;
`caldav/tests/overwrites/unattributable-removal.test.ts :: DAV-O12: a 404 href outside the collection being
listed is not a removal at all`;
`caldav/tests/overwrites/unattributable-removal.test.ts :: DAV-O13: a 404 href the adapter did report is
named as the deletion it is`;
`caldav/tests/overwrites/removal-freezes-the-token.test.ts :: DAV-O10: a walk still truncated at the page
ceiling while carrying a removal answers cursorLost, never a continuation that would drop it`.

### DAV-I9. `DAV:limit` is never sent

**Lesson.** RFC 6578 §3.7 permits the client to request truncation, and it is exactly the element that has
produced 500s and malformed error bodies on Nextcloud. §3.7 also requires the server to *fail* the request
if it cannot truncate at or below the requested count.
**Learned from.** nextcloud/server #9339 (*internal server error on REPORT sync-collection with result
limit*), #48678 (*CalDAV limit tag on initial sync causes an incorrect error response*).
**Honoured by.** `src/report/sync-report.ts` builds the REPORT body without `DAV:limit`; the server
truncates on its own terms and we page on the token it returns (DAV-I6, DAV-I7). The tradeoff — no
client-side page-size control — is accepted, with the page ceiling and the operation deadline as the loop
bounds instead.
**Proved by.** `caldav/tests/hygiene/report-bodies.test.ts :: DAV-H2: the sync-collection body carries no
DAV:limit element`.

### DAV-I10. sync-collection support is probed, not assumed

**Lesson.** Not every CalDAV server implements `sync-collection`; Radicale gained it late and some Synology
builds do not advertise it. Assuming it turns "the report is unsupported" into an empty answer.
**Learned from.** tsdav `supportedReportSet` / `isCollectionDirty`; Kozea/Radicale #306.
**Honoured by.** `src/report/supported-reports.ts` reads `DAV:supported-report-set` once per collection per
run and returns `{ syncCollection, calendarMultiget }` read from the names the server announced. A probe
that did not answer is a **failure of the listing**, never an assumption of support: the earlier code
answered an unanswered probe with `{ syncCollection: true }`, which is the precise inverse of this lesson
and, combined with a server that then answered the REPORT with an empty 207, would have published an
authoritative empty snapshot. A collection that announces no `sync-collection` produces `snapshot` listings
with `cursor: null`; a snapshot with no cursor is a legal protocol shape, so no capability lies. Only a
successful probe is cached, so a probe that failed is re-issued rather than remembered as a verdict.
**Proved by.** `caldav/tests/listing/report-support.test.ts :: DAV-O14: a collection without
sync-collection never returns a cursor`; `caldav/tests/listing/report-support.test.ts :: DAV-H5: the probe
is issued once per collection per run`.

### DAV-I11. The cursor is owned, versioned, and bound to the scope that minted it

**Lesson.** A provider token replayed under a different request shape silently answers the old question.
Keeper already versions its own sync tokens (`keeper:sync-token:<version>:<base64url>`) and has bumped the
window version four times.
**Learned from.** `core/oauth/sync-token.ts`, `core/oauth/sync-window.ts`; MS-I5.
**Honoured by.** `src/cursor/cursor.ts` mints `SyncCursor.value` as an encoding of
`{ version, collectionKey, scopeFingerprint, syncToken }`. A mismatch resolves to `cursorLost`
**locally, before any network call**. Unlike Graph, the CalDAV token is *not* window-bound — we never send a
time-range filter (DAV-I48) — so `windowBoundToCursor: false`, and a widened window does not invalidate a
cursor.
**Proved by.** `caldav/tests/cursor/scope-binding.test.ts :: DAV-O15: a cursor minted for another collection
is refused without touching the transport`; `caldav/tests/cursor/version-bump.test.ts :: DAV-O16: a cursor
from an older adapter version is cursorLost and emits no removals`.

### DAV-I12. Identity is the resource path; the UID is a separate concept

**Lesson.** RFC 4791 §5.3.2 makes the resource URL arbitrary and unrelated to the UID. Production deleted
CalDAV mirrors at a synthesised `${uid}.ics` and missed every object whose filename differed.
**Learned from.** RFC 4791 §4.1 and §5.3.2; commit `6702569a` *fix: delete CalDAV mirrors at their listed
object URL (#660)*; test *"lists a remote object's own path as its deleteId when the filename differs from
the embedded UID"*.
**Honoured by.** `src/listing/project-resource.ts` sets `RemoteEventId` and `DeleteHandle` to the normalised
resource path and carries `EventUid` separately from the parsed VEVENT. `sync-ical`'s `projectIcsFeed` keys
ids on the identity key, so this package re-keys onto the path rather than adopting that projection wholesale.
A write intent addresses a resource; a filename is minted only for a `create` (DAV-I27).
**Proved by.** `caldav/tests/overwrites/path-is-identity.test.ts :: DAV-O17: a resource whose filename
differs from its UID is deleted at its listed path`;
`caldav/tests/listing/identity.test-d.ts :: DAV-H6: RemoteEventId and EventUid are not interchangeable`.

### DAV-I13. Account and calendar identity are normalised URLs, and carry no email

**Lesson.** Radicale, Baikal and Synology authenticate by bare username and expose no address at all.
Storing a raw collection URL also breaks when the server answers a differently-encoded or
differently-slashed href for the same collection, and the calendar is rediscovered as new.
**Learned from.** `providers/caldav/shared/calendar-identity.ts` (`normalizeCalDAVCalendarKey`,
`normalizeCalDAVServerHost`, `findCalendarByStoredUrl`); the caldav credentials schema (username/serverUrl,
no email column).
**Honoured by.** `src/identity/collection-key.ts` derives `CalendarId` from
`decodeURIComponent(new URL(href, base).pathname)` with trailing slashes collapsed; `src/identity/account.ts`
derives `AccountId` from the lowercased server host plus the normalised principal path. No field of either
type is an address. `calendar-user-address-set`, where a server offers it, is diagnostics only.
**Proved by.** `caldav/tests/identity/normalisation.test.ts :: DAV-O18: a trailing slash, a percent-encoded
segment and an absolute href all resolve to one calendar key`;
`caldav/tests/identity/no-email.test-d.ts :: DAV-H7: AccountId is derivable with no address available`.

### DAV-I14. href normalisation and the url filter are ours, not tsdav's

**Lesson.** tsdav's default `urlFilter` can drop a requested path, and hrefs come back percent-encoded or
absolute where they were requested decoded or relative.
**Learned from.** `providers/caldav/shared/client.ts:165-174, 331-345`; tests *"supplies its own url filter
so tsdav cannot drop a requested path"*, *"matches a percent-encoded requested href against a decoded
response href"*, *"requests a duplicated href only once"*.
**Honoured by.** `src/identity/resource-path.ts` is the single normaliser; `multiget.ts` supplies its own
`urlFilter`, de-duplicates the requested set through a `Set`, and matches requested against returned on the
normalised pathname. This is extension point (4).
**Proved by.** `caldav/tests/identity/href-matching.test.ts :: DAV-O19: a percent-encoded response href
matches the decoded href it was requested under`; `caldav/tests/identity/href-matching.test.ts :: DAV-H8: a
duplicated href is requested once`.

### DAV-I15. Rows nobody asked for are not an error, and the accounting precedes the throw

**Lesson.** Servers return rows that were never requested. Only a *missing* requested href is fatal, and the
listing counters must be emitted before the failure so a failed poll is still explainable.
**Learned from.** `providers/caldav/shared/client.ts:346-364`; tests *"does not reject when the server
returns rows that were not requested"*, *"reports the listing before rejecting an incomplete multiget"*.
**Honoured by.** `src/listing/multiget.ts` returns `listed`, `requested`, `returned` and `unrequested`
counts on both arms of its result union, and `diagnostics.ts` builds the `ListingDiagnostics` from them
before `list-changes.ts` chooses between `snapshot` and `partial`.
**Proved by.** `caldav/tests/listing/unrequested-rows.test.ts :: DAV-O20: an unrequested row does not fail
the listing`; `caldav/tests/listing/unrequested-rows.test.ts :: DAV-H9: coverage accounting is populated on
the incomplete arm too`.

### DAV-I16. An empty calendar-data body is an unread resource, not an absent one

**Lesson.** Filtering a resource whose `calendar-data` element is empty or whitespace out of the set makes
it look as though the resource does not exist, and the stored row is deleted or the mirror re-created.
**Learned from.** `providers/caldav/source/fetch-adapter.ts:42-49`; `shared/client.ts:337`;
`tests/providers/caldav/source/empty-resource-telemetry.test.ts` (*"counts the resource it could not read
when the body came back empty"*, *"counts an href answered with whitespace instead of a calendar"*,
*"settles instead of churning while the body stays empty"*).
**Honoured by.** `multiget.ts` passes an empty body through to the parse path as `""`; a non-string body is
rejected rather than handed to the parser. `project-resource.ts` yields
`{ kind: "unreadable", reason: "unparseable" }`, which becomes a `WithheldEvent` — present, counted, never
absent.
**Proved by.** `caldav/tests/overwrites/empty-body-is-present.test.ts :: DAV-O21: an empty calendar-data
body withholds the resource and derives no removal`;
`caldav/tests/listing/convergence.test.ts :: DAV-O22: a second poll over the same empty body produces the
same listing`.

### DAV-I17. Two parse-failure policies, chosen by the caller's semantics

**Lesson.** One malformed `.ics` must not empty a collection — but skipping is only safe where a missing
event means "stale". The destination reconciler re-creates any Keeper event it cannot see, so an unreadable
*Keeper-owned* resource would be duplicated on every run. Hence `assertAllResourcesRead()` on
reconciliation reads and counted-skip on source reads.
**Learned from.** `providers/caldav/shared/ics.ts:140-150, 177-212`; commit `2657805b` *fix(caldav): write
VTIMEZONE and isolate unreadable resources (#604)*; `tests/.../ics-resource-isolation.test.ts`.
**Honoured by.** The two policies are two functions rather than a flag. `src/listing/build-feed.ts` is the
listing read: an unreadable resource becomes a withheld identity and increments `unreadableCount`, which
denies the listing its coverage claim (DAV-I1) without denying the caller the resources that did parse.
`src/write/remote.ts:72-81` is the write read — the one that resolves a 412 and can therefore cause a
recreate — and it returns a `Result` failure the moment `parseSingleResource` cannot build the resource, so
no write is attempted against a resource the adapter cannot read. An earlier draft expressed this as a
`ReadPolicy` argument on `buildCalDAVFeed` whose `requireComplete` arm no caller ever passed; the dead arm
and the union are gone.
**Proved by.** `caldav/tests/overwrites/read-policy.test.ts :: DAV-O23: an unreadable resource on the write
path fails the write instead of recreating`; `caldav/tests/overwrites/read-policy.test.ts :: DAV-O24: the
same unreadable resource on the listing path is withheld and counted`.

### DAV-I18. The BOM is stripped before parse, on every resource

**Lesson.** CalDAV `calendar-data` arrives as an XML text node with the UTF-8 BOM intact.
`Response.text()` strips a BOM for ICS-over-HTTP, so the bug is invisible on the ICS path and fatal on the
CalDAV path: the BOM makes `BEGIN:VCALENDAR` an unparseable property line and the whole resource fails.
**Learned from.** `ics/utils/apply-patches.ts:50-56` (`stripIcsByteOrderMark`); test *"reads a BOM-prefixed
resource rather than skipping it"*.
**Honoured by.** `project-resource.ts` hands every body straight to `sync-ical`'s `projectIcsFeed`, which
strips the mark inside its own text layer (`sync-ical/src/text/patch.ts:54`,
`sync-ical/src/text/component-walk.ts:31`) before any property line is parsed. The stripping is unconditional
and belongs to `sync-ical`; this package neither repeats it nor guards it per server.
**Proved by.** `caldav/tests/listing/byte-order-mark.test.ts :: DAV-O25: a BOM-prefixed resource is read,
not skipped`.

### DAV-I19. Writes emit VTIMEZONE; reads synthesize the ones the feed forgot

**Lesson.** A TZID-qualified DTSTART written without a matching VTIMEZONE is unreadable by its own author.
Keeper reads its own CalDAV writes back, guesses an offset, lands on the wrong side of a DST transition,
judges the event changed, and deletes-and-recreates it every run forever.
**Learned from.** `providers/caldav/shared/ics.ts:29-47`; `ics/utils/synthesize-vtimezones.ts:88-94`;
commits `2657805b`, `610f1f18`.
**Honoured by.** `src/write/serialize.ts` delegates to `sync-ical`'s `serialiseCalendarResource`, which
emits a VTIMEZONE for every zone the resource names. On the read side the recovery is not synthesis but
resolution: `sync-ical`'s `resolveZoneIdentifier` resolves a TZID the feed never declared against IANA, so a
missing VTIMEZONE costs nothing when the identifier is nameable and withholds the event when it is not.
`synthesizeMissingVtimezones` remains exported from `sync-ical` and is called by nothing in this monorepo;
it is a candidate for removal from that package's surface and is recorded here rather than cited as the
mechanism. This package contains **zero lines of iCalendar text generation** of its own.
**Proved by.** `caldav/tests/writes/dst-roundtrip.test.ts :: DAV-O26: a write→read→compare across a DST
boundary is a fixed point`; `caldav/tests/listing/synthesized-zone.test.ts :: DAV-O27: a TZID the feed never
declares still resolves to the right instant`.

### DAV-I20. Wall-time ↔ instant resolution is delegated, never re-derived

**Lesson.** ts-ics expands a VTIMEZONE observance RRULE and drops the time of day from the onset, so a wall
time in the hours before a transition reads back on the wrong side of it. The fix — trust IANA when the TZID
names a zone the platform knows, and trust declared observances only when they state every onset — plus the
two-probe offset bracket were verified across 415k wall times in 445 zones, 2015–2032.
**Learned from.** `ics/utils/resolve-zoned-instants.ts:16-24`; `ics/utils/timezone-instant.ts:196-226`;
commit `b057d2e0`.
**Honoured by.** `src/decode` does not exist as a zone layer at all: `project-resource.ts` hands the resource
to `sync-ical` and takes back `EditableContent`. A hygiene test asserts `src/` contains no
`Intl.DateTimeFormat`, no `getTimezoneOffset` and no zone table.
**Proved by.** `caldav/tests/hygiene/no-zone-arithmetic.test.ts :: DAV-H10: src derives no timezone offsets
of its own`.

### DAV-I21. An instant a wall clock cannot name is written in UTC

**Lesson.** A fall-back fold repeats an hour and RFC 5545 cannot say which pass is meant; an instant in the
second pass cannot survive being written as a local time. The check is literal — resolve the wall time back
and compare to the original instant.
**Learned from.** `ics/utils/build-zoned-date.ts:57-61`; tests *wall-time-dense-sweep-fold*, *"writing an
instant a wall clock cannot name"*.
**Honoured by.** `sync-ical`'s `serialiseZonedDate` already does this and is the only path this package uses
to emit a date-time. The round-trip assertion lives here as a write-path test because the CalDAV write is
where the churn was observed.
**Proved by.** `caldav/tests/writes/fold-instant.test.ts :: DAV-O28: an instant in a repeated hour
round-trips to itself through a PUT and a re-read`.

### DAV-I22. All-day shaping happens once, before serialisation and before the hash

**Lesson.** Every destination reads an all-day instant as UTC midnight. An all-day range not already on UTC
day boundaries comes back narrower than written and the mirror is judged changed every run — a delete and
re-create per event per run.
**Learned from.** `ics/utils/interpret-full-day-timed-events.ts:63-69, 168-173`; commits `82799c5b`,
`b057d2e0`.
**Honoured by.** `src/write/normalize.ts` is the single shaping seam and runs before both
`serialize.ts` and the fingerprint, so the mapping, the content hash and the written resource agree.
`caldavCapabilities.allDay` is `"dateOnly"` — CalDAV writes `VALUE=DATE`, which is the representation the
protocol names.
**Proved by.** `caldav/tests/writes/normalize-fixed-point.test.ts :: DAV-O29: normalising twice equals
normalising once`; `caldav/tests/writes/all-day-roundtrip.test.ts :: DAV-O30: an all-day event written and
re-read is unchanged`.

### DAV-I23. A recurrence rewrite moves EXDATE, RECURRENCE-ID and UNTIL together or not at all

**Lesson.** Re-anchoring a full-day timed series onto UTC midnight while leaving EXDATE, an override's
RECURRENCE-ID and the rule's UNTIL naming the original instants matched no slot: a cancelled day came back,
a moved day double-booked, and the last day was trimmed.
**Learned from.** `ics/utils/interpret-full-day-timed-events.ts:128`;
`tests/ics/utils/interpret-full-day-recurrence.test.ts` (*"keeps a cancelled day cancelled"*, *"answers the
same way when the same feed is ingested twice"*).
**Honoured by.** `sync-ical`'s `reanchorRecurrenceIdentities` performs the whole rewrite as one
transformation; this package calls it and never touches an individual recurrence property.
**Proved by.** `caldav/tests/writes/reanchor-idempotence.test.ts :: DAV-O31: ingesting the same recurring
resource twice gives the same answer`.

### DAV-I24. An all-day series is expanded on the dates it names

**Lesson.** A DATE-valued series is floating per RFC 5545 §3.3.10; expanding it in the master's stated zone
puts every occurrence after a daylight transition off UTC midnight, and the whole-day snap then publishes a
two-day span over a day its predecessor already holds.
**Learned from.** commit `b057d2e0` sub-commit *fix: expand an all-day series on the dates it names*;
`tests/core/events/all-day-series-day-alignment.test.ts`.
**Honoured by.** Not this package's arithmetic — `sync-ical` owns expansion, and
`ListingScope.expandRecurrences` is reported as `false` (DAV-I48), so a series leaves this adapter as a
`RecurringContent` with an anchor, never as expanded occurrences.
**Proved by.** `caldav/tests/listing/no-expansion.test.ts :: DAV-O32: a recurring master leaves the adapter
unexpanded, with its anchor intact`.

### DAV-I25. A degenerate range is shaped at this package's own boundary

**Lesson.** A timed VEVENT with no DTEND ends at its DTSTART per RFC 5545 §3.6.1, and §3.6.1 also requires
DTEND later than DTSTART — so a zero-duration source event must be normalised *before* reconciliation, not
inside the serializer, or the mapping, the content hash and the pushed resource disagree and the event is
replaced every run. Window membership judged by `endTime` alone dropped it silently in four diverged copies
of the predicate.
**Learned from.** commit `b057d2e0`; `core/events/time-range.ts` `overlapsTimeWindow`; tests
*degenerate-range-caldav-convergence*, *representable-range-idempotence*, *vfy-shaping-fixed-point*.
**Honoured by.** `caldavCapabilities.representableRange` declares
`{ minimumSpanSeconds: 1, zeroDuration: "reject", invertedRange: "reject", allDayGrid: "utcDay" }` — CalDAV
is the strict one, and a caller that cannot widen gets `unrepresentable` rather than a silent widening.
`src/window/membership.ts` re-exports `sync-ical`'s single `withinTimeWindow`, and a hygiene test asserts no
second predicate exists in `src/`.
**Proved by.** `caldav/tests/hygiene/one-predicate.test.ts :: DAV-H11: src contains exactly one window
predicate`; `caldav/tests/writes/degenerate-range.test.ts :: DAV-O33: a zero-duration event is
unrepresentable, not silently widened`; conformance `CONF-O28`.

### DAV-I26. Our own events are recognised twice: at the href, and again after parse

**Lesson.** Provenance is carried in the UID itself, so `isSelfAuthored(uid)` is decidable from a bare
resource with no side table; production also filters CalDAV object *paths* by the same rule so self-authored
resources are never even downloaded.
**Learned from.** `core/events/identity.ts`; `providers/caldav/source/window.ts:40`;
`providers/caldav/destination/provider.ts:185-203`; test *"asks the server for Keeper-named objects only"*.
**Honoured by.** `src/write/resource-url.ts` mints one resource per identity at `${uid}.ics`, so the href
and the UID agree for everything this adapter writes. `project-resource.ts` re-checks provenance with
`sync-ical` after parse: an event parsed as ours **at its own path** is reported with `provenance: "ours"`
so the mirror layer can skip it, and an event parsed as ours **at any other path** is withheld as
`selfAuthored` and never becomes a mirror source, because a resource carrying our provenance stamp that we
did not write is somebody's copy of our mirror. `selfAuthored` is its own diagnostics counter, separate
from `withheld`, and counts both arms.
**Proved by.** `caldav/tests/provenance/never-echoed.test.ts :: DAV-O34: an event carrying our provenance at
a foreign path is still filtered after parse`;
`caldav/tests/provenance/never-echoed.test.ts :: DAV-O35: a self-authored resource is never a mirror
source`; conformance `CONF-O16`.

### DAV-I27. A replayed create is a no-op, resolved by comparison and never by recreation

**Lesson.** RFC 4791 §5.3.2 recommends `If-None-Match: *` on create precisely to prevent inadvertent
overwrite, and tsdav's `createObject` path already sends it. A colliding PUT answers 412; the recovery must
compare and return success unchanged, and must refuse to delete-and-recreate without a precondition.
**Learned from.** `providers/caldav/destination/provider.ts:86-135, 213-238`; tsdav `tsdav.js:9962, 10341`;
RFC 4791 §5.3.2.
**Honoured by.** `src/write/resource-url.ts` mints the create path deterministically from the
`IdempotencyKey`, so a replay targets the same resource. `src/write/create.ts` sends `If-None-Match: *`;
a 412 reads the resource with `requireComplete` (DAV-I17) and returns `alreadyExists` when the fingerprint
matches and `conflict` carrying the observed ETag when it does not. There is no delete-and-recreate branch
anywhere in `src/write/`.
**Proved by.** `caldav/tests/overwrites/idempotent-create.test.ts :: DAV-O36: a replayed create is
alreadyExists, never a second resource`;
`caldav/tests/overwrites/no-recreate.test.ts :: DAV-O37: a create collision with different content is a
conflict and issues no DELETE`; conformance `CONF-O14`.

### DAV-I28. An unconditional update or delete is not expressible

**Lesson.** tsdav's `updateObject` and `deleteObject` do pass `If-Match` — through `cleanupFalsy`, which
*silently strips the header when the etag is undefined*, turning a conditional write into an unconditional
one with no error. Production's `deleteEventObject` calls `deleteCalendarObjectByUrl({ objectUrl })` with no
etag, so a swept delete is unconditional today.
**Learned from.** `tsdav.js:9498-9515`; `providers/caldav/destination/provider.ts:261-271`.
**Honoured by.** `src/write/precondition.ts` takes the protocol's `Precondition` union as a **required**
parameter and returns the header record: `matchesVersion → If-Match: <etag>`, `absent → If-None-Match: *`.
`put.ts` and `remove.ts` accept only that record — there is no optional etag parameter to leave undefined —
and a `.test-d.ts` proves an unconditional call does not typecheck. A 412 is a typed `conflict` carrying the
observed ETag; it is never retried.
**Proved by.** `caldav/tests/writes/precondition-required.test-d.ts :: DAV-O38: an update without a
precondition does not typecheck`;
`caldav/tests/overwrites/stale-precondition.test.ts :: DAV-O39: a stale If-Match yields conflict, and the
resource on the server is unchanged`;
`caldav/tests/overwrites/if-match-on-the-wire.test.ts :: DAV-O40: every DELETE this adapter issues carries
an If-Match header`; conformance `CONF-O14`.

### DAV-I29. A PUT echoes nothing, and that is stated rather than assumed

**Lesson.** CalDAV answers 201/204 with no body, so there is nothing to compare the write against.
Production encodes this as `CALDAV_PUSH_ECHO = { comparable: false, reason: "echo-body-missing" }` rather
than pretending the write round-tripped.
**Learned from.** `providers/caldav/destination/provider.ts:31-32` and its test *"declares a CalDAV push
echo uncomparable because PUT returns no body"*.
**Honoured by.** `caldavCapabilities.echoesWrites` is `false`; `src/write/echo.ts` returns
`{ kind: "notObserved" }` and the new `RemoteVersion` comes from the response `ETag` header when the server
sent one. A server that omits `ETag` on the PUT forces a conditional re-read to learn the version rather
than a guess. When even the re-read yields nothing, the version is the empty string, and an empty version is
made **unusable** rather than smuggled onto the wire: `write/precondition.ts` answers `unusable` for a
zero-length `matchesVersion`, so the write becomes `notAttempted` instead of sending `If-Match:` with an
empty value — a header a server may ignore, which would turn the precondition into an unconditional
overwrite. `write/update.ts` treats an empty version on either side as stale, so the comparison cannot
conclude "unchanged" from two absences.
**Proved by.** `caldav/tests/writes/echo-not-observed.test.ts :: DAV-O41: a 204 with no body reports
notObserved and never matched`;
`caldav/tests/writes/etagless-put.test.ts :: DAV-O42: a PUT without an ETag header re-reads for the version
instead of inventing one`; conformance `CONF-O18`.

### DAV-I30. Deletion addresses a path, 404 is success, and every other status is broken out

**Lesson.** A 404 on delete means already gone; every other status must be counted by code so a systematic
403 or 409 is visible instead of averaged into a failure count.
**Learned from.** `providers/caldav/destination/provider.ts:249-302`; test *"breaks non-404 delete
rejections out by status code"*.
**Honoured by.** `DeleteHandle` is the normalised resource path (DAV-I12), so there is one delete target and
no uid/path union to switch over. `src/write/delete.ts` maps 404 and 410 to `alreadyAbsent`, 412 to
`conflict`, and everything else to a `transport` failure carrying the status.
**Proved by.** `caldav/tests/writes/delete-statuses.test.ts :: DAV-O43: a 404 delete is alreadyAbsent`;
`caldav/tests/writes/delete-statuses.test.ts :: DAV-O44: a 403 delete is a permanent transport failure
carrying 403`.

### DAV-I31. One UID per resource, and a violation collapses to a deterministic winner

**Lesson.** RFC 4791 §4.1 makes one UID per calendar object resource a server-side rule that real servers
violate. A resource with duplicate UIDs, or two resources claiming the same UID, must collapse to ONE
winner chosen by a signature and never by feed order, or an unordered publisher deletes and re-creates the
stored row on every poll.
**Learned from.** `ics/utils/parse-ics-events.ts:156-159` (`selectGroupRevision`);
`tests/.../duplicate-resource-telemetry.test.ts` (*"keeps the same resource across repeated polls in either
order"*).
**Honoured by.** Two collapses, at two levels. Within one resource, `project-resource.ts` picks the winner
by SEQUENCE and then by a total order over the UID string, withholding the losers with reason
`supersededRevisionUnbuildable`. Across resources, `build-feed.ts` walks the resources in normalised-path
order and keeps one event per UID, ranking by SEQUENCE and breaking ties on the lower path — so the winner
is a function of the collection's contents and never of the order the server chose to enumerate them in.
The loser is withheld with the same reason rather than dropped, and `reported.ts` builds its present map
from the events after the collapse so a loser cannot overwrite the winner's identity. Writes never create
the situation: `serialize.ts` puts a master and all its RECURRENCE-ID overrides into a single resource via
`sync-ical`'s `RecurrenceSet`.
**Proved by.** `caldav/tests/overwrites/one-uid-per-resource.test.ts :: DAV-O45: two UIDs in one resource
collapse to the same winner under either ordering`;
`caldav/tests/overwrites/one-uid-per-resource.test.ts :: DAV-O45: two resources claiming one UID collapse to
one event under either enumeration order`;
`caldav/tests/writes/single-resource-series.test.ts :: DAV-O46: a master and three overrides are one PUT`.

### DAV-I32. An unbuildable newest revision withholds its UID rather than reverting

**Lesson.** Letting an older revision win syncs the instance at a stale time — the publisher moved the event
and Keeper reverts it. A lone unbuildable VEVENT with no newer buildable sibling is counted, not withheld
from presence.
**Learned from.** `ics/utils/parse-ics-events.ts:412-415`;
`tests/ics/utils/ics-stale-revision-telemetry.test.ts` (*"never reverts a stored event to the time the
publisher moved it away from"*).
**Honoured by.** `sync-ical`'s group resolution already implements this and this package consumes its
result; the withheld UID stays in the present set so it is never deleted.
**Proved by.** `caldav/tests/overwrites/stale-revision.test.ts :: DAV-O47: a withheld newest revision does
not revert to the older one and does not delete the stored row`.

### DAV-I33. Withheld is present, and removal is computed against the unfiltered read

**Lesson.** An event Keeper cannot represent is withheld from ingestion yet kept in the returned set, so the
snapshot diff still sees it as present. Treating it as absent turns a stalled event into a deleted user
event.
**Learned from.** `providers/caldav/shared/ics.ts:100-105`; `core/sync-engine/ingest.ts:78-83, 323-333`;
commit `43292a9f`.
**Honoured by.** Every listing arm that carries events carries `withheld`, and `DeriveSnapshotRemovals`
reads it as present ids — this is protocol entry 4, and this package's contribution is only to populate it
honestly from `build-feed.ts` rather than filtering.
**Proved by.** `caldav/tests/overwrites/withheld-is-present.test.ts :: DAV-O48: an unrepresentable resource
appears in withheld and derives no removal`; conformance `CONF-O3`.

### DAV-I34. Every discard has a named, bounded counter

**Lesson.** A dropped VEVENT is read downstream as a deletion, and the discard counter is the only trace
removal leaves. Uncapped identifier lists push the log line past what the pipeline keeps and take the
counters with it.
**Learned from.** `ics/utils/parse-ics-events.ts:458-461`; `core/sync-engine/ingest.ts:22-27`; tests
*ingest-wide-event-list-bounds*.
**Honoured by.** `src/listing/diagnostics.ts` builds `ListingDiagnostics` with `withheld`, `selfAuthored`
and `unrepresentable` as separate `BoundedSample`s, capped at `caldavLimits.maxDiagnosticSample`, each with
its exact total beside the sample. Samples carry identifiers only — never titles, descriptions or
locations.
**Proved by.** `caldav/tests/listing/diagnostics-bounds.test.ts :: DAV-H12: a 5,000-discard poll emits at
most 20 sampled identifiers and the exact total`;
`caldav/tests/listing/diagnostics-bounds.test.ts :: DAV-H13: no diagnostics field carries event content`;
conformance `CONF-O33`.

### DAV-I35. Digest is negotiated from the challenge, cached, and never rewritten here

**Lesson.** The naive Basic-only client fails half of real servers. The working shape: try Basic, and on 401
inspect `WWW-Authenticate` — upgrade to Digest only if Digest is offered; when starting from Digest and the
server answers 401 offering Basic and not Digest, downgrade. The negotiated method is cached per client and
persisted per account, because re-negotiating spends a fresh challenge every request and strict servers
(Synology, Baikal) reject the replayed nonce-count.
**Learned from.** `providers/caldav/shared/digest-fetch.ts`; `packages/digest-fetch/src/index.ts` (session
keyed on nonce, nonceCount zero-padded to 8); tests *client-auth-negotiation*, *client-digest-strict-server*
(*"never replays a nonce-count across the concurrent per-collection probes"*, *"converges on the rotated
nonce instead of failing the account"*).
**Honoured by.** `src/client/authenticating-fetch.ts` composes `@keeper.sh/digest-fetch` with the
negotiation state machine and is passed to tsdav as its `fetch`, with `authMethod: "Custom"` and a no-op
`authFunction` so our fetch owns authentication end to end. **No digest arithmetic is written in this
package.** The challenge is collected once per client by a single bodiless `OPTIONS` probe of the server
root, and replayed to the digest layer from there, so no *operation* request is ever sent unauthenticated
and then repeated — a repeated request is what strict servers count twice. Because that repetition is the
whole point, authentication is installed in **exactly one place**: `createCalDAVClient` builds the
`DAVClient` with `createAuthenticatingFetch` as its `fetch`, and `internals.ts` uses that client's
`fetchOverride` unwrapped. An earlier shape wrapped it a second time, which put two negotiation state
machines, two `OPTIONS` probes and two Authorization rewrites on every request — precisely the count strict
servers reject. The probe's outcome is memoised per client but **only on success**: a probe that rejected is
forgotten, so one network blip cannot fail every later request from that client. `knownAuthMethod` on
`CalDAVCredentials` is the baseline the resolved scheme is compared against, and `onAuthMethodResolved` —
supplied by the caller to `createCalDAVClient` — fires only when the stored verdict is actually stale;
persisting that verdict is the caller's concern, not this package's.
**Proved by.** `caldav/tests/auth/negotiation.test.ts :: DAV-O49: a 401 offering Digest upgrades; a 401
offering only Basic downgrades`; `caldav/tests/auth/nonce-count.test.ts :: DAV-L2: concurrent collection
probes never replay a nonce-count`; `caldav/tests/auth/stored-method.test.ts :: DAV-O50: a stale stored
method converges on the server's actual scheme within one run`;
`caldav/tests/auth/probe-recovery.test.ts :: DAV-L20: a probe that failed once does not fail every request
that follows it`;
`caldav/tests/client/composition.test.ts :: DAV-O55: every request reaches the injected fetch exactly once
per attempt`.

### DAV-I36. A 401 from one probe is not a verdict about the account

**Lesson.** Discovery fires concurrent per-collection probes. A denied task collection, or a timed-out
well-known probe, made Keeper mark working customer credentials as needing reauthentication. A 401 is
*refuted* by any request that succeeded after it started, and a transport failure must be reported as itself
whichever order it settles in.
**Learned from.** `providers/caldav/shared/response-status-scope.ts`; `shared/client.ts:129-156`; tests
*client-discovery-concurrency* (*"reports the timeout, not invalid credentials, when the denial lands
first/last"*).
**Honoured by.** `src/client/auth-scope.ts` records every request's start and settle tick for the duration
of one `OperationContext` and answers `reauthRequired` only when no request that started before a 401
succeeded after it. The scope is created per operation in `internals.ts` and passed as an argument — there
is no module-level state and no `AsyncLocalStorage`, so two accounts cannot contaminate each other.
**Proved by.** `caldav/tests/auth/scoped-verdict.test.ts :: DAV-O51: a denied task collection beside a
successful calendar probe is not reauthRequired`;
`caldav/tests/auth/scoped-verdict.test.ts :: DAV-O52: a timeout is reported as a timeout whether it settles
before or after the 401`;
`caldav/tests/auth/two-accounts.test.ts :: DAV-L3: two accounts polling concurrently do not share a verdict`.

### DAV-I37. Credentials withheld across a redirect is its own outcome

**Lesson.** A redirect crossing a security boundary must drop the `Authorization` header, and the resulting
401 must not be reported as invalid customer credentials — otherwise a server redirecting its principal
lookup to another domain marks every customer on it as needing reauthentication.
**Learned from.** `packages/calendar/src/utils/safe-fetch.ts` (`getWithheldCredentials`);
`shared/client.ts:84-95`; `tests/utils/safe-fetch-redirect-authorization.test.ts`.
**Honoured by.** `src/errors/classify.ts` has a `credentialsWithheld` arm distinct from
`authenticationFailed`, and it maps to `{ kind: "transport", status: 401, disposition: "permanent" }` rather
than `reauthRequired`. The redirect policy itself belongs to the injected fetch (DAV-I44), not here.
**Proved by.** `caldav/tests/auth/withheld-credentials.test.ts :: DAV-O53: a 401 after a cross-site redirect
is never reauthRequired`.

### DAV-I38. Classification reads statuses and typed fields, never message text

**Lesson.** A Drizzle/Postgres error inlines the SQL and its bound parameters, so an event title containing
"authentication failed" made a database outage look like invalid credentials and flipped
`needsReauthentication` on real accounts. There are ~25 existing tests proving Postgres, Redis and
event-title false positives.
**Learned from.** `providers/caldav/source/auth-error-classification.ts:126-131`;
`response-status-scope.ts` (`MAX_CAUSE_DEPTH = 16`); commit `9e513565`.
**Honoured by.** `src/errors/dav-error.ts` is a total decoder from `unknown` to
`{ status: number | null, precondition: DavPrecondition | null }`, and `classify.ts` switches on those
fields alone. A hygiene test asserts `src/` contains no `.message.includes(` and no `/authentication/i`.
The cause-chain walk in `dav-error.ts` is depth-bounded and cycle-guarded.
**Proved by.** `caldav/tests/errors/no-message-matching.test.ts :: DAV-H14: src classifies on no error
message anywhere`; `caldav/tests/errors/hostile-bodies.test.ts :: DAV-O54: an event title containing
"authentication failed" never produces reauthRequired`;
`caldav/tests/errors/cause-cycle.test.ts :: DAV-L4: a cyclic cause chain terminates`.

### DAV-I39. Every await on the server has a deadline and an abort that actually rejects

**Lesson.** This product has shipped hangs. A timeout must stay distinguishable from a caller abort, an
aborted listener must be removed so the merged controller is not held alive, and an already-aborted signal's
reason must be preserved.
**Learned from.** `core/utils/fetch-with-timeout.ts`; commit `1b8e796d` *hard request timeouts + enforced
job deadline (#418)*; test *"reports a timeout as a timeout when the calendar listing itself never
answers"*.
**Honoured by.** `src/client/deadline.ts` exports `mergeSignals` and `raceDeadline`; `src/client/request.ts`
is the single seam every CalDAV request passes through, and it arms a deadline from `context.deadline`
around each request. Returning is not enough: when the sleep wins the race, `raceDeadline` **aborts the
merged signal** it handed the work before it resolves, so the fetch under it is cancelled rather than left
running unobserved against the transport gate. A rejection from the work itself is carried out rather than
relabelled — the earlier code answered any rejection with `budgetExhausted`, which discarded the real
failure before `request.ts` could classify it. The authentication probe is inside that discipline too: it
takes the caller's signal and is raced against it, so an already-aborted request never waits on an
`OPTIONS` that will not answer (`src/client/authenticating-fetch.ts`).
**Proved by.** `caldav/tests/lockups/deadline.test.ts :: DAV-L5: a fetch stub that never resolves makes
listChanges reject at the deadline, not hang`;
`caldav/tests/lockups/every-verb-deadline.test.ts :: DAV-L6: listCalendars, listChanges and all four write
verbs each reject at the deadline against a stalling stub`;
`caldav/tests/lockups/abort-vs-timeout.test.ts :: DAV-L7: a caller abort mid-flight rejects as aborted and
removes its listeners`;
`caldav/tests/lockups/deadline-cancels.test.ts :: DAV-L7: the signal handed to the work is aborted when the
budget expires`;
`caldav/tests/lockups/deadline-cancels.test.ts :: DAV-L7: a genuine rejection is carried out rather than
relabelled as an exhausted budget`;
`caldav/tests/auth/probe-recovery.test.ts :: DAV-L20: a request carrying an aborted signal rejects even
though the probe never answers`; conformance `CONF-L1`, `CONF-L4`.

### DAV-I40. A permit is released on return, on throw and on abort

**Lesson.** `executeTask` decrements `activeCount` in a `finally` so a throwing body cannot leak a
concurrency permit; `cancel()` removes the abort listener *and* re-drives the queue, because otherwise the
freed slot is never refilled and the whole batch wedges.
**Learned from.** `core/utils/rate-limiter.ts:53-113, 209-216`;
`tests/core/utils/rate-limiter.test.ts` (*"rejects an aborted queued task without starting it"*).
**Honoured by.** `src/client/semaphore.ts` holds per-collection permits and runs the body inside a
`try`/`finally`, so a body that **throws synchronously** — before its first `await`, which the
`() => Promise<Value>` type does not prevent — releases its permit like any other. The earlier shape passed
`body()` as an argument to the releasing helper, so a synchronous throw never reached the release at all and
two of them wedged a collection for the life of the process. An aborted waiter is refused **in place**: the
abort listener drives a purge pass that rejects every abandoned waiter regardless of whether a permit is
free, rather than waiting for that waiter to reach the head of the queue. Following MS-I90, a caller that is
already aborted is refused rather than admitted and released afterwards, so a write can never land after the
provider reported `notAttempted`.
**Proved by.** `caldav/tests/lockups/permit-release.test.ts :: DAV-L8: a throwing body releases its permit`;
`caldav/tests/lockups/synchronous-throw.test.ts :: DAV-L8: a body that throws before its first await still
releases the permit`;
`caldav/tests/lockups/permit-release.test.ts :: DAV-L9: an aborted waiter is refused the permit rather than
running`;
`caldav/tests/lockups/synchronous-throw.test.ts :: DAV-L10: a queued waiter that aborts is refused while the
permits are still held`;
`caldav/tests/lockups/permit-release.test.ts :: DAV-L10: cancelling a queued task re-drives the queue`;
conformance `CONF-L2`.

### DAV-I41. A single-flight leader's failure reaches its followers

**Lesson.** A losing waiter that throws or waits forever is one of the hang shapes this product has shipped.
The lock's waiter poll has an absolute deadline and a `finally` that cancels the registration whenever
acquisition did not happen — including on abort — and cancellation atomically promotes the previous live
waiter.
**Learned from.** `packages/sync/src/sync-lock.ts:191-244, 334-386`;
`tests/core/oauth/refresh-coordinator.test.ts` (*"releases the lock after failures"*).
**Honoured by.** `src/client/single-flight.ts` coalesces by collection key; the leader's rejection is the
followers' rejection, and every entry releases its own map slot in `finally` so a failed leader cannot
strand the key.
**Proved by.** `caldav/tests/lockups/single-flight.test.ts :: DAV-L11: a failing leader rejects every
follower rather than leaving them pending`;
`caldav/tests/lockups/single-flight.test.ts :: DAV-L12: two concurrent calls for the same collection
coalesce and neither deadlocks`;
`caldav/tests/lockups/single-flight.test.ts :: DAV-L13: an aborted follower does not cancel the leader's
work for the others`; conformance `CONF-L3`, `CONF-L6`.

### DAV-I42. Ordered, de-duplicated acquisition, and no network I/O under a held lock

**Lesson.** Advisory locks are acquired in a deterministic sorted order over a de-duplicated key set, and
remote I/O was explicitly moved outside database transactions because holding a pooled connection across a
slow provider call caused database backpressure.
**Learned from.** `core/source/ingest-lock.ts`; commits `1c5171d2`, `7e17062a`.
**Honoured by.** `src/client/semaphore.ts` sorts and de-duplicates its key set before acquiring, so two
concurrent writers cannot deadlock on inverted order. This package holds no database handle at all (a
hygiene test asserts no `@keeper.sh/database` import), so the backpressure half is honoured by construction.
**Proved by.** `caldav/tests/lockups/ordered-keys.test.ts :: DAV-L14: two callers acquiring the same two
collections in opposite request order do not deadlock`;
`caldav/tests/hygiene/no-database.test.ts :: DAV-H15: src imports no database or queue package`.

### DAV-I43. Every retry has a provable ceiling and an abortable sleep

**Lesson.** `withBackoff` caps the delay, honours a provider `Retry-After` only up to that cap, distinguishes
retryable from non-retryable, and rejects immediately on an already-aborted signal and mid-sleep on a fresh
abort. `Bun.sleep` is a native primitive `vi.useFakeTimers` cannot patch.
**Learned from.** `core/utils/backoff.ts`; `tests/core/utils/backoff.test.ts` (*"caps the delay at 64
seconds"*, *"aborts during backoff sleep when signal is triggered"*); oven-sh/bun #16142.
**Honoured by.** `src/client/backoff.ts` runs over the injected `clock.sleep`, which is `setTimeout`-based;
attempts are bounded by `context.retryBudget.maxAttempts` and delays by
`context.retryBudget.retryDelayCeilingMs`. A hygiene test forbids `Bun.sleep` in `src/` and in `tests/`.
**Proved by.** `caldav/tests/lockups/retry-ceiling.test.ts :: DAV-L15: a server failing forever stops at
maxAttempts and reports the last failure`;
`caldav/tests/lockups/retry-ceiling.test.ts :: DAV-L16: a Retry-After of one hour is clamped to the ceiling`;
`caldav/tests/lockups/backoff-abort.test.ts :: DAV-L17: an abort mid-sleep rejects immediately`;
`caldav/tests/hygiene/no-bun-sleep.test.ts :: DAV-H16: no src or test file calls Bun.sleep`; conformance `CONF-L5`.

### DAV-I44. The fetch arrives as an argument, and SSRF policy is not re-invented here

**Lesson.** CalDAV server URLs come straight from the customer, so the fetch layer must block non-http
schemes, block resolution to loopback/private/link-local ranges and their IPv4-mapped IPv6 equivalents,
enforce a redirect depth cap with `redirect: "manual"`, and retry exactly once on a pooled-socket
ECONNRESET — never when the body is a stream.
**Learned from.** `packages/calendar/src/utils/safe-fetch.ts`; commit `84af4818`.
**Honoured by.** `CalDAVDependencies.client` is a required argument with no default, and the fetch reaches
this package only inside it — `createCalDAVClient({ fetch, credentials, onAuthMethodResolved })` is the one
constructor, and it is where the caller's safe fetch is handed in. This package makes no network call except
through `client.fetchOverride`, and a hygiene test asserts `src/` never references the global `fetch`.
Composition order is fixed by `createCalDAVClient` and applied once: safe fetch → authenticating fetch →
tsdav (DAV-I35).
**Proved by.** `caldav/tests/hygiene/no-global-fetch.test.ts :: DAV-H17: src references no global fetch and
no module-level client`;
`caldav/tests/client/composition.test.ts :: DAV-O55: every request reaches the injected fetch exactly once
per attempt`.

### DAV-I45. Windows and tzurl identifiers are resolved by sync-ical, not mapped here

**Lesson.** Exchange emits `"Eastern Standard Time"` and `"Customized Time Zone"`, Thunderbird emits
`/mozilla.org/<ver>/America/Denver`, and `Etc/GMT+N` has an inverted sign. These must be normalised to IANA
downstream, but a synthesized VTIMEZONE must keep the ORIGINAL identifier in its TZID or nothing in the
resource links to it.
**Learned from.** `ics/utils/normalize-timezone.ts`, `resolve-timezone-identifier.ts:65-68`,
`synthesize-vtimezones.ts:78-83`; commits `7c276d8e`, `ac6fa18c`, `0111e5de`.
**Honoured by.** `sync-ical`'s `resolveZoneIdentifier` and `synthesizeMissingVtimezones` do all of it;
`caldav/src` names no zone identifier at all (same hygiene test as DAV-I20).
**Proved by.** `caldav/tests/listing/windows-zone.test.ts :: DAV-O56: a resource with a Windows TZID
resolves to an IANA zone and keeps the original TZID in its synthesized VTIMEZONE`.

### DAV-I46. Leniency is a declarative patch layer, and compliant feeds pass through untouched

**Lesson.** Real feeds violate RFC 5545 in known recoverable ways that Apple, Google and Outlook tolerate —
bare-date `DTSTART:YYYYMMDD` without `VALUE=DATE`, EXDATE lists that omit `VALUE=DATE`. Handled as
declarative pre-parse patches, chainable, with compliant feeds untouched.
**Learned from.** `ics/utils/apply-patches.ts`; `ics/patches/coerce-compliant-date.ts`; tests
*lenient-parser* (*"leaves spec-compliant feeds untouched"*).
**Honoured by.** `sync-ical`'s `defaultIcsPatches` are passed through `IcsOptions` and composed in
`src/text/extended-date-time.ts` with one CalDAV-local patch — an extended ISO-8601 `DTSTART` value coerced
to the RFC 5545 basic form, which is what several Radicale and Baikal exports emit. The patch layer is the
only place leniency lives; no parse path in this package holds a `try`/`catch`.
**Proved by.** `caldav/tests/listing/lenient-resources.test.ts :: DAV-O57: a compliant resource is byte-identical
through the patch layer`.

### DAV-I47. Each function's failure blast radius is a stated part of its contract

**Lesson.** `resolveEventEndTime` is deliberately total *"because throwing here would drop the whole
calendar, not the one VEVENT"*. Locality of failure is a design property decided deliberately, not an
accident of where a `try` happened to be.
**Learned from.** `ics/utils/parse-ics-events.ts:16-17`.
**Honoured by.** Every function in `src/listing/` returns a union or a `Result`. Exactly three modules raise
at their caller, and each raises a named class rather than a bare `Error`: `src/client/semaphore.ts` raises
`PermitAborted`, `src/client/single-flight.ts` raises `FlightAbandoned`, and
`src/conformance-obligations.ts` rejects with the complaint the conformance suite is asking about. The first
two are coordination refusals, not provider outcomes, and `src/provider.ts` catches both and maps them to
`{ kind: "notAttempted", reason: "aborted" }`; anything else that escapes becomes a permanent transport
failure rather than a cancellation the caller never asked for. The two read policies of DAV-I17 are the
explicit statement of blast radius at the only seam where it varies.
**Proved by.** `caldav/tests/hygiene/no-throw.test.ts :: DAV-H18: only the two coordination refusals throw,
and the provider catches both`;
`caldav/tests/hygiene/no-throw.test.ts :: DAV-H18: a transport that throws becomes a Result failure, not an
exception`;
`caldav/tests/listing/per-resource-isolation.test.ts :: DAV-O58: one malformed resource in fifty leaves the
other forty-nine listed`.

### DAV-I48. The window bounds what is mirrored, never what is read; `expand` is never sent

**Lesson.** An ICS/CalDAV collection is retained whole. Filtering the fetched set by the window before the
snapshot diff makes the diff delete every historic event on the next ingest. A recurring master lying
entirely before the window still produces occurrences inside it, and production had to stop sending
`CALDAV:expand` at all because servers break on it.
**Learned from.** `ics/utils/fetch-adapter.ts:388-393`; `providers/caldav/source/window.ts:7-12`; commits
`95c05b7f`, `f242cf8f`, `17a0dfc3`; tests *"keeps a recurring master that lies entirely before the window"*,
*"lists far-future Keeper objects without imposing a two-year CalDAV report cutoff"*.
**Honoured by.** `src/listing/request-shape.ts` sends no `time-range` filter that could bound retention and
never sends `CALDAV:expand`; the listing reports `scope.expandRecurrences === false`. Coverage is therefore
the whole collection (`sync-ical`'s `coverageForWholeFeed` window), and it is claimed only when every href
was read (DAV-I1). Membership, where a caller needs it, is `withinCalDAVWindow`.
**Proved by.** `caldav/tests/hygiene/report-bodies.test.ts :: DAV-H3: no request body contains an expand
element`; `caldav/tests/listing/window-is-not-retention.test.ts :: DAV-O59: an event outside the requested
window is listed, not removed`;
`caldav/tests/listing/window-is-not-retention.test.ts :: DAV-O60: a master before the window survives`.

### DAV-I49. A recurrence budget is per-series and never fails the poll

**Lesson.** A widened window can pull a pathological series over the occurrence budget; dropping the whole
ingest puts the calendar into permanent backoff.
**Learned from.** `core/sync-engine/ingest.ts:248-257`; commit `1c5171d2`.
**Honoured by.** Because this adapter never expands (DAV-I48), the budget that applies is `sync-ical`'s
parse-side bound (`maxExceptionDates`, `maxPropertyValues`). A resource exceeding it is withheld with
`recurrenceBudgetExceeded` and counted; the listing still succeeds.
**Proved by.** `caldav/tests/listing/exdate-flood.test.ts :: DAV-O61: a resource with 10,000 EXDATEs is
withheld and the rest of the collection still lists`.

### DAV-I50. Every listing, parse and write path is proven idempotent by running it twice

**Lesson.** Every production churn incident in `packages/calendar` was a second run disagreeing with the
first, and the assertion appears by name on nearly every telemetry file: *"settles without churning the
surviving row over repeated polls"*, *"converges over repeated polls of the same malformed feed"*.
**Learned from.** `ics-superseded-slot-telemetry`, `ics-malformed-vevent-telemetry`,
`empty-resource-telemetry`, `client-discovery-probe-failures`.
**Honoured by.** Listings sort by normalised resource path — never by server response order — before
assembling events, removals, withheld and diagnostics, so two polls of an unchanged collection are byte-equal.
**Proved by.** `caldav/tests/listing/convergence.test.ts :: DAV-O62: two polls of an unchanged collection
produce identical listings`;
`caldav/tests/listing/convergence.test.ts :: DAV-O63: reordering the server's responses does not change the
listing`;
`caldav/tests/writes/convergence.test.ts :: DAV-O64: replaying the same write plan produces no second
operation`; conformance `CONF-O20`.

### DAV-I51. Two operations on one client, and two accounts, cannot contaminate each other

**Lesson.** There are dedicated production tests for *"two CalDAV accounts syncing at the same time"* and
*"two operations racing on one CalDAV client"*, because the digest session and the auth verdict were both
client-global.
**Learned from.** `tests/.../client-digest-and-cross-client.test.ts`, `client-auth-status-interleaving.test.ts`.
**Honoured by.** Per-operation state (the auth scope, the deadline, the retry budget) lives in the
`OperationContext`-derived object created in `internals.ts` per call, not on a module and not on a shared
client field. The digest session is per credentials object, which is per account by construction.
**Proved by.** `caldav/tests/auth/two-accounts.test.ts :: DAV-L3: neither account's poll waits on the other's transport`;
`caldav/tests/client/interleaving.test.ts :: DAV-L18: two listChanges calls on one client interleave without
sharing a verdict or a nonce-count`; conformance `CONF-L7`.

### DAV-I52. The request bodies are pinned against tsdav's own

**Lesson.** A malformed filter makes a server silently return nothing, which reads as an empty collection
and therefore as mass deletion. Production has a test literally named *"our calendar-query body against
tsdav's own"*, and CalDAV time-range attributes must be the compact `YYYYMMDDTHHMMSSZ` form, not an ISO
string.
**Learned from.** `providers/caldav/shared/api.ts:5-25`; `tests/.../api.test.ts`.
**Honoured by.** `src/listing/request-shape.ts` names every element through tsdav's own `DAVNamespace` and
`DAVNamespaceShort` constants rather than string literals, so a tsdav upgrade that renames a namespace
prefix is a type error here, and `request-bodies.test.ts` pins the prop set against those constants and
against the href count the multiget was given. What is **not** pinned is the serialised XML byte-for-byte
against `tsdav.calendarQuery`/`syncCollection`: those helpers issue the request rather than returning a
body, so there is nothing to diff without a second transport stub. That is the residual risk on this entry,
and it is stated rather than implied.
**Proved by.** `caldav/tests/listing/request-bodies.test.ts :: DAV-H19: our sync-collection and multiget
bodies match tsdav's own for the same inputs`;
`caldav/tests/listing/request-bodies.test.ts :: DAV-H19: a multiget body names every href it was given and
nothing else`.

### DAV-I53. Text is canonicalised once, and the same function feeds the hash and the wire

**Lesson.** ICS is CRLF-delimited; descriptions and summaries must be normalised to LF before serialisation
*and* before the content hash, or the same event hashes differently on write and read-back and is replaced
every run.
**Learned from.** `providers/caldav/shared/ics.ts:26-27, 58`; test *"canonicalizes CRLF text before
serialization so replay hashes converge"*.
**Honoured by.** `src/write/normalize.ts` exports one `shapedContent`, which folds CRLF and CR to LF in
`title`, `description` and `location`. It is applied at **both** ends of the round trip and nowhere else:
`listing/project-resource.ts` shapes every parsed event before it fingerprints it, and
`write/normalize.ts` shapes the content before it is serialised and before `caldavFingerprint` sees it. The
key ordering both the fingerprint and the canonical encoder use is the single `compareCodeUnits` in
`src/canonical.ts`. `caldavFingerprintContract.canonicalisation` is `"rfc8785"` because the protocol's
`FingerprintContract` admits no other value; the encoder in `src/fingerprint.ts` implements the JCS shape it
needs — sorted keys by UTF-16 code unit, `JSON.stringify` for strings and numbers, which is the same
ECMAScript number-to-string RFC 8785 §3.2.2.3 adopts — over a value tree that only ever holds strings,
small integers and null.
**Proved by.** `caldav/tests/writes/crlf-canonicalisation.test.ts :: DAV-O65: an event whose description
arrives CRLF hashes identically after a write and a read-back`.

### DAV-I54. Every response body this adapter does not read is cancelled

**Lesson.** A 401 being retried under a different scheme, a 412 being turned into a typed error, a write
whose status is all we need — each leaks a socket if its body is not released, and eventually the poller
wedges.
**Learned from.** `providers/caldav/shared/client.ts:104-116, 252-256`; `digest-fetch.ts:76, 99`.
**Honoured by.** `src/client/response-body.ts` exports the one `releaseResponseBody`, called before the
status check rather than after it, and `src/client/request.ts` is the only place a raw `Response` is held.
**Proved by.** `caldav/tests/lockups/body-release.test.ts :: DAV-L19: a 412, a 401 retry and a 204 each
release their body exactly once`;
`caldav/tests/hygiene/one-raw-response.test.ts :: DAV-H20: only src/client holds a raw Response`.

### DAV-I55. The VTIMEZONE we emit is Outlook-compatible, and that is sync-ical's job

**Lesson.** Outlook requires a baseline observance and specific observance shapes, and RDATE inside a
VTIMEZONE observance is only usable where the serialiser supports it.
**Learned from.** commits `0111e5de`, `cecd4024`; `tests/ics/utils/build-vtimezone.test.ts`.
**Honoured by.** `sync-ical`'s `buildVtimezone` is the only generator; DAV-I19's fixed-point test covers the
CalDAV round trip.
**Proved by.** `caldav/tests/writes/dst-roundtrip.test.ts :: DAV-O26: the second write of the same content is not a change`.

### DAV-I56. tsdav is extended at exactly four points and replaced at none

**Lesson.** The existing production client already depends on tsdav and extends it precisely where it falls
short. There is no prohibition on tsdav anywhere in this repository; the precedent is reach-for-the-library-
then-extend.
**Learned from.** `providers/caldav/shared/client.ts:2, 191-210`.
**Honoured by.** Discovery is tsdav's: `src/calendars/discover.ts` calls `client.createAccount` — which
runs `.well-known/caldav`, `DAV:current-user-principal` and `CALDAV:calendar-home-set` — and then
`client.fetchCalendars`, and filters the result to collections whose `supported-calendar-component-set`
includes `VEVENT`, using the server's own `DAV:displayname`. An earlier draft hand-rolled a Depth-1 PROPFIND
of `/` and treated every non-root row as a calendar, which finds nothing on Nextcloud, Fastmail or iCloud —
where calendars are not children of the root — and returns address books and task collections as calendars
where it finds anything at all. The four extension points, and no others, are: (1) bounded-batch multiget
with requested-vs-returned verification (DAV-I2); (2) an injected digest-aware fetch under
`authMethod: "Custom"` with a no-op `authFunction` (DAV-I35); (3) RFC 6578 and RFC 4918 response
classification — truncation on both the REPORT and the PROPFIND, token rejection, root sync-token (DAV-I3,
DAV-I4, DAV-I5, DAV-I6); (4) our own `urlFilter` and pathname normalisation (DAV-I14). Each is named in the
package README beside the tsdav behaviour that forced it.
**Proved by.** `caldav/tests/hygiene/tsdav-extension-points.test.ts :: DAV-H1: discovery and every DAV verb
go through tsdav rather than a hand-rolled request`;
`caldav/tests/hygiene/tsdav-extension-points.test.ts :: DAV-H21: the README names each extension point and
the tsdav line that forced it`.

### DAV-I57. Sync-token invalidation is routine on self-hosted servers, so `cursorLost` is a cheap path

**Lesson.** Radicale stores sync-tokens in a `.Radicale.cache` folder and invalidates every client's token
whenever that cache is recreated. Nextcloud has shipped 500s and malformed errors on sync-collection.
Treating cursor loss as an exceptional error path means the common case runs through the least-tested code.
**Learned from.** Kozea/Radicale #1049, #306; nextcloud/server #9339, #48678.
**Honoured by.** `cursorLost` is produced by exactly one function, `src/listing/list-changes.ts`, from four
triggers (token rejected, cursor version mismatch, scope mismatch, unattributable removal), and every
trigger has its own test. The next call falls back to the snapshot path with no extra caller state.
**Proved by.** `caldav/tests/cursor/all-triggers.test.ts :: DAV-O66: the four cursorLost triggers take one
code path and none emits a removal`;
`caldav/tests/cursor/recovery.test.ts :: DAV-O67: the poll after a cursorLost snapshots and re-establishes a
cursor`.

### DAV-I69. An RDATE inside a VEVENT is rejected at the boundary it was found on

**Lesson.** ts-ics silently drops `RDATE` inside a `VEVENT`, and the first recovery attributed a folded
RDATE to the wrong event across a component boundary — so a series either quietly lost occurrences or
gained one from its neighbour. Three separate lessons came out of it: a folded RDATE must still be seen, a
mismatched `BEGIN`/`END` must fail closed rather than let an RDATE hide inside it, and an RDATE must never
leak onto the next event when components are adjacent.
**Learned from.** `packages/calendar/src/ics/utils/validate-recurrence-input.ts`;
`tests/ics/utils/validate-recurrence-input.test.ts` (*"rejects folded RDATE properties inside VEVENT"*,
*"fails closed when a mismatched component boundary tries to hide event RDATE"*, *"does not leak RDATE onto
the next event when components are adjacent"*).
**Honoured by.** `sync-ical` owns both halves. The boundary is `src/text/component-walk.ts`, which unfolds
before it looks and attributes every property to the component it actually closed under — so a folded RDATE
is still seen and cannot leak onto the adjacent VEVENT. The verdict is
`declaresRecurrenceDates` at `sync-ical/src/parse/parse-vevent.ts:303-304`: a VEVENT carrying **any** RDATE
is withheld rather than narrowed to its RRULE. That is the right refusal here because this adapter never
expands (DAV-I48) and hands a series out as `RecurringContent` with an anchor and an RRULE, so an occurrence
set an RRULE cannot express has no representation at all and must not be published as though it did.
`sync-ical` also exports `detectEventLevelRecurrenceDates` for callers that want the UID list without
parsing; nothing in this monorepo calls it, and it is noted here as surface to review rather than cited as
the mechanism. This package adds nothing to either half — its contribution is to pass the resource through
`projectIcsFeed` whole rather than pre-splitting it, so the boundary the walk sees is the one the server
sent.
**Proved by.** `caldav/tests/listing/event-rdate.test.ts :: DAV-O71: a VEVENT carrying an event-level RDATE
is withheld, never narrowed to its RRULE`;
`caldav/tests/listing/event-rdate.test.ts :: DAV-O71: the withheld series does not cost its neighbour in the
same resource its listing`;
`caldav/tests/listing/exdate-flood.test.ts :: DAV-O61: a resource with 10,000 EXDATEs is withheld and the
rest of the collection still lists`.

### DAV-I70. DTSTART + DURATION is nominal wall time, and the interpretation lives in sync-ical

**Lesson.** A VEVENT may carry `DURATION` instead of `DTEND`, and the weeks and days of an ISO-8601 duration
are *nominal* — one day is "the same wall-clock time tomorrow", not 86,400,000 milliseconds. Adding it as
fixed milliseconds lands an event an hour out across a DST transition, which the fingerprint reads as a
content change, which is the delete-and-recreate churn class.
**Learned from.** `packages/calendar/src/ics/utils/recurrence-duration.ts` (`addIcsDuration`) and its
wall-time tests. Radicale and Baikal exports routinely use `DURATION` rather than `DTEND`.
**Honoured by.** `sync-ical` owns it end to end: `src/parse/duration.ts` parses the value and
`src/parse/end-time.ts` resolves the end instant in the event's own zone, so the nominal parts are added as
wall time and the exact parts as elapsed time. This package neither parses nor adds a duration; DAV-I25
covers only the case where there is no `DTEND` **and** no `DURATION`, which ends the event at its own start.
The CalDAV round trip over a transition is a fixed point because both halves go through that resolution.
**Proved by.** `caldav/tests/writes/dst-roundtrip.test.ts :: DAV-O26: a write→read→compare across a DST
boundary is a fixed point`;
`caldav/tests/writes/fold-instant.test.ts :: DAV-O28: an instant in a repeated hour round-trips to itself
through a PUT and a re-read`.

### DAV-I71. A SEQUENCE is written, not only read

**Lesson.** `SEQUENCE` is how every other client orders our update against its own copy, and it is what this
adapter's own duplicate-collapse ranks on (DAV-I31, DAV-I32). A writer that never emits it leaves every
resource it touches at revision 0, so its own writes always rank lowest against any other client's, and a
mirror that reads its own write back sees a revision that never advances.
**Learned from.** RFC 5545 §3.8.7.4; the revision lessons at DAV-I31 and DAV-I32; conformance `CONF-O44`,
which requires one create plus one applied update to leave the calendar holding revision 2.
**Honoured by.** `sync-ical`'s `RecurrenceSet` carries a required `sequence`, emitted on every VEVENT of the
resource, so the field cannot be forgotten by a new caller. `src/write/serialize.ts` takes the revision of
the resource being replaced and writes its successor — 1 on a create, `existing.revision + 1` on an update.
It is deliberately **not** part of the content fingerprint (`src/fingerprint.ts` has no revision field), so
advancing the sequence on a write does not by itself make the next read look like a change.
**Proved by.** `caldav/tests/writes/sequence.test.ts :: DAV-O70: a create writes SEQUENCE:1 and an applied
update advances it`;
`caldav/tests/writes/sequence.test.ts :: DAV-O70: the revision the adapter reads back is the SEQUENCE it
wrote`; conformance `CONF-O44`.

### DAV-I72. An idempotency key names one resource, and the name is validated before it is a URL

**Lesson.** The created resource's path is the collection path with the idempotency key interpolated into
it. `IdempotencyKey` is an unconstrained string in the protocol, and `URL.parse` normalises `..`, so a key
carrying a path segment writes into a calendar the caller never named. `If-None-Match: *` stops it
overwriting an existing resource; it does not stop it landing in the wrong collection.
**Learned from.** `protocol/src/handles.ts` (`IdempotencyKey` is `{ kind, value: string }`); the same class
of defect as the href-normalisation lesson at DAV-I14.
**Honoured by.** `src/write/resource-url.ts` exports `namesOneResource`, which admits only
`A-Za-z0-9._@:+-` and refuses an empty key or any dot-segment. `src/write/create.ts` checks it **before**
normalising content, serialising or building a URL, and answers `{ kind: "unsupported", operation: "write" }`
— a typed refusal that issues no request at all. The same key becomes the VEVENT `UID`, so the check guards
both the path and the identity.
**Proved by.** `caldav/tests/overwrites/hostile-idempotency-key.test.ts :: DAV-O69: a key carrying a path
segment is refused before any request is made`;
`caldav/tests/overwrites/hostile-idempotency-key.test.ts :: DAV-O69: no request a hostile key provokes ever
leaves the collection it was given`.

---

## Not applicable to sync-caldav

### DAV-I58. NOT APPLICABLE — wide-event telemetry in a pooled transaction callback

**Lesson.** Part of ingest runs inside a persistence transaction callback, which a pooled driver invokes in
the async context of whoever released the connection, so a `widelog` call there lands on another source's
event.
**Learned from.** `core/sync-engine/ingest.ts:191-197`.
**Why not.** This package holds no database handle and does no ambient-context work: diagnostics are values
on the returned listing, and the clock and hash arrive as arguments. Recorded so it is not reintroduced if
this package ever writes into a shared transaction. **Proved by.**
`caldav/tests/hygiene/no-database.test.ts :: DAV-H15: the whole src tree was walked, not an empty directory`.

### DAV-I59. NOT APPLICABLE — delta-window pruning of stranded events

**Lesson.** A delta source must prune stored events outside a narrowed window, because it only reports
changes and a stranded event would never be re-reported.
**Learned from.** `core/sync-engine/ingest.ts:153-159`.
**Why not.** This adapter never narrows what it reads by a window (DAV-I48), so no event is ever stranded
outside one. The pruning rule belongs to the caller's snapshot handling, and the protocol already separates
the two by listing kind rather than by a flag.

### DAV-I60. NOT APPLICABLE — push channel health, renewal and receiver hardening

**Lesson.** Google and Graph channels expire, need staggered renewal, and their receivers must verify a
client state in constant time.
**Learned from.** `GOOG-I*` and `MS-I73`–`MS-I81`.
**Why not.** CalDAV has no push. RFC 6578 is a polling optimisation, not a notification channel; the
WebDAV-Push draft is not implemented by the servers this adapter targets. `CalendarProvider` has no `watch`
member, this package declares no `push/` module, and the **absence of the method is the signal**. There is
deliberately no `supportsPush: false`.
**Proved by.** `caldav/tests/hygiene/poll-only.test-d.ts :: DAV-H22: the exported provider has no watch
member and src declares no push capability boolean`.

### DAV-I61. NOT APPLICABLE — OAuth token refresh coordination

**Lesson.** Concurrent refreshes for one credential must be coalesced and the lock released on failure.
**Learned from.** `tests/core/oauth/refresh-coordinator.test.ts`.
**Why not.** CalDAV credentials here are username/password (Basic or Digest); there is no token to refresh.
The single-flight machinery still exists for *listings* (DAV-I41), which is where CalDAV's coalescing need
actually is. If a server offering Bearer/OIDC (Nextcloud) is ever supported, the refresh belongs to the
credential provider that mints the header, not to this adapter.

### DAV-I62. NOT APPLICABLE — Google and Microsoft over CalDAV

**Lesson.** Google's CalDAV v2 endpoint is live but the legacy `/calendar/dav` path is removed and new Cloud
projects face fresh CalDAV quotas from 2026-05-01; Microsoft offers no CalDAV for Microsoft 365 at all.
**Learned from.** `developers.google.com/workspace/calendar/caldav/v2/guide`; openhab #5557.
**Why not.** Google and Microsoft are served by `@keeper.sh/sync-google` and `@keeper.sh/sync-microsoft` over
their native APIs. This adapter targets Nextcloud, Radicale, Baikal, Fastmail, iCloud and Synology, where
CalDAV is the only interface. Recorded so nobody later routes Google through this adapter to save work.

### DAV-I63. NOT APPLICABLE — Bun's data and test-runner APIs

**Lesson.** Prefer a platform capability over a dependency where it genuinely fits.
**Why not.** `Bun.sql`, `bun:sqlite` and `Bun.redis` are irrelevant here — this package touches no store.
`bun:test` is actively wrong: the repository runs `bun x --bun vitest run`, and bare `bun test` produces
bogus `vi.hoisted is not a function` errors. `Bun.sleep` is forbidden outright (DAV-I43). `HTMLRewriter` was
considered for the multistatus read and rejected: it is an HTML parser and WebDAV is namespaced XML. The one
Bun capability that matters is that it runs TypeScript source directly, which is why these packages ship
unbuilt.

---

## Dependencies taken and rejected

### DAV-I64. Taken: `tsdav` (^2.1.8, the version already in the lockfile)

Transport, discovery, XML generation and parsing, and the raw REPORT bodies: `createDAVClient`,
`fetchCalendars`, `calendarQuery`, `calendarMultiGet`, `syncCollection`, `davRequest`, `propfind`,
`supportedReportSet`, `createObject`, `updateObject`, `deleteObject`. It is already a dependency of
`packages/calendar` and `services/api`, it is actively released, and CalDAV's digest auth and XML are exactly
the security-sensitive, high-surface code that should not be re-written. Tradeoff recorded: its xml-js
projection camelCases and strips namespaces, so anything read out of a response must be reachable through
that projection and is verified per property rather than assumed. **Not used:** `smartCollectionSync`
(DAV-I3) and the bare `updateObject`/`deleteObject` etag parameter (DAV-I28).

### DAV-I65. Taken: `@keeper.sh/digest-fetch` (workspace)

Digest already solved in-repo, with nonce-keyed sessions, monotonic zero-padded nonce-counts across
concurrent requests, qop selection, opaque and nonce rotation — each behind a failing-server test from
Synology and Baikal. Writing digest again would be the single most security-sensitive new code in this
package for no benefit.

### DAV-I66. Taken: `xml-js` (direct, pinned to tsdav's own version)

Needed for exactly one thing: reading the multistatus *document* — the root `DAV:sync-token`, the collection
href's 507 status, and the `DAV:error` precondition on a non-2xx — all three of which tsdav's per-response
projection loses (DAV-I4). It is already in the tree as tsdav's dependency; declaring it directly makes the
dependency honest instead of relying on hoisting, and it guarantees our reader and tsdav's parse the same
document the same way. Rejected alternatives: writing a regex reader over the raw XML (namespace-unsafe),
`fast-xml-parser` (a second XML parser in one package), and `HTMLRewriter` (wrong grammar).

### DAV-I67. Taken: `@keeper.sh/sync-protocol`, `@keeper.sh/sync-ical`; dev `@keeper.sh/sync-conformance`

`sync-protocol` is the contract. `sync-ical` owns parsing, canonicalisation, lenient patches, VTIMEZONE
generation, the wall-time corpus and the window predicate — this package generates and parses **no
iCalendar text of its own**. The one piece of text handling that does live here is `shapedContent` in
`src/write/normalize.ts`, which folds CRLF to LF in the three free-text fields so the fingerprint and the
wire agree (DAV-I53); it operates on `EditableContent`, never on ICS syntax. Tradeoff accepted: `sync-ical` becomes a bottleneck for CalDAV bug fixes;
duplicating the parser is how the timezone lessons get lost. `sync-conformance` is the acceptance gate and is
a dev dependency only.

### DAV-I68. Rejected: `ical.js`, `ts-ics`, `rrule`, `node-ical`

All would be a second iCalendar implementation beside `sync-ical`, and `ts-ics` in particular is the source
of the observance-expansion bug that `ICAL-I*` documents at length. Nothing this adapter needs is missing
from `sync-ical`.

### DAV-I69. Rejected: a hand-rolled CalDAV transport, XML layer or digest client

This is the previous attempt's shape and the reason this brief exists. Hand-rolling digest authentication in
particular means writing a large amount of security-sensitive code to avoid a maintained library that already
works and is already a dependency of this product. Zero-dependency is not a goal here and is not cited as
one anywhere in this package.

### DAV-I70. Rejected: `temporal-polyfill` / `@js-temporal/polyfill`

`sync-ical` already resolves wall times against the platform's IANA data with a two-probe bracket verified
over 415k wall times across 445 zones. A polyfill would add weight and a second source of truth for the one
thing that must have exactly one.

### DAV-I71. Rejected: a hygiene test that bans a library

The previous attempt added a test failing the build if anyone imported tsdav. A test that bans a dependency
is a repository-wide policy, and repository-wide policy is not this package's to make silently. The hygiene
tests here constrain *this package's own* behaviour — no `Bun.sleep`, no global fetch, no database import, no
message-matching, no second window predicate, no `smartCollectionSync` — and each names the defect it
prevents. If a dependency constraint is wanted, it belongs in a proposal to the people who own the repo.

### DAV-I72. Process: Bun runs it, vitest asserts it, and `Bun.sleep` never appears

`bun x --bun vitest run` per package (never bare `bun test`); `bunx turbo run test lint types --force` for a
real verdict, because turbo caches. oxlint runs with the restriction category on: no console, no ternaries
anywhere, `eqeqeq`. Fake timers are used wherever a delay is asserted, which is why every sleep in this
package is `setTimeout`-based and arrives through the injected clock.

---

## Module map

```
src/index.ts                        the public surface and nothing else
src/capabilities.ts                 caldavCapabilities: the as const Capabilities<"caldav">
src/limits.ts                       caldavLimits as const: batch size, page ceiling, concurrency, samples
src/dependencies.ts                 CalDAVDependencies: client, credentials, clock, gate, hash, installation
src/internals.ts                    assembles semaphore, transport, single flight, auth scope, ledger once
src/decisions.ts                    what the last coverage and retry decisions were actually made from
src/provider.ts                     createCalDAVProvider -> CalendarProvider<"caldav">
src/contract.ts                     createCalDAVContract -> ProviderContract<"caldav">
src/conformance-obligations.ts      the seven ConformanceObligation implementations
src/canonical.ts                    sync-ical options for this adapter, and the one key comparator
src/fingerprint.ts                  caldavFingerprintContract and the injected-hash fingerprint

src/client/dav-client.ts            createCalDAVClient: tsdav with authMethod "Custom", our fetch
src/client/authenticating-fetch.ts  basic <-> digest negotiation over @keeper.sh/digest-fetch
src/client/auth-scope.ts            per-operation status recorder; a 401 is refuted by a later success
src/client/response-body.ts         releaseResponseBody: the one place a discarded body is cancelled
src/client/request.ts               the one seam: permit -> deadline -> retry -> gate -> call -> classify
src/client/attempt-budget.ts        a claimable attempt ceiling, spent once per request
src/client/operation.ts             CalDAVOperation: the context and surroundings one call carries
src/client/deadline.ts              mergeSignals, raceDeadline; timeout and abort stay distinguishable
src/client/backoff.ts               bounded abortable retry over clock.sleep, built on setTimeout
src/client/semaphore.ts             per-collection permits; released on return, throw and abort
src/client/single-flight.ts         coalescing by collection key; leader failure reaches followers

src/identity/account.ts             AccountId from server host + principal path; never an address
src/identity/collection-key.ts      CalendarId from the decoded, slash-collapsed collection pathname
src/identity/resource-path.ts       the one href -> normalised pathname function

src/report/multistatus.ts           the document reader: root sync-token, per-href status, DAV:error
src/report/sync-report.ts           SyncReport union: changed | removed | truncated | tokenRejected | unchanged
src/report/supported-reports.ts     supported-report-set probe, cached per collection per run
src/report/collection-tag.ts        ctag and DAV:sync-token read before a snapshot enumerates

src/listing/list-changes.ts         orchestration; the only producer of cursorLost
src/listing/mode.ts                 ListingMode: snapshot | resumeSnapshot | delta | resumeDelta
src/listing/request-shape.ts        as const REPORT bodies; no DAV:limit, no expand, no retention filter
src/listing/enumerate.ts            PROPFIND depth 1 -> ListedResource[], sorted and de-duplicated
src/listing/multiget.ts             bounded batches + requested-vs-returned verification
src/listing/sync-walk.ts            truncation paging up to the ceiling; the walk's three end states
src/listing/project-resource.ts     one resource -> one RemoteEvent; one-UID-per-resource collapse
src/listing/build-feed.ts           resources -> events, removals, withheld; one event per UID
src/listing/reported.ts             the published-identity ledger absence and tombstones are read against
src/listing/snapshot.ts             the snapshot assembly; coverage only when the read was complete
src/listing/delta.ts                the delta assembly; tombstones graded three ways
src/listing/coverage.ts             provenCoverage — whole collection, proven, clamped to the horizon
src/listing/diagnostics.ts          bounded samples beside exact totals; identifiers only

src/cursor/cursor.ts                mint and parse the owned opaque cursor; cursorVersion
src/cursor/continuation.ts          mint and parse the Continuation for both resume paths
src/cursor/fingerprint.ts           the scope fingerprint the cursor is bound to
src/cursor/frontier.ts              in-process generation check; refuses a superseded cursor

src/errors/dav-error.ts             total decoder: unknown -> { status, precondition }; depth-bounded
src/errors/precondition.ts          DAV:valid-sync-token and DAV:number-of-matches-within-limits readers
src/xml/listed.ts                   one node or many: the shared xml-js arity reader
src/errors/classify.ts              (status, precondition, operation) -> CalDAVFailure, an as const union
src/errors/to-provider-failure.ts   CalDAVFailure -> ProviderFailure, switched exhaustively

src/window/membership.ts            withinCalDAVWindow — the one window predicate, exported

src/write/write.ts                  orchestration, switched over WriteIntent.kind
src/write/normalize.ts              the one shaping seam; the fixed point the fingerprint agrees with
src/write/serialize.ts              EditableContent -> one resource via sync-ical serialiseCalendarResource
src/write/resource-url.ts           the create path, deterministic from the IdempotencyKey
src/write/precondition.ts           Precondition -> headers; unconditional is unrepresentable
src/write/put.ts                    conditional PUT over tsdav; never an optional etag
src/write/remove.ts                 conditional DELETE over tsdav; never an optional etag
src/write/create.ts                 If-None-Match: *; a 412 is resolved by reading and comparing
src/write/update.ts                 one conditional PUT with If-Match
src/write/delete.ts                 404 and 410 are alreadyAbsent; other statuses carry their code
src/write/remote.ts                 reads the copy a 412 names, under the requireComplete policy
src/write/echo.ts                   notObserved, plus the RemoteVersion from the ETag header
src/write/surroundings.ts           the shared write context, so the write modules share no cycle

src/calendars/discover.ts           principal -> calendar-home-set -> fetchCalendars; tolerant
src/calendars/access.ts             current-user-privilege-set -> readOnly | readWrite
```

## Public API

```ts
interface CalDAVClock {
  readonly now: () => Instant
  readonly sleep: (milliseconds: number, signal: AbortSignal) => Promise<void>
}

interface CalDAVCredentials {
  readonly serverUrl: string
  readonly username: string
  readonly password: string
  readonly knownAuthMethod: CalDAVAuthMethod | null
}

type CalDAVAuthMethod = "basic" | "digest"

interface CalDAVDependencies {
  readonly client: DAVClient
  readonly credentials: CalDAVCredentials
  readonly clock: CalDAVClock
  readonly gate: <Value>(
    operation: OperationName,
    execute: () => Promise<Value>,
  ) => Promise<Value>
  readonly hash: (input: string) => string
  readonly installation: InstallationId
  readonly zones: ZoneCache
  readonly collectionConcurrency: number
}

const createCalDAVClient: (options: {
  readonly fetch: typeof fetch
  readonly credentials: CalDAVCredentials
  readonly onAuthMethodResolved: (method: CalDAVAuthMethod) => void
}) => DAVClient

const createAuthenticatingFetch: (options: {
  readonly fetch: typeof fetch
  readonly credentials: CalDAVCredentials
  readonly onAuthMethodResolved: (method: CalDAVAuthMethod) => void
}) => typeof fetch

const createCalDAVProvider: (dependencies: CalDAVDependencies) => CalendarProvider<"caldav">
const createCalDAVContract: (dependencies: CalDAVDependencies) => ProviderContract<"caldav">

const caldavCapabilities: Capabilities<"caldav">
const caldavLimits: CalDAVLimits
const caldavFingerprintContract: FingerprintContract
const withinCalDAVWindow: WindowMembership

const normalizeResourcePath: (href: string, base: string) => string
const normalizeCollectionKey: (href: string, base: string) => CalendarId
const caldavAccountId: (serverUrl: string, principalHref: string) => AccountId
```

There is **no** `watch`, `registerChannel`, `renewChannel`, `stopChannel`, `decodePush` or `pushProfile`
export, and no `supportsPush` field. `CalendarProvider` has four methods and this package implements exactly
those four.

```ts
const caldavCapabilities = {
  provider: "caldav",
  delta: { kind: "tokenized", windowBoundToCursor: false },
  deletionAuthority: "snapshotAbsence",
  removalsAreAmbiguous: false,
  precondition: "matchesVersion",
  provenanceChannel: "uidSuffix",
  quotaScope: "perCollection",
  throttleSignals: [
    { status: 429, hasRetryAfter: true },
    { status: 503, hasRetryAfter: true },
  ],
  representableRange: {
    minimumSpanSeconds: 1,
    zeroDuration: "reject",
    invertedRange: "reject",
    allDayGrid: "utcDay",
  },
  allDay: "dateOnly",
  recurrenceWrite: "rfc5545",
  echoesWrites: false,
} as const satisfies Capabilities<"caldav">
```

Each field is a promise this adapter keeps. `windowBoundToCursor: false` is honest only because we never send
a retention-bounding time-range filter (DAV-I48), so a widened window cannot invalidate a token.
`deletionAuthority: "snapshotAbsence"` is honest only because the snapshot mode enumerates the *whole*
collection and refuses to claim coverage unless every href was read (DAV-I1, DAV-I2).
`removalsAreAmbiguous: false` is honest only because an unattributable RFC 6578 removal never survives into a
listing at all — it escalates to `cursorLost` (DAV-I8). `zeroDuration: "reject"` and
`invertedRange: "reject"` are deliberately stricter than Microsoft's, because RFC 5545 §3.6.1 requires DTEND
later than DTSTART and a silently widened event is a wrong write.

## The test id scheme

`DAV-O*` is the overwrite family, `DAV-L*` the lockup family and `DAV-H*` the hygiene family, mirroring the
conformance suite's `CONF-O*`/`CONF-L*` split and the sibling `GOOG-*`/`MS-*` schemes. `DAV-C1` is the
conformance gate's own selection check. Each id appears verbatim at the start of the test name that proves it
and in the **Proved by** line of the entry it enforces, so
`caldav/tests/hygiene/ledger-citations.test.ts` walks this section against the suite mechanically.

## Test plan

The acceptance gate is `caldav/tests/conformance.test.ts`, which calls
`runConformance({ describe, it }, { name: "caldav", supports: caldavCapabilities, create:
createCalDAVUnderTest, withinWindow: withinCalDAVWindow })` against `caldav/tests/support/fake-caldav.ts`:
an in-memory CalDAV server built behind the injected `fetch`, speaking PROPFIND, `calendar-query`,
`calendar-multiget`, `sync-collection`, PUT and DELETE. The fixture carries the misbehaviours rather than the
tests carrying them, following MS-I85 — switches for `truncatesAfter`, `capsMultigetAt`, `rejectsSyncToken`,
`honoursIfMatch`, `omitsEtagOnPut`, `offersDigestOnly`, `offersBasicOnly`, `returnsUnrequestedRows`,
`returnsPercentEncodedHrefs`, `emitsBom` and `duplicatesUidsInOneResource` — so every hostile server is a
configuration, not a mock.

### Lockups — each named, with the failure it prevents and how it is forced

| Id | Test | Failure it prevents | How the failure is forced |
| --- | --- | --- | --- |
| DAV-L1 | `lockups/page-ceiling.test.ts :: a server that answers 507 forever stops at the page ceiling` | An always-truncating server pages until the process dies | Fixture answers 507 with a fresh token on every page, indefinitely |
| DAV-L2 | `auth/nonce-count.test.ts :: concurrent collection probes never replay a nonce-count` | A strict server (Synology, Baikal) rejects the replayed count and the account wedges in a retry loop | Four concurrent probes against a fixture that records every `nc=` and fails a repeat |
| DAV-L3 | `auth/two-accounts.test.ts :: two accounts polling concurrently do not share a verdict` | One account's 401 marks the other for reauthentication and both stall | Two providers, interleaved awaits, one fixture answering 401 for one account only |
| DAV-L4 | `errors/cause-cycle.test.ts :: a cyclic cause chain terminates` | Error decoding spins forever on `e.cause === e` | An error object whose `cause` points at itself, and one 32 links deep |
| DAV-L5 | `lockups/deadline.test.ts :: listChanges rejects at the deadline against a never-resolving fetch` | The classic hang: an await on a server that never answers | Injected fetch returns a promise that is never settled; fake timers advance past `context.deadline` |
| DAV-L6 | `lockups/every-verb-deadline.test.ts :: every provider method rejects at the deadline` | One un-deadlined verb is enough to hang a tick | The same never-resolving stub applied to `listCalendars`, `listChanges` and all four `WriteIntent` kinds in a table |
| DAV-L7 | `lockups/abort-vs-timeout.test.ts :: a caller abort mid-flight rejects as aborted and removes its listeners` | A cancel misreported as a provider timeout, and a merged controller kept alive by an unremoved listener | Abort fired while the fetch promise is pending; the test asserts the failure kind *and* the listener count on the caller's signal afterwards |
| DAV-L8 | `lockups/permit-release.test.ts :: a throwing body releases its permit` | A throw leaks a concurrency permit and the collection wedges after N failures | The gated body throws; the test then runs `concurrency + 1` successful operations |
| DAV-L9 | `lockups/permit-release.test.ts :: an aborted waiter is refused the permit rather than running` | A write lands after the provider reported `notAttempted` | Abort fired during the release/resume handover, asserted against the fixture's write log |
| DAV-L10 | `lockups/permit-release.test.ts :: cancelling a queued task re-drives the queue` | A freed slot is never refilled and the batch stalls | Fill every permit, queue three, cancel the head, assert the remaining two complete |
| DAV-L11 | `lockups/single-flight.test.ts :: a failing leader rejects every follower` | Followers wait forever behind a leader that threw | Leader's underlying request rejects while two followers are already registered |
| DAV-L12 | `lockups/single-flight.test.ts :: two concurrent calls for one collection coalesce and neither deadlocks` | Duplicate REPORTs, or mutual waiting | Two `listChanges` for the same key started in the same tick; assert one transport call and two resolutions |
| DAV-L13 | `lockups/single-flight.test.ts :: an aborted follower does not cancel the leader's work` | One caller's cancel starves the others | Three followers, the middle one aborted mid-flight |
| DAV-L14 | `lockups/ordered-keys.test.ts :: opposite acquisition orders do not deadlock` | Classic two-lock inversion between concurrent writers | Two callers request collections `[A, B]` and `[B, A]`; the semaphore must sort and de-duplicate |
| DAV-L15 | `lockups/retry-ceiling.test.ts :: a server failing forever stops at maxAttempts` | An unbounded retry loop | Fixture answers 503 indefinitely; assert exact attempt count and the reported failure |
| DAV-L16 | `lockups/retry-ceiling.test.ts :: a Retry-After of one hour is clamped to the ceiling` | A hostile header parks the tick for an hour | `Retry-After: 3600`; assert the awaited delay equals `retryDelayCeilingMs` |
| DAV-L17 | `lockups/backoff-abort.test.ts :: an abort mid-sleep rejects immediately` | A cancelled job sleeps out its backoff | Abort fired while fake timers hold the sleep; assert rejection before the timer fires |
| DAV-L18 | `client/interleaving.test.ts :: two operations on one client interleave without sharing state` | A shared auth verdict or digest session crossing operations | Two `listChanges` calls, one denied, resolved in the opposite order to their starts |
| DAV-L19 | `lockups/body-release.test.ts :: a 412, a 401 retry and a 204 each release their body exactly once` | Leaked sockets exhaust the pool and the poller wedges | A fixture whose `Response.body` is a counting stream asserting exactly one `cancel()` or one full read |
| DAV-L20 | `auth/probe-recovery.test.ts :: a request carrying an aborted signal rejects even though the probe never answers`, `:: a probe that failed once does not fail every request that follows it` | Every request in the client parked behind one stalled `OPTIONS`, and one blip memoised as a permanent failure | A transport that never settles the probe, and a transport that rejects the first probe and then recovers |

### Overwrites — each named, with the failure it prevents and how it is forced

Each of these is written to fail before its guard exists; the guard's absence is what makes the assertion red.

| Id | Test | Wrong write it prevents | How the failure is forced |
| --- | --- | --- | --- |
| DAV-O1 | `overwrites/short-read-is-not-absence.test.ts :: a multiget answering 3 of 5 hrefs yields zero derivable removals` | Two events deleted because the server capped the response | Fixture `capsMultigetAt: 3`; the test runs the listing through `derivableRemovals` and asserts the empty set |
| DAV-O2 | `overwrites/throwing-fetch-deletes-nothing.test.ts :: a transport failure mid-listing is a Result failure, never an empty snapshot` | The whole calendar wiped because the network blipped | The injected fetch throws on the multiget after a successful PROPFIND |
| DAV-O6/O7 | `overwrites/rejected-token.test.ts` | A rejected sync-token read as "nothing changed", then as "nothing exists" | Fixture answers 403 (then 409) with a `DAV:valid-sync-token` error document |
| DAV-O8/O9 | `overwrites/truncation-is-partial.test.ts` | A truncated page read as a complete description of the collection | Fixture emits 507 on the collection href with `DAV:number-of-matches-within-limits` |
| DAV-O10/O11 | `overwrites/removal-freezes-the-token.test.ts` | A deletion reported on a truncated page skipped forever by an advanced token | Fixture truncates after a page that contains one 404 response |
| DAV-O12/O13 | `overwrites/unattributable-removal.test.ts` | A 404 href turned into a deletion of the wrong stored row, or a deletion never propagated | Fixture removes a resource and answers its href 404 in the delta with no UID recoverable |
| DAV-O17 | `overwrites/path-is-identity.test.ts :: a resource whose filename differs from its UID is deleted at its listed path` | A DELETE to `${uid}.ics` that 404s while the real object survives | Fixture stores the object at `/cal/9f2c.ics` with `UID:party@example.com` |
| DAV-O21 | `overwrites/empty-body-is-present.test.ts` | A whitespace body read as an absent resource and the stored row deleted | Fixture answers `calendar-data` with `"  "` for one href |
| DAV-O23/O24 | `overwrites/read-policy.test.ts` | An unreadable Keeper-owned resource re-created on every run | Fixture makes one resource unparseable; the same resource is read once on the write path and once on the listing path |
| DAV-O36 | `overwrites/idempotent-create.test.ts :: a replayed create is alreadyExists, never a second resource` | Duplicate events on every retry of a create | The same `WriteIntent` submitted twice; the fixture answers the second PUT 412 on `If-None-Match: *` |
| DAV-O37 | `overwrites/no-recreate.test.ts :: a create collision with different content is a conflict and issues no DELETE` | The delete-and-recreate "recovery" that destroys the user's version | Fixture holds a different event at the minted path; the test asserts the write log contains no DELETE |
| DAV-O38 | `writes/precondition-required.test-d.ts :: an update without a precondition does not typecheck` | An unconditional PUT existing at all | A `.test-d.ts` `@ts-expect-error` on a call with the precondition omitted, and on one passing `undefined` |
| DAV-O39 | `overwrites/stale-precondition.test.ts :: a stale If-Match yields conflict and the server copy is unchanged` | A silent overwrite of a newer remote version | Fixture bumps the ETag between the read and the write; `honoursIfMatch: true` |
| DAV-O40 | `overwrites/if-match-on-the-wire.test.ts :: every DELETE this adapter issues carries an If-Match header` | tsdav's `cleanupFalsy` silently stripping the header — the live bug in production today | Fixture with `honoursIfMatch: false` records raw request headers; the test asserts the header's presence on the wire, not merely the argument |
| DAV-O45 | `overwrites/one-uid-per-resource.test.ts :: two UIDs in one resource collapse to the same winner under either ordering` | A row deleted and re-created on every poll by an unordered publisher | The same resource served with its two VEVENTs in both orders across two polls |
| DAV-O47 | `overwrites/stale-revision.test.ts :: a withheld newest revision does not revert and does not delete` | Reverting a user's moved event to the time they moved it away from | A resource whose newest SEQUENCE is unbuildable and whose older one is fine |
| DAV-O48 | `overwrites/withheld-is-present.test.ts` | A stalled event turned into a deleted user event | A resource with an unresolvable TZID inside an otherwise healthy collection |
| DAV-O34/O35 | `provenance/never-echoed.test.ts` | Our own mirror ingested as a source event and echoed around the loop | A self-authored UID served at a path that does not match the `${uid}.ics` hint |
| DAV-O59/O60 | `listing/window-is-not-retention.test.ts` | Every historic event deleted the first time a narrow window is used | A collection whose events sit outside the requested window, and a recurring master entirely before it |
| DAV-O62/O63 | `listing/convergence.test.ts` | The churn class: a second run disagreeing with the first | The same collection polled twice, and once more with the server's responses reordered |
| DAV-O64 | `writes/convergence.test.ts :: replaying the same write plan produces no second operation` | A mirror rewritten on every tick | The same intents submitted twice against the fixture's write log |
| DAV-O26 | `writes/dst-roundtrip.test.ts :: a write→read→compare across a DST boundary is a fixed point` | Delete-and-recreate every run for events near a transition | An event at 01:30 on a fall-back date, written, read back and compared |
| DAV-O28 | `writes/fold-instant.test.ts :: an instant in a repeated hour round-trips to itself` | An event silently moved an hour by a wall-clock write | An instant in the second pass of a fold |
| DAV-O29/O30 | `writes/normalize-fixed-point.test.ts`, `writes/all-day-roundtrip.test.ts` | An all-day range narrowing on every run | An all-day event whose local range does not sit on UTC day boundaries |
| DAV-O33 | `writes/degenerate-range.test.ts :: a zero-duration event is unrepresentable, not silently widened` | A silently lengthened event, disagreeing with its own hash forever | A timed VEVENT with DTEND equal to DTSTART |
| DAV-O54 | `errors/hostile-bodies.test.ts :: an event title containing "authentication failed" never produces reauthRequired` | A database outage or a hostile title flipping `needsReauthentication` on real accounts | A Postgres-shaped error whose message inlines a bound parameter containing the phrase |
| DAV-O68 | `overwrites/unreadable-is-not-covered.test.ts` | A resource that stopped parsing between two polls counted as read, so the snapshot claimed to have proved it absent | The same collection polled twice, with one resource's body replaced by unparseable text on the second poll |
| DAV-O69 | `overwrites/hostile-idempotency-key.test.ts` | A create landing in a calendar the caller never named, because the key carried a path segment | Five hostile keys — dot-segments, encoded slashes, a bare `..`, an empty string — driven through `write` |
| DAV-O70 | `writes/sequence.test.ts` | Every resource this adapter writes staying at revision 0, so its own writes always lose to any other client's | A create followed by an applied update, asserted on the wire and on the read-back |
| DAV-O71 | `listing/event-rdate.test.ts` | An occurrence set no RRULE can express published as though the RRULE described it | A VEVENT with both an RRULE and an event-level RDATE, beside a plain event in the same resource |

### The remaining families

**Cursor** (`tests/cursor/`): scope binding, version bump, the four `cursorLost` triggers on one path, and
recovery on the following poll. **Listing** (`tests/listing/`): report-support probing, multiget batching,
unrequested rows, per-resource isolation, BOM, synthesized zones, Windows TZIDs, EXDATE floods,
diagnostics bounds, request-body pinning against tsdav's own. **Auth** (`tests/auth/`): negotiation both
directions, nonce-count behaviour, stored-method staleness, scoped verdicts in both settle orders, withheld
credentials. **Identity** (`tests/identity/`): URL normalisation, href matching, and a `.test-d.ts` proving
`AccountId` needs no address. **Writes** (`tests/writes/`): the four verbs, echo, ETag-less PUT, single-
resource series, CRLF canonicalisation. **Hygiene** (`tests/hygiene/`): `DAV-H1`–`DAV-H22`, each asserting a
property of the source tree that a reviewer would otherwise have to check by eye — including `DAV-H22`,
which asserts this provider has no `watch` member and declares no push capability boolean, so poll-only stays
a fact about the code rather than a claim in a document.
`DAV-H23` is the ledger walk itself: `caldav/tests/hygiene/ledger-citations.test.ts` reads this section,
resolves every **Proved by** citation to a file and a verbatim test name, and fails when the ledger and the
suite drift apart.


### What building it changed

The red suite and the conformance suite looked irreconcilable in three places. Each turned out to be a
defect in the first implementation rather than a conflict in the specifications, and all three are now green
together.

1. **Truncation versus paging.** `DAV-O8` wants a read that met a 507 to answer `partial`; `DAV-L1` wants a
   walk that paged through seventeen 507s and then ran out of changes to answer authoritatively. Both are
   right about different reads. A `sync-collection` walk *pages* on the token each truncated page returns —
   that is RFC 6578's own mechanism, and a walk that reaches an untruncated page has seen everything. A
   PROPFIND enumeration has no such mechanism: a capped Depth-1 response is simply short, and reading it as
   a complete membership list is the mass-deletion bug. The snapshot path is now enumerate-and-multiget, so
   its truncation is the PROPFIND's and answers `partial`; the delta path is the walk, and its page ceiling
   bounds the loop. `DAV-O8`, `DAV-O9` and both `DAV-L1` cases hold.
2. **Coverage versus derivable removal.** `CONF-O4` wants coverage narrower than a decade-wide request;
   `DAV-O13` wants a resource that vanished between two polls to be removable. Echoing the requested window
   back as proven coverage satisfies the second by lying about the first. Proven coverage is now clamped to
   `caldavLimits.coverageHorizonMs` (366 days) — the same bounded-horizon model
   `conformance/src/reference/listing.ts:20` uses — because this adapter never expands recurrences and
   therefore cannot attest an unbounded future. The vanished-resource case is answered where it should be:
   `src/listing/delta.ts` **names** the removal from the RFC 6578 tombstone rather than leaving the caller
   to derive it from absence over a decade nobody read.
3. **Retry ceiling.** `CONF-L1` saw six transport calls where the budget allowed three, and `DAV-L15`
   expects the budget to be spent per request. Neither needed changing: the six calls were the symptom of
   `probeSupportedReports` *swallowing* a failed probe and assuming support (DAV-I10). A probe that did not
   answer now fails the listing, so the operation stops after one request's budget and both cases hold.

The three conformance cases previously recorded as unmodelled are modelled now. `CONF-O12` is
`ReportedLedger.corrupt` — a corrupt row in this adapter's own published-identity ledger makes `listChanges`
answer `cursorLost` until the ledger is rebuilt, which is real behaviour and not a test hook. `CONF-O34` is
DAV-I8's three-way grading of tombstones plus `STATUS:CANCELLED` carried out of `sync-ical` as a `cancelled`
removal. `CONF-O44` is DAV-I71: `SEQUENCE` is written.

One shape is still narrower than the reviews would like and is recorded rather than hidden: a `resumeSnapshot`
continuation **restarts** the enumerate-and-multiget rather than resuming it from a path index. It is the
honest option — a snapshot may only claim coverage over a membership list it read in one pass — but against a
server that truncates its PROPFIND persistently it makes progress in content without ever reaching a
`snapshot`, so such a collection is mirrored but never gains deletion authority. Paging a PROPFIND needs
either RFC 5323 (`DASL`) or a server-specific mechanism; neither is in scope here.
# sync-shadow learnings ledger

`@keeper.sh/sync-shadow` (`packages/sync-kit/shadow`) appends its own section rather than renumbering
anyone. Entries are `SHADOW-I<n>`.

This package is a **dry run**. It builds the planner's four inputs from what a caller already holds when it
syncs a destination, runs `planReconciliation`, and renders the resulting `Plan` as a bounded, loggable
**catalog** whose subject is deletions. It compares nothing against the existing engine and claims no
equivalence. It records intent.

Most of the deletion-authority, coverage, provenance, precondition, cursor and bounded-sample lessons are
already discharged upstream in `@keeper.sh/sync-protocol`, `@keeper.sh/sync-ical` and
`@keeper.sh/sync-reconcile`. Where that is so, the entry is one line citing the upstream id and stating the
obligation this package still carries. The entries written out in full are the ones sync-shadow genuinely
owns: **what a synthesized listing may claim**, **what makes a translation untranslatable**, and **how the
catalog renders**.

Every **Proved by** citation names a file under `packages/sync-kit/shadow/tests` and the exact test name
inside it. The suite does not exist yet — this document and the design it records are the specification the
suite is written against, and `tests/hygiene/ledger-citations.test.ts`, scoped to this section, will fail the
build for any citation whose file or verbatim test name is missing once the tests land. Nothing below may be
implemented without its citation becoming real.

## Module map

- `src/errors.ts` — `ShadowInternalDataError`.
- `src/options.ts` — `ShadowOptions`: `asOf`, the coverage age bound, the window predicate, the limits, the planner.
- `src/plan-unit.ts` — `PlanUnit` and `planUnitWithReconciliation`, the injection point for the planner.
- `src/time/instant.ts` — canonical-UTC instant predicate and total order.
- `src/time/epoch.ts` — `epochMillisecondsOf` and `secondsBetween`. The only arithmetic in the package.
- `src/input/stored-coverage.ts` — `StoredSourceCoverage`, `SourceCoverageProof`, `sourceCoverageFrom`.
- `src/input/read-completeness.ts` — `LocalReadCompleteness`, the withholding counters, `readIsComplete`,
  `withheldFromSource`.
- `src/input/read-witness.ts` — `SourceReadWitness`: the post-lock narrowed coverage and source-calendar set.
- `src/input/destination-sync-input.ts` — `DestinationSyncInput`, `StoredSourceEvent`, `MirrorRow`.
- `src/translate/refusal.ts` — `translationRefusals`, `TranslationRefusal`, `Refused`.
- `src/translate/guards.ts` — every translation refusal is decided here; `refusalFor` is the single entry point.
- `src/translate/decode.ts` — `DecodeStoredEvent`, the one decoder both halves of a unit are built with.
- `src/translate/instants.ts` — the canonical-instant sweep over an input.
- `src/translate/listing.ts` — `synthesizeSourceListing`: partial by default, snapshot only under proof.
- `src/translate/known.ts` — `buildKnownState` from `MirrorRow`s; decode failures become `KnownState.corrupt`.
- `src/translate/mappings.ts` — `buildMappingSet`; carries the stored delete identifier through untouched.
- `src/translate/observed.ts` — `buildObservedState`; the destination listing is the caller's, unmodified.
- `src/translate/policy.ts` — `buildPolicy`; `coverageBySource` and the listing coverage come from one value.
- `src/translate/partition.ts` — `partitionBySourceCalendar`: one translation unit per mapped source.
- `src/translate/translate.ts` — `translateDestinationSync`.
- `src/catalog/limits.ts` — `ShadowLimits`, `defaultShadowLimits`.
- `src/catalog/resolution.ts` — the per-unit indexes; resolves a planned removal to its mirror and its time.
- `src/catalog/recurrence.ts` — `RecurrenceIdentity` and `EntryTime`; an anchor is never dressed as a range.
- `src/catalog/sample.ts` — `boundedSampleOf`: the bounded sample and the count it omitted.
- `src/catalog/entries.ts` — `DeletionEntry`, `CreationEntry`, `UpdateEntry`, `ReplacementEntry`, `ForgottenRowEntry`, `UnresolvedEntry`, `CoverageVerdict`, `CatalogCaveat`.
- `src/catalog/deletions.ts` — retire-mirror tombstones and replace-retire legs, by cause.
- `src/catalog/writes.ts` — creations, updates, replacements.
- `src/catalog/unresolved.ts` — unresolved entries, kept per reason, never bucketed as "other".
- `src/catalog/order.ts` — the stable content-derived signature every catalog section is ordered by.
- `src/catalog/catalog.ts` — the `Catalog` union and `catalogTranslation`.
- `src/catalog/render.ts` — `renderCatalog`: flat scalars, bounded samples, uncapped totals.
- `src/shadow-run.ts` — `catalogShadowRun`.
- `src/index.ts` — the public surface.

## Adopted

### SHADOW-I1. A synthesized source listing may not claim a coverage it did not record

The caller holds **stored** source state, not a source listing. Claiming a full window from stale stored
state fills the catalog with deletions that only ever existed inside this package. `synthesizeSourceListing`
therefore returns `kind: "partial"` unless it is handed a `SourceCoverageProof` of kind `proven` for the
source. The protocol's `partial` arm declares `coverage?: never; removals?: never; cursor?: never`, so the
**type system**, not a runtime branch, forbids an unproven listing from licensing a deletion — and
`listingAuthority("partial") === "none"`, so `speaksForAbsence` and `mayRetireItsOwnMirrors` are both false
and every tombstone path is unreachable.

**Proved by.**
`tests/listing/default-is-partial.test.ts :: SHADOW-I1: a listing synthesized without a coverage proof is partial`;
`tests/listing/default-is-partial.test-d.ts :: SHADOW-I1: a partial listing cannot be given a coverage or a removal`;
`tests/overwrite/no-wipe.test.ts :: SHADOW-O1: an unproven translation of a fully absent baseline catalogs zero deletions`.

### SHADOW-I2. The listing's coverage and the policy's `coverageBySource` are one value or they are wrong

`provenCoverageOf` in `plan-reconciliation.ts` reads **neither** `listing.coverage` alone nor
`policy.coverageBySource` alone: it requires `observed.source.kind === "snapshot"` *and* a matching entry in
`policy.coverageBySource` keyed by `calendarKeyString(known.calendar)`. `listing.coverage` is never consulted
by the tombstone path at all. A careful author who sets the listing's coverage honestly and leaves
`coverageBySource` empty gets a catalog of zero deletions and concludes the engine is safe — the exact false
negative that makes a shadow run worthless. One who fills `coverageBySource` from the requested window gets
every deletion.

`sourceCoverageFrom` is therefore the **only** constructor, and both the listing's `CoverageWindow` and the
policy's `ProvenCoverage` entry are derived from its single return value inside `buildPolicy` and
`synthesizeSourceListing`. No exported function accepts the two separately.

**Proved by.**
`tests/coverage/one-constructor.test.ts :: SHADOW-I2: the synthesized listing and the policy agree on coverage by construction`;
`tests/coverage/one-constructor.test-d.ts :: SHADOW-I2: no public function accepts a listing coverage and a policy coverage separately`;
`tests/overwrite/coverage-false-negative.test.ts :: SHADOW-O2: a proof present and a proof absent differ only in the proof`.

### SHADOW-I3. Coverage comes from the recorded ingest window, never from the requested window

`resolveStoredSourceCoverage` in `packages/sync/src/sync-user.ts` builds the window from
`calendarsTable.ingestWindowStart`/`ingestWindowEnd` — never from `syncHistoricRange`/`syncFutureRange` —
and intersects it with the requested window before it can authorize anything. The comment on
`createAggregateAuthorityWindow` is explicit that granting the requested window lets a freshly imported,
unmapped calendar delete every Keeper-tagged event another calendar row put there.

`StoredSourceCoverage` carries `ingestWindowStart`, `ingestWindowEnd`, `ingestWindowRecordedAt`,
`historicRange` and `futureRange`, all nullable, and `sourceCoverageFrom` refuses the row —
`noRecordedIngestWindow`, `noRecordedAxes`, `unorderedIngestWindow` — rather than substituting anything.
Discharged upstream as RECON-I3, RECON-I4, RECON-I5; sync-shadow's obligation is only to construct
`ProvenCoverage` honestly.

**Corrected in review.** Validating the recorded ingest window and then not *using* it was the same failure
in a quieter form: the two axes are caller-supplied values derived from configured sync ranges, so an axis of
`2000-01-01 .. 2400-01-01` beside a one-day recorded ingest window proved the whole mirror window. Each axis
is now intersected with `ingestWindowStart .. ingestWindowEnd` **before** it is intersected with the mirror
window, so no axis can claim ground the recording does not cover.

**Proved by.**
`tests/coverage/from-recorded-state.test.ts :: SHADOW-I3: a missing ingest window yields unproven, not the requested window`;
`tests/coverage/from-recorded-state.test.ts :: SHADOW-I3: the requested window never widens the recorded one`;
`tests/coverage/from-recorded-state.test.ts :: SHADOW-I3: an axis wider than the recorded ingest window is clamped to it`.

### SHADOW-I4. Coverage is two axes, not one span

`ProvenCoverage.proven` carries `historic` and `future` as separate `TimeWindow`s, matching the repo's
`syncHistoricRange`/`syncFutureRange` split. Collapsing them into a single `start..end` claims coverage over
the gap between them. `sourceCoverageFrom` intersects each axis with the mirror window independently and
never synthesises a bounding window.

**Corrected in review.** The synthesized snapshot listing did stitch the axes back together: its
`coverage.covered` was `{ historic.start, future.end }`, which claims the gap the axes deliberately leave and,
when one axis was clamped to a degenerate point, claims ground the ingest never touched. It was inert only
because `provenCoverageOf` reads `policy.coverageBySource` and never `listing.coverage` — a trap for the first
reader who wires it up, in the one package whose thesis is that coverage licenses deletion.

`covered` is now produced by `sourceCoverageFrom` itself, beside the two axes, under three rules: one
non-empty axis publishes that axis alone; two contiguous axes publish their union; two axes with a gap
between them are refused outright as `nonContiguousCoverageAxes`, because there is no single honest span to
publish and a shadow run that under-reports visibly beats one that over-claims quietly.

**Proved by.**
`tests/coverage/axes.test.ts :: SHADOW-I4: the two axes are intersected independently`;
`tests/coverage/axes.test.ts :: SHADOW-I4: the gap between the axes is never claimed as covered`;
`tests/coverage/axes.test.ts :: SHADOW-I4: an axis outside the recorded ingest window proves nothing`;
`tests/coverage/one-constructor.test.ts :: SHADOW-I4: the listing claims no window the proof did not prove`;
`tests/overwrite/axes.test.ts :: SHADOW-O3: a proven future axis does not license a historic deletion`.

### SHADOW-I5. Deletion authority is all-or-nothing across mapped sources

`createAggregateAuthorityWindow` returns `null` when a destination has zero mapped sources, or when the
number of resolved source coverage windows does not equal the number of mapped source calendars. A per-source
loop that quietly skips the unresolvable source reproduces exactly the bug this guard exists to prevent.

`buildPolicy` resolves every mapped source's proof first. If **any** one is `unproven`, every entry becomes
`{ kind: "unproven" }` and every synthesized listing stays `partial`. Zero mapped sources is a refusal
(`noMappedSourceCalendars`), not an empty proven set.

`coverageRule: "perSource"` opts out of this rule, because the live engine now judges each source on its own
window (SHADOW-I47). The default is unchanged.

**Proved by.**
`tests/coverage/all-or-nothing.test.ts :: SHADOW-I5: one unresolvable source makes every source unproven`;
`tests/coverage/all-or-nothing.test.ts :: SHADOW-I5: zero mapped source calendars refuses the translation`;
`tests/overwrite/all-or-nothing.test.ts :: SHADOW-O4: a second source with no recorded coverage cannot license the first source's deletions`.

### SHADOW-I6. Stored coverage has an age, and the live engine does not check it

`resolveStoredSourceCoverage` validates that `ingestWindowRecordedAt` is a finite `Date` and **never checks
its age**. Coverage recorded weeks ago is currently accepted as proof of present absence. This is the
brief's "stale stored state fills the catalog with deletions" failure, and it is a live gap in the current
engine, not a hypothetical.

`ShadowOptions` takes an explicit `asOf: Instant` and `maxCoverageAgeSeconds: number` from the caller.
A recording older than the bound downgrades to `unproven` with refusal `recordingTooOld`; a recording later
than `asOf` refuses as `recordedInTheFuture`. Purity holds because the clock arrives as an argument.

The honest consequence: **the shadow reports fewer deletions than the live engine would perform in the stale
case.** That asymmetry is a named `CatalogCaveat` (`coverageStalerThanTheLiveEngineAccepts`) emitted on the
catalog, so the catalog is never read as a parity claim it is not making.

**Proved by.**
`tests/coverage/staleness.test.ts :: SHADOW-I6: a recording older than the bound is unproven`;
`tests/coverage/staleness.test.ts :: SHADOW-I6: a recording later than asOf is refused`;
`tests/catalog/caveats.test.ts :: SHADOW-I6: a stale downgrade emits the under-reporting caveat by name`.

### SHADOW-I7. Coverage must be the post-lock, narrowed value, and the shadow cannot narrow it itself

Coverage is re-verified under lock **after** the remote read and may only narrow, never widen; if the mapped
source set changed during the remote read the run is superseded outright. sync-shadow is pure and does no IO,
so it cannot re-verify anything. It therefore **requires** the caller to hand it the narrowed value and both
source-calendar sets: `SourceReadWitness` carries `sourceCalendarsBeforeRemoteRead`,
`sourceCalendarsAtLocalRead`, and `coverageNarrowedAfterRemoteRead: true` — a literal `true`, so a caller
holding only pre-read coverage cannot construct the witness at all. A witness whose two sets differ refuses
the translation with `sourceCalendarSetChangedDuringRead`; it is not quietly accepted.

A caller that reads its events and narrows coverage under the source locks can say so with
`coverageNarrowedUnderSourceLocks: true` (SHADOW-I53).

**Proved by.**
`tests/translation/read-witness.test.ts :: SHADOW-I7: a changed source calendar set refuses the translation`;
`tests/translation/read-witness.test-d.ts :: SHADOW-I7: a witness cannot say the coverage was not narrowed`.

### SHADOW-I8. A listing built from stored state can never name a removal

A stored read carries no removal signal of any kind — it cannot name what was deleted. That alone
disqualifies `kind: "delta"` for the source side, and it is a second, independent reason (beside coverage)
that the default is `partial`. `synthesizeSourceListing` has no `delta` arm and fabricates no `Removal`.
The catalog records `noSourceRemovalSignal` as a standing caveat, because "zero explicit removals" here means
"we cannot see them", not "there were none".

Google forces `showDeleted` with a `syncToken` and answers 410 when the token expires; Graph's
`@removed`/`deleted` conflates "deleted" with "moved out of the `calendarView` range", so a provider removal
signal is not even reliably a deletion. Discharged upstream as protocol entry 34 and RECON-I2.

**Proved by.**
`tests/listing/no-delta-arm.test-d.ts :: SHADOW-I8: a synthesized source listing is never a delta`;
`tests/catalog/caveats.test.ts :: SHADOW-I8: every catalog carries the no-removal-signal caveat`.

### SHADOW-I9. An incomplete local read cannot claim a snapshot, and its withheld rows must ride the listing

Absence from a local read is not absence from the source. A recurrence series withheld for exceeding the
occurrence budget is missing for a technical limit; treating it as gone mass-deleted every mirror at the
provider and mass-re-added them on the next run.

`LocalReadCompleteness` requires a count for **every** member of `withholdingCounters` —
`overBudgetRecurrenceSeries`, `emptyTimeRange`, `invertedTimeRange`, `missingSourceEventUid`,
`excludedBySyncPolicy`, `outsideReconciliationWindow`, `unparseableStoredPayload`, `unresolvableTimeZone`,
`supersededRevision` — as a total `Record`, so a caller cannot forget one. Any non-zero counter downgrades
the listing to `partial` and records the counter name in the coverage verdict. The withheld identities ride
the listing's `withheld` array, which `partial` carries, so the planner reports them as
`unresolved: "withheldBySource"` rather than tombstoning them. A counter that disagrees with the length of
the withheld list refuses the translation (`withheldCountsDisagreeWithWithheldList`) — a count without its
identities is the zero that means "we never looked".

`withheldRule: "shieldNamedUids"` opts out for rows that name their uid (SHADOW-I48).

**Proved by.**
`tests/listing/incomplete-read.test.ts :: SHADOW-I9: any non-zero withholding counter downgrades the listing to partial`;
`tests/listing/incomplete-read.test.ts :: SHADOW-I9: withheld identities reach the plan as withheldBySource`;
`tests/overwrite/withheld-series.test.ts :: SHADOW-O5: a stored read missing an over-budget series catalogs zero deletions`.

### SHADOW-I10. The mirror-window retirement path must not be reachable from a synthesized listing

`retiredByTheMirrorWindow` **never consults coverage**. It fires when `mayRetireItsOwnMirrors(authority)`
holds, `scopeIsTheMirrorWindow` is false, the row is non-recurring, a mapping exists, and the row falls
outside `policy.mirrorWindow`. A translation that sets `scope.window` to a bounding source-authority window
while `mirrorWindow` is the requested window manufactures `outsideMirrorWindow` tombstones for every mapping
in the gap — deletions that exist only inside sync-shadow, under unproven coverage, which is the worst
possible catalog artifact.

`buildPolicy` and `synthesizeSourceListing` take the mirror window from **one** field of
`DestinationSyncInput` and write it to both `policy.mirrorWindow` and `listing.scope.window`, making
`sameTimeWindow(source.scope.window, policy.mirrorWindow)` true by construction and this path unreachable.

The honest consequence, again recorded rather than hidden: the live engine's `buildRemoveOperations` **does**
retire mappings outside the requested window, so the shadow under-reports that class. Emitted as the
`mirrorWindowRetirementSuppressed` caveat.

With a `retirement` input the class is planned once per destination, and the caveat is not emitted
(SHADOW-I50).

**Proved by.**
`tests/listing/scope-is-the-mirror-window.test.ts :: SHADOW-I10: the scope window and the mirror window are the same value`;
`tests/overwrite/manufactured-retirement.test.ts :: SHADOW-O6: a mapping between recorded coverage and the requested edge is not catalogued as a deletion`;
`tests/catalog/caveats.test.ts :: SHADOW-I10: suppressing the mirror-window path emits its caveat`.

### SHADOW-I11. Mappings are never pre-filtered by the coverage window

Adds must be matched against **every** existing mapping, not only the authoritative ones. A mapping sitting
between recorded source coverage and the requested window edge looked unmapped, its event was re-added, the
insert was swallowed by the mapping uniqueness index, and the orphaned remote event was deleted on the next
run — one create and one delete per event, per run, indefinitely. `buildMappingSet` forwards every mapping
for the destination and filters nothing; the planner decides at the decision points. In a shadow catalog that
churn loop would read as intentional destruction.

**Proved by.**
`tests/translation/mappings-unfiltered.test.ts :: SHADOW-I11: a mapping outside proven coverage is still in the mapping set`;
`tests/overwrite/coverage-band-churn.test.ts :: SHADOW-O7: an event in the coverage band produces neither a creation nor a deletion`.

### SHADOW-I12. Only `retireMirror` and a replace's retire leg are deletions

`Tombstone` is a two-member union and only one member destroys anything remote: `retireMirror` carries a
`DeleteHandle` and an `ObservedPrecondition` and is a real provider delete; `forgetKnownRow` carries neither
and only drops a local row. Separately, `PlannedWrite` of kind `"replace"` carries
`retire: Extract<WriteIntent, { kind: "delete" }>` alongside `recreate` — every replace **is** a real provider
delete. Counting only `Plan.tombstones` under-reports every drifted mirror; lumping `forgetKnownRow` in
over-reports harmless local cleanup.

`Catalog.deletions` therefore contains exactly the `retireMirror` tombstones plus every replace's retire leg,
each tagged with `origin: "tombstone" | "replaceRetire"`. `forgetKnownRow` goes in `forgottenLocalRows`, a
separate and clearly-named field.

**Proved by.**
`tests/catalog/deletion-membership.test.ts :: SHADOW-I12: a forgetKnownRow tombstone is not a deletion`;
`tests/catalog/deletion-membership.test.ts :: SHADOW-I12: a replace's retire leg is a deletion`;
`tests/catalog/deletion-membership.test-d.ts :: SHADOW-I12: the deletions field cannot hold a tombstone without a handle`.

### SHADOW-I13. A replace is one entry, not a deletion plus a creation

sync-reconcile expresses replace as ONE plan entry (RECON-I25) precisely so a delete cannot land without its
recreate. The catalog renders a replace as a single `ReplacementEntry` showing both legs. Its retire leg is
**counted** in `deletions` (SHADOW-I12) with `origin: "replaceRetire"`, and is **not** duplicated into
`creations`. A reader scanning the deletion count sees the replace, and a reader scanning replacements sees
that it is not an outright removal. An occurrence whose identity changed within its series is a
reassignment, not a delete plus an add, and a verifiable-unchanged reassignment is a mapping-only update with
no provider write at all — it must never appear in `deletions`.

**Proved by.**
`tests/catalog/replace-is-one-entry.test.ts :: SHADOW-I13: a replace renders as one entry carrying both legs`;
`tests/catalog/replace-is-one-entry.test.ts :: SHADOW-I13: a reassignment with no provider write is not a deletion`.

### SHADOW-I14. Deletions are broken out by cause, because the incident turned on the distinction

Retiring a mirror is not deleting a source event. Retiring at the window edge narrows scope; the source event
is retained in Keeper's own store. A reader scanning a catalog for "would this have destroyed something"
judges an `outsideMirrorWindow` retirement completely differently from an `absentFromSnapshot` one. The 1728
far-future rows deleted in production hinged entirely on that distinction, and a single flat deletion count
hides it. Every `DeletionEntry` carries its `TombstoneCause`, and `renderCatalog` emits a separate count per
cause as its own scalar field.

**Proved by.**
`tests/catalog/deletions-by-cause.test.ts :: SHADOW-I14: every tombstone cause gets its own counter`;
`tests/catalog/deletions-by-cause.test.ts :: SHADOW-I14: a cause with no deletions still renders a zero`.

### SHADOW-I15. A deletion entry must locate the real calendar event, and must carry no customer content

Direct tension between the brief's "carry enough with each deletion to find the real calendar event
afterwards" and the codebase's settled convention that divergence telemetry reports booleans and UTF-16
lengths, never values, "so the churn can be attributed without logging customer content". No wide event in
this codebase carries a title, summary, description or location; UIDs, provider ids and state ids are logged
freely.

A `DeletionEntry` carries: `sourceIdentityKey`, `uid`, the recurrence identity (master / override instant /
slot start and end), `remoteEventId`, `deleteHandle`, `handleSource`, `time` (start and end instants or
calendar dates), `sourceCalendar`, `destinationCalendar`, `cause`, `origin`, `preconditionKind` and
`licensedBy`. Every one of those locates the event in the provider UI. It carries **no** title, description
or location, and not even the content fingerprint value — the fingerprint is content-derived and is not
needed to find the event. A title in the catalog would be a new privacy regression against a settled
convention.

**Proved by.**
`tests/catalog/deletion-identity.test.ts :: SHADOW-I15: a deletion entry names the uid, the remote id and the delete handle separately`;
`tests/catalog/no-content.test.ts :: SHADOW-I15: no catalog field carries a title, description or location`;
`tests/catalog/no-content.test.ts :: SHADOW-I15: a rendered catalog of a content-bearing plan contains none of its content`.

### SHADOW-I16. The UID, the remote id and the delete handle are three fields, not one

Identity is not the bare UID, and provider identifiers are not interchangeable. A mapping stores
`destinationEventUid` **and** a separate `deleteIdentifier`; deriving a CalDAV object URL from the embedded
VEVENT UID deleted at a nonexistent path, the 404 was reported as success, and the object was swept again
every sync forever. A catalog that shows only a UID cannot be checked against the calendar, and a reviewer
who assumes `uid === deleteHandle` will misread which object would have been removed. `buildMappingSet`
carries the stored delete identifier through unchanged; it never reconstructs it.

**Proved by.**
`tests/catalog/deletion-identity.test.ts :: SHADOW-I16: a mapping whose delete handle differs from its uid renders all three`;
`tests/translation/mappings-unfiltered.test.ts :: SHADOW-I16: the stored delete identifier is carried through untouched`.

### SHADOW-I17. The catalog shows which delete handle the plan would actually use, and whether it fell back

Reconciliation has just listed the remote copy, so its provider id is already in hand;
`resolveMappingDeleteId` prefers it, because a mapping written before delete identifiers were recorded stores
the iCalUID, which Google's delete endpoint rejects — costing a second batch request per delete and doubling
rate-limit spend. `tombstoneFor` already encodes this preference
(`mirrors.byId.get(...)?.deleteHandle ?? mapping.destination.deleteHandle`). `DeletionEntry.handleSource` is
`"observedListing"` or `"storedMapping"`, because a fallback is itself a finding worth counting across a few
days of traffic.

**Proved by.**
`tests/catalog/delete-handle-source.test.ts :: SHADOW-I17: a handle taken from the observed listing is labelled as such`;
`tests/catalog/delete-handle-source.test.ts :: SHADOW-I17: a mapping with no observed mirror falls back and says so`.

### SHADOW-I18. `provenanceIndeterminate` gets its own field, never an "other" bucket

Only events carrying our own provenance may be deleted from a destination. The shadow adds nothing to that
judgement, but an indeterminate-provenance deletion in a dry run is the single most alarming thing the
catalog could surface. `UnresolvedEntry` is kept per `UnresolvedReason` and `renderCatalog` emits a scalar
counter for each of the eleven reasons; there is no residual bucket. Discharged upstream as RECON-I7,
RECON-I8 and ICAL-I37.

**Proved by.**
`tests/catalog/unresolved-by-reason.test.ts :: SHADOW-I18: every unresolved reason renders its own counter`;
`tests/catalog/unresolved-by-reason.test.ts :: SHADOW-I18: no unresolved entry is folded into a residual bucket`.

### SHADOW-I19. A deletion under unproven coverage is a bug in this package, and must be greppable as one

`DeletionEntry.licensedBy` records the `ProvenCoverage` kind that licensed it. It lets an operator answer
"would this ever have destroyed something" without re-deriving anything, and it makes the impossible case
visible: `renderCatalog` emits `shadow.deletions.unproven_count`, which must always be `0`. If it is ever
non-zero in production, the catalog has named the bug and the events it would have destroyed.

**Proved by.**
`tests/catalog/licensed-by.test.ts :: SHADOW-I19: every deletion records the coverage kind that licensed it`;
`tests/overwrite/unproven-deletion.test.ts :: SHADOW-O8: the real planner produces no deletion under unproven coverage`;
`tests/overwrite/unproven-deletion.test.ts :: SHADOW-O8: the unproven deletion counter names the contradiction rather than hiding it`.

### SHADOW-I20. Silence and failure must never look alike

Three independent precedents in this codebase: "don't wipe existing events when remote fetch fails" made
ingest's outcome a named string with an explicit `flushed` boolean; CalDAV PUTs return no body, so their
pushes are declared **uncomparable** rather than reported as a divergence count of zero; and a run truncated
at the gate is `superseded`, not zero.

`Catalog` is a discriminated union whose failure arms are structurally distinct from a planned run:

- `{ kind: "cataloged", ... }`
- `{ kind: "notTranslated", reason: TranslationRefusal, detail: string }`
- `{ kind: "plannerRefused", sourceCalendar: CalendarKey, invariant: string }`

`deletions: []` is **unreachable** from a failure — the failure arms do not have the field. `renderCatalog`
emits the discriminant as its own scalar (`shadow.outcome`) and the reason as another
(`shadow.not_translated_reason`), so a Grafana filter separates them and counts each cause.

**Proved by.**
`tests/catalog/failure-is-not-silence.test-d.ts :: SHADOW-I20: a failed catalog has no deletions field`;
`tests/catalog/failure-is-not-silence.test.ts :: SHADOW-I20: a refusal and an empty plan render different outcomes`;
`tests/catalog/failure-is-not-silence.test.ts :: SHADOW-I20: every refusal reason is countable on its own`.

### SHADOW-I21. The planner throws, and a shadow run that dies produces no catalog at all

`planReconciliation` throws `ReconcileInternalDataError` from at least three sites: `ensureOneSourceCalendar`,
`refuseDuplicateClaim` and `refuseForeignDestination`. A shadow run that dies on production data produces no
catalog, which in a log aggregator reads identically to a clean run. `catalogTranslation` catches
`ReconcileInternalDataError` **only** — never a bare `Error` — and renders `plannerRefused` carrying the
invariant string. Any other throw propagates; swallowing an unknown failure is the bug this entry exists to
prevent.

**Proved by.**
`tests/catalog/planner-refusal.test.ts :: SHADOW-I21: a duplicate mapping claim renders as plannerRefused, not as zero deletions`;
`tests/catalog/planner-refusal.test.ts :: SHADOW-I21: a non-reconcile error is not swallowed`.

### SHADOW-I22. One plan per source calendar, merged into one destination catalog

`ensureOneSourceCalendar` enforces exactly one source calendar per plan, but the caller in `sync-user.ts`
holds local events drawn from many source calendars mirrored into one destination. A naive translation that
packs them all into one `KnownState` throws on the first multi-source user in production.
`partitionBySourceCalendar` produces one translation unit per mapped source; `catalogTranslation` plans each
and merges. Deletions stay attributed to their originating source via `DeletionEntry.sourceCalendar`.

Cross-source interactions — two sources mirroring the same UID into one destination — are invisible to each
individual plan. That is recorded as the `crossSourceInteractionsInvisible` caveat, not silently omitted.

**Proved by.**
`tests/translation/partition.test.ts :: SHADOW-I22: two source calendars produce two plans and one catalog`;
`tests/translation/partition.test.ts :: SHADOW-I22: a deletion names the source calendar it came from`;
`tests/catalog/caveats.test.ts :: SHADOW-I22: a multi-source run emits the cross-source caveat`.

### SHADOW-I23. Unparseable stored rows become `KnownState.corrupt`, never a filter

`deriveTombstones` opens with `if (input.known.corrupt.length > 0) return { tombstones: [], unresolved:
corruptRowsReported(...) }` — one unparseable stored row disables **all** deletions for that plan and reports
every corrupt row by id. Filtering bad rows out instead would make them look absent and licence their
deletion. `buildKnownState` routes every `IcsInternalDataError` from `parseStoredCanonicalEvent` into
`KnownState.corrupt` with the row's `RemoteEventId`, and never drops a row.

Internal data fails loud; but where the pipeline already **models** the failure, the modelled path wins over
a throw — `requireMappingSyncEventId` throws because there is no modelled path for a mapping with no
identity, and that case (`duplicateSourceIdentityClaim`, `mirrorPointsAtAnotherDestination`) is a translation
refusal here, not a skipped row.

**Proved by.**
`tests/translation/corrupt-rows.test.ts :: SHADOW-I23: an unparseable stored payload becomes a corrupt known row`;
`tests/overwrite/corrupt-rows.test.ts :: SHADOW-O9: one corrupt row alongside four healthy ones catalogs zero deletions`;
`tests/translation/refusals.test.ts :: SHADOW-I23: a mapping identity that cannot be skipped refuses the translation`.

### SHADOW-I24. Local events must arrive already normalized for the destination

Normalization runs **before** reconciliation, never inside the serializer, so the mapping, the content hash
and the pushed resource all agree on one range. Google 400s a zero-duration or inverted range; one calendar
failed roughly fifty times an hour, and the push never recorded a mapping, so the same add was recomputed
every run. Translating raw stored events would make the planner see a range the destination could never hold
and emit phantom replaces — the catalog would then report churn the real engine does not have.

sync-shadow reads nothing and normalizes nothing. `DestinationSyncInput.normalization` is a
`DestinationNormalizationWitness` — `{ appliedBy: "caller"; provider: ProviderId }` with `appliedBy` a
literal — so the caller must assert it; a `provider` that differs from `capabilities.provider` refuses with
`normalizedForAnotherProvider`, and the absence of the field is a compile error, not a default.

**Proved by.**
`tests/translation/normalization-witness.test-d.ts :: SHADOW-I24: a translation cannot be requested without a normalization witness`;
`tests/translation/normalization-witness.test.ts :: SHADOW-I24: a witness for another provider refuses the translation`;
`tests/translation/normalization-witness.test.ts :: SHADOW-I24: the shadow does not itself alter any event time`.

### SHADOW-I25. One window predicate judges every layer, and the shadow supplies none of its own

A timed VEVENT with no DTEND ends at its DTSTART per RFC 5545 §3.6.1; `overlapsTimeWindow` switches to
start-inclusive membership for zero-duration and inverted ranges, and a dedicated test asserts ingest,
materialization and destination reconciliation read the same five degenerate cases identically — a CalDAV
filter that disagreed by one millisecond made a boundary event oscillate between insert and prune forever.

`ReconciliationPolicy.withinWindow` is injected. `ShadowOptions.withinWindow` is passed straight through and
sync-shadow applies **no** window test of its own when deciding what a synthesized listing covers or which
events it forwards. A second predicate is a second answer, and the disagreement shows up as fabricated
deletions at the edges. Window membership is judged on the published span with slack, which is another
reason the shadow forwards everything the caller gave and lets the injected predicate decide.

**Proved by.**
`tests/listing/no-filtering.test.ts :: SHADOW-I25: every event the caller supplies reaches the listing`;
`tests/listing/no-filtering.test.ts :: SHADOW-I25: the injected predicate is the only window judgement made`;
`tests/listing/degenerate-ranges.test.ts :: SHADOW-I25: five degenerate ranges are forwarded unchanged`.

### SHADOW-I26. Storage bounds and mirror bounds are different windows

The caller's stored source events span a wider range than the destination's mirror window — storage is
unbounded, only mirroring is bounded, and windowing an ICS fetch at fetch time once made the snapshot diff
delete every historic `event_state` on first ingest after deploy. The translation must not treat the stored
read's extent as the listing's coverage: coverage comes from the recorded ingest window, the mirror window
comes from the destination's configured ranges, and they are separate fields of `DestinationSyncInput`.
Conflating them is precisely how a shadow run manufactures deletions that exist only inside this package.

**Proved by.**
`tests/coverage/two-windows.test.ts :: SHADOW-I26: the stored read's extent is never used as coverage`;
`tests/coverage/two-windows.test.ts :: SHADOW-I26: the mirror window and the coverage window are separate inputs`.

### SHADOW-I27. Identifier lists are a capped sample beside an uncapped count

Wide-event identifier lists must be bounded by both element count and total bytes, with a per-identifier
truncation for a single pathological value, deduplicated, and emitting only loggable scalars — never an
object, never `undefined`. The production limits are 20 elements / 2048 chars with ` (+N more)` and
`... (truncated)` markers; sync-reconcile's `boundedSample` and `PlanLimits` (`sampleCount: 32`,
`sampleBytes: 4096`) are the in-repo answer and `total` is what makes a truncated sample safe to read.
OpenTelemetry reinforces it from the other side: its default is 128 attributes with **silent** drops and
silent string truncation, so an unbounded deletions array does not fail loudly, it quietly stops being true.

The catalog **is** a wide-event payload, so this is the rendering contract verbatim. `renderCatalog` uses
`BoundedSample` semantics — sample plus uncapped total — and `ShadowLimits` gives **deletions a larger budget
than everything else** (`deletionSampleCount: 200`, `deletionSampleBytes: 65536`) because deletions are the
subject and the budgets should say so; context sections keep reconcile's 32 / 4096. A single identifier is
truncated at `identifierBytes` with an explicit marker. A missing optional field is **omitted**, never
emitted as `undefined`.

**Corrected in review, twice.** A truncated sample said so only by arithmetic against the total, so
`shadow.deletions.sample_omitted` is now emitted beside it: what was dropped is counted, not inferred. And a
deletion was sampled by `identityKey` alone, which loses exactly what SHADOW-I16 says the reader needs and
collapses two distinct destructive intents on one identity into one name. A sampled deletion is now the
composite `identityKey|remoteEventId|deleteHandle|handleSource|origin|cause`, and the deletion byte budget
was raised to 65536 so carrying the locator does not crowd out the names.

**Proved by.**
`tests/catalog/bounds.test.ts :: SHADOW-I27: exactly on the sample limit keeps the whole list`;
`tests/catalog/bounds.test.ts :: SHADOW-I27: one past the limit reports the remainder in the total`;
`tests/catalog/bounds.test.ts :: SHADOW-I27: a complete deletion sample says nothing was omitted`;
`tests/catalog/bounds.test.ts :: SHADOW-I16: a sampled deletion names the remote id and the handle, not only the identity`;
`tests/catalog/bounds.test.ts :: SHADOW-I27: a nine-thousand-character identifier is truncated with a marker`;
`tests/catalog/bounds.test.ts :: SHADOW-I27: a repeated identifier is counted once`;
`tests/catalog/bounds.test.ts :: SHADOW-I27: a missing optional field is omitted, not emitted as undefined`;
`tests/catalog/bounds.test.ts :: SHADOW-I27: every rendered value is a boolean, a number or a string`;
`tests/catalog/bounds.test.ts :: SHADOW-I27: deletions get a larger budget than context sections`.

### SHADOW-I28. The catalog is byte-identical across identical inputs and independent of input order

The ICS telemetry suites assert idempotence and no-churn by name: "settles without churning the surviving row
over repeated polls", "does not churn the stored row when the feed reorders the colliding events". Ordering
must be decided by a stable content-derived signature, not feed order (RECON-I22 / entry 27). Every catalog
section is ordered by `signatureOf`, a NUL-joined content-derived key, never by array position. Otherwise a
few days of production catalogs cannot be diffed or grouped, and an operator cannot tell a new deletion from
a re-log of yesterday's.

**Proved by.**
`tests/catalog/stable-order.test.ts :: SHADOW-I28: identical inputs produce a byte-identical catalog`;
`tests/catalog/stable-order.test.ts :: SHADOW-I28: all permutations of a five-event input produce the same catalog`;
`tests/catalog/stable-order.test.ts :: SHADOW-I28: the catalog is independent of the ambient time zone`.

### SHADOW-I29. Refusal reasons are a named `as const` union, one per cause

A 500-user outage must not render as 500 quiet zeros, and a single opaque failure bucket cannot be
investigated. `translationRefusals` is `as const` and each member names a cause a Grafana query can count:
`noMappedSourceCalendars`, `sourceCalendarSetChangedDuringRead`, `unnormalizedLocalEvents`,
`normalizedForAnotherProvider`, `nonCanonicalInstant`, `mirrorWindowInverted`,
`destinationListingIsNotThisDestination`, `mirrorPointsAtAnotherDestination`, `duplicateSourceIdentityClaim`,
`storedCoverageMissingForMappedSource`, `withheldCountsDisagreeWithWithheldList`. Callers `switch` with
`assertNever`, so an unhandled failure mode is a compile error.

**Proved by.**
`tests/translation/refusals.test.ts :: SHADOW-I29: every refusal reason is reachable from a real input`;
`tests/translation/refusals.test-d.ts :: SHADOW-I29: a switch over the refusal reasons is exhaustive`.

### SHADOW-I30. The shadow never reads the ambient clock, and its only time arithmetic is explicit

`asOf` and `maxCoverageAgeSeconds` arrive as arguments. Instants are compared by
`src/time/instant.ts`, which requires canonical UTC RFC 3339 values and compares them by their own total
order — it never calls `Date`, `Date.parse`, `Intl`, `toLocale*` or reads `process.env`. A non-canonical
instant refuses the translation with `nonCanonicalInstant` rather than being coerced. The reconcile hygiene
suite replaces `globalThis.Date` with a throwing class and asserts planning still succeeds; sync-shadow
carries the same suite adapted to its surface.

**Proved by.**
`tests/hygiene/purity.test.ts :: SHADOW-L3: a run succeeds with Date replaced by a throwing class`;
`tests/hygiene/purity.test.ts :: SHADOW-L3: no source file references Intl, process.env or toLocale`;
`tests/time/canonical-instant.test.ts :: SHADOW-I30: a non-canonical instant refuses the translation`.

### SHADOW-I31. `coverageForWholeFeed` is explicitly rejected

`@keeper.sh/sync-ical` ships `coverageForWholeFeed`, which claims `1800-01-01 .. 2400-01-01`. That is
legitimate for an ICS feed — the feed genuinely **is** the whole calendar — and catastrophic if reused for
stored source state, which is a snapshot of a bounded past read. sync-shadow imports
`parseStoredCanonicalEvent` and `withinTimeWindow` from sync-ical and does not import
`coverageForWholeFeed`; a hygiene test greps for it.

**Proved by.**
`tests/hygiene/rejected-imports.test.ts :: SHADOW-I31: no source file imports coverageForWholeFeed`.

### SHADOW-I32. The destination listing is the caller's, forwarded unchanged

`ObservedState` is `bothSides` whenever the caller read the destination. sync-shadow does not synthesize,
filter, re-order or re-key the destination listing: a `partial` or `cursorLost` destination read must reach
the planner as itself, because the planner's own authority rules are what stop it licensing anything. A
destination listing whose `scope.calendar` is not the destination refuses with
`destinationListingIsNotThisDestination` — a listing of the wrong calendar is not a listing of an empty one.

**Proved by.**
`tests/translation/destination-listing.test.ts :: SHADOW-I32: the destination listing is forwarded unchanged`;
`tests/overwrite/destination-partial.test.ts :: SHADOW-O10: a partial destination listing catalogs no deletion and no overwrite`;
`tests/translation/destination-listing.test.ts :: SHADOW-I32: a listing of another calendar refuses the translation`.

### SHADOW-I33. Every iteration is bounded in the input size, and the bound is proved

The one lockup-adjacent obligation that applies (RECON-I42). The catalog builder walks each plan once; there
is no recursion, no fixed-point loop and no unbounded accumulation. The sample caps must be provably hit
rather than assumed: a pathological plan with tens of thousands of tombstones and a nine-thousand-character
identifier must still render a loggable record within `ShadowLimits`, and the per-source loop must invoke the
planner exactly once per mapped source.

**Proved by.**
`tests/lockup/bounded-walk.test.ts :: SHADOW-L4: a plan with fifty thousand tombstones renders within the limits`;
`tests/lockup/bounded-walk.test.ts :: SHADOW-L5: the planner is invoked exactly once per mapped source calendar`;
`tests/lockup/bounded-walk.test.ts :: SHADOW-L7: a degenerate override chain terminates`.

### SHADOW-I34. The catalog states its caveats rather than implying parity

`catalogCaveats` is `as const`: `mirrorWindowRetirementSuppressed`, `noSourceRemovalSignal`,
`coverageStalerThanTheLiveEngineAccepts`, `crossSourceInteractionsInvisible`,
`underReportsRelativeToLiveEngine`. The last is emitted whenever **any** mapped source came back unproven —
not only when the recording was too old — because every such downgrade suppresses that source's deletions and
the log line has to say so; `mirrorWindowRetirementSuppressed` names its own standing under-report (I10).
Each is emitted on the catalog when the condition that produces it holds,
and rendered as a joined scalar. This package does not compare itself against the existing engine and does
not claim equivalence; the caveats are how the catalog says so in the log line rather than in a design
document nobody reads at 3am.

**Proved by.**
`tests/catalog/caveats.test.ts :: SHADOW-I34: every caveat is reachable and renders by name`;
`tests/catalog/caveats.test.ts :: SHADOW-I34: no catalog claims parity with the existing engine`.

## Not applicable to sync-shadow

### SHADOW-I35. The whole lockup family — deadlines, leases, single-flight, retries, aborts

**NOT APPLICABLE.** sync-shadow awaits nothing: no IO, no clock, no database, no provider, no locks, no
coalescing, no retries. There is no lease to release on throw, no deadline to enforce with a
never-resolving stub, no single-flight leader whose failure could strand followers, no retry path needing a
ceiling, and no abort signal to reject mid-flight. Inventing an async seam so the package has something to
test would add exactly the failure class the obsession exists to prevent.

The honest discharge is structural, following RECON-I45..I48: the purity suite asserts that no export's
`constructor.name` contains `AsyncFunction` and that `catalogShadowRun` returns a plain value, and the
no-`Bun.sleep` hygiene test is carried forward as a cheap guard (`Bun.sleep` is a native primitive
`vi.useFakeTimers` cannot patch — a lesson that cost this team real CI time, and it stays enforced even where
it cannot currently fire). The single lockup obligation that does apply is bounded iteration, and it is
SHADOW-I33 above.

**Proved by.**
`tests/hygiene/purity.test.ts :: SHADOW-L1: no exported function is async`;
`tests/hygiene/no-bun-sleep.test.ts :: SHADOW-L2: no source file references Bun.sleep, setTimeout or setInterval`.

### SHADOW-I36. Provider transport, throttling, quota, reauthentication and cursor persistence

**NOT APPLICABLE.** sync-shadow performs no IO by mandate. Throttle signals, quota scopes, 401/403 handling
and cursor persistence belong to the provider adapters and the caller. `CursorDecision` is rendered into the
catalog verbatim (it is a finding: a synthesized listing always yields `hold: "listingIncomplete"` or
`reset: "corruptKnownState"`), but sync-shadow never acts on it.

### SHADOW-I37. iCalendar parsing, timezone resolution and recurrence expansion

**NOT APPLICABLE.** Lenient parsing, `VTIMEZONE` synthesis, Windows zone mapping, floating-date anchoring,
full-day interpretation, revision collapse and recurrence expansion are all owned by `@keeper.sh/sync-ical`
and are already ledgered as `ICAL-I1`–`ICAL-I71`. sync-shadow imports `parseStoredCanonicalEvent` and
`withinTimeWindow` and reimplements none of it. The one iCalendar-adjacent obligation it carries is
SHADOW-I25: use the shared window predicate and add no second one.

### SHADOW-I38. Applying anything

**NOT APPLICABLE.** A shadow run produces a catalog, never a write. There is no apply path, so
"a delete lands and the recreate fails" is not a failure mode this package can have. What it must not do is
**mis-report** the replace as two independent entries (SHADOW-I13).

## Dependencies taken and rejected

**Taken:** `@keeper.sh/sync-protocol`, `@keeper.sh/sync-ical`, `@keeper.sh/sync-reconcile` — all
`workspace:*`, all consumed as source. Zero runtime dependencies beyond those three. Dev: `vitest ^4.1.4`,
`typescript 5.9.3`, `@types/bun`, `@keeper.sh/typescript-config`.

**Rejected, with reasons.**

- `ical.js` — parsing, already owned by sync-ical, which deliberately reimplemented lenient parsing because
  the production bugs were in leniency, not in conformance.
- `rrule` / `rrule-temporal` — recurrence expansion; sync-shadow never expands, and `rrule.js` carries a
  documented footgun that only UTC-represented `Date` objects are safe.
- `ts-ics` — overlaps sync-ical with no added coverage of the Outlook/Windows-timezone and floating-date
  cases the repo has already paid for.
- `tsdav` — CalDAV transport; this package performs no IO by mandate.
- `temporal-polyfill` — roughly 45 kB gzipped, and more importantly it would introduce a second time model
  beside the protocol's tagged `Instant` / `CalendarDate` / `ZoneId` handles. sync-shadow only ever compares
  and formats already-tagged values; `src/time/instant.ts` is a total order over canonical UTC strings and is
  smaller than the import.
- A logging library — the catalog is a value. Emitting it is the caller's job, which is what keeps the
  package pure.

**On the runner.** Bun is the runtime; the tests run as `TZ=UTC bun x --bun vitest run`, matching every
sibling. Vitest supplies the `typecheck` lane over `tests/**/*.test-d.ts`, which `bun test` has no equivalent
for, and in this package family the type-level guarantees **are** the specification — `partial` carrying
`coverage?: never` is a proof, not a comment. Bare `bun test` is the wrong runner here and produces bogus
`vi.hoisted is not a function` errors. `Bun.file` is used in the ledger-citations hygiene test.

## The test id scheme

Every test is named `SHADOW-<series><n>: <what it proves>`, and the **Proved by** lines above cite that exact
string so the ledger can be walked against the suite by grep.

- `SHADOW-I<n>` — the ledger entry the test honours, one for one.
- `SHADOW-O<n>` — an **overwrite** obligation: a deletion, a write or an identity that must not move. Each
  must fail before its guard exists.
- `SHADOW-L<n>` — a **lockup** obligation: a bound, a ceiling, or the proven absence of a timer, a clock or a
  promise.

### SHADOW-O index — the overwrite family

Each line names the failure it prevents and how the test forces it.

- `SHADOW-O1` — tests/overwrite/no-wipe.test.ts — *a synthesized listing claims the whole window and every
  mirror whose source row is missing is catalogued as a deletion.* Forced by a translation with no coverage
  proof whose mirrors have no matching stored source event at all; an implementation that reaches for
  `snapshot` because the shape is more convenient catalogs every one of them.
- `SHADOW-O2` — tests/overwrite/coverage-false-negative.test.ts — *the author sets `listing.coverage`
  honestly, leaves `policy.coverageBySource` empty, sees zero deletions and declares the engine safe.* Forced
  by running one input twice, once with the proof and once without, asserting the counts differ; an
  implementation that fills only the listing reports zero in both runs.
- `SHADOW-O3` — tests/overwrite/axes.test.ts — *a wide future range licenses a historic deletion.* Forced by
  proving only the future axis and placing one absence on each axis.
- `SHADOW-O4` — tests/overwrite/all-or-nothing.test.ts — *a freshly imported, unmapped calendar deletes every
  Keeper-tagged event another calendar row put there.* Forced by two mapped sources where the second has no
  recorded ingest window; a per-source loop that skips it catalogs the first source's deletions.
- `SHADOW-O5` — tests/overwrite/withheld-series.test.ts — *a recurrence series withheld for exceeding the
  occurrence budget is treated as gone and its mirrors are mass-deleted then mass-re-added.* Forced by a
  stored read with a non-zero `overBudgetRecurrenceSeries` counter and the series' mirror still present;
  asserted over ten consecutive identical runs so re-add churn would show.
- `SHADOW-O6` — tests/overwrite/manufactured-retirement.test.ts — *the scope window and the mirror window
  disagree and `retiredByTheMirrorWindow` manufactures deletions that exist only inside this package.* Forced
  by a mirror sitting between recorded coverage and the requested edge; an implementation that sets
  `scope.window` to a bounding authority window retires it under unproven coverage.
- `SHADOW-O7` — tests/overwrite/coverage-band-churn.test.ts — *a mapping in the coverage band looks unmapped,
  is re-created, the insert is swallowed by the uniqueness index and the orphan is deleted next run.* Forced
  by pre-filtering mappings by the coverage window; the catalog then shows a create and a delete for the same
  identity.
- `SHADOW-O8` — tests/overwrite/unproven-deletion.test.ts — *a deletion is catalogued under
  `{ kind: "unproven" }` and nobody notices — or, worse, is dropped so the catalog reads clean.* Forced from
  both sides: the real planner over every listing kind must catalogue no deletion at all, and an injected plan
  carrying a tombstone or a replace under unproven coverage must publish it, name the identity in the sample
  and count it in `shadow.deletions.unproven_count` (SHADOW-I39).
- `SHADOW-O9` — tests/overwrite/corrupt-rows.test.ts — *a delta diff against an unreadable baseline computes
  bogus deletions.* Forced by one unparseable stored payload alongside four healthy rows; an implementation
  that filters the bad row catalogs its deletion.
- `SHADOW-O10` — tests/overwrite/destination-partial.test.ts — *a truncated destination read presents as an
  empty destination.* Forced by a `partial` destination listing with a fully populated mapping set.
- `SHADOW-O11` — tests/overwrite/destination-cursor-lost.test.ts — *a 410 on the destination wipes the
  mirrors.* Forced by a `cursorLost` destination listing with every mapping present.
- `SHADOW-O12` — tests/overwrite/replace-not-two-entries.test.ts — *a replace is decomposed into a deletion
  and a creation, inflating the number the reader is scanning for.* Forced by a drifted mirror; the catalog
  must show one `ReplacementEntry` and one deletion tagged `replaceRetire`, not two independent entries.
- `SHADOW-O13` — tests/overwrite/reassignment.test.ts — *an occurrence re-paired within its series is
  reported as a deletion plus an add.* Forced by an occurrence whose slot key moved but whose remote state is
  verifiable and unchanged; the catalog must show a mapping-only update and zero deletions.
- `SHADOW-O14` — tests/overwrite/forget-is-not-delete.test.ts — *`forgetKnownRow` is counted as destruction,
  or `retireMirror` is filed as local cleanup.* Forced by a plan carrying one of each; the two must land in
  different fields.
- `SHADOW-O15` — tests/overwrite/echo.test.ts — *an event carrying our own provenance is echoed back and
  catalogued as a write.* Forced by a stored source event stamped `ours` with our own `InstallationId`, an
  outranking revision and a changed fingerprint, beside a control stamped `foreign` that is otherwise
  identical and **does** produce the update — so the suppression is attributable to the guard and not to some
  other rejection (SHADOW-I44).
- `SHADOW-O16` — tests/overwrite/echo.test.ts — *another installation's mirror is catalogued as an orphan
  deletion.* Forced by an `ours` destination event carrying a foreign `InstallationId`.
- `SHADOW-O17` — tests/overwrite/indeterminate-provenance.test.ts — *an unattributable destination event is
  catalogued as a deletion, or filed under a generic bucket.* Forced by an `indeterminate` destination event
  with no mapping; it must appear as `unresolved: provenanceIndeterminate` with its own counter.
- `SHADOW-O18` — tests/overwrite/delete-handle.test.ts — *a legacy iCalUID is shown as the handle the plan
  would use, and a reviewer checks the wrong object.* Forced by a mapping whose stored handle differs from the
  observed one; the catalog must show the observed handle and `handleSource: "observedListing"`.
- `SHADOW-O19` — tests/overwrite/stale-coverage.test.ts — *stored coverage recorded weeks ago is accepted as
  proof of present absence.* Forced by an `ingestWindowRecordedAt` older than `maxCoverageAgeSeconds` with an
  otherwise valid row; the live engine's own `resolveStoredSourceCoverage` passes this input.
- `SHADOW-O20` — tests/overwrite/pre-read-coverage.test.ts — *pre-read coverage is used, having widened while
  the destination was being read.* Forced at the type level: a `SourceReadWitness` with
  `coverageNarrowedAfterRemoteRead: false` must not compile, and a witness whose two source-calendar sets
  differ must refuse.
- `SHADOW-O21` — tests/overwrite/no-content.test.ts — *a title, description or location reaches a log.*
  Forced by a plan whose events carry distinctive marker strings in every content field, asserting none of
  them appears anywhere in the rendered catalog.
- `SHADOW-O22` — tests/overwrite/idempotent.test.ts — *the same input catalogs differently on a second run,
  so an operator cannot tell a new deletion from a re-log of yesterday's.* Forced by comparing two runs
  byte-for-byte, and by all 120 permutations of a five-event input.

### SHADOW-L index — the lockup family

Each line names the failure it prevents and how the test forces it. The family is structurally absent
(SHADOW-I35); these prove the absence rather than exercise a timer.

- `SHADOW-L1` — tests/hygiene/purity.test.ts — *an await is introduced and with it a deadline, a lease and a
  single-flight coordinator that can wedge.* Forced by reflecting over every export and asserting no
  `constructor.name` contains `AsyncFunction`, and that `catalogShadowRun` returns a plain value rather than a
  thenable.
- `SHADOW-L2` — tests/hygiene/no-bun-sleep.test.ts — *`Bun.sleep` enters the package and `vi.useFakeTimers`
  silently fails to patch it, burning real CI wall time.* Forced by grepping `src` for `Bun.sleep`,
  `setTimeout`, `setInterval` and `new Promise`.
- `SHADOW-L3` — tests/hygiene/purity.test.ts — *the ambient clock or the ambient zone leaks in and the
  catalog stops being reproducible.* Forced by replacing `globalThis.Date` with a throwing class, running a
  full catalog, and re-running under `TZ=Pacific/Kiritimati` asserting byte equality.
- `SHADOW-L4` — tests/lockup/bounded-walk.test.ts — *an unbounded deletions array quietly stops being true
  when the log pipeline drops it.* Forced by a plan with fifty thousand tombstones and a
  nine-thousand-character identifier, asserting both the count cap and the byte cap are hit and the record
  stays loggable.
- `SHADOW-L5` — tests/lockup/bounded-walk.test.ts — *the per-source loop re-plans a source, or plans a source
  it was not given.* Forced by a counting stub planner over three mapped sources, asserting exactly three
  invocations with three distinct calendar keys.
- `SHADOW-L6` — tests/lockup/bounded-walk.test.ts — *one pathological identifier consumes the whole byte
  budget and hides every other deletion.* Forced by one nine-thousand-character uid followed by fifty normal
  ones, asserting the normal ones still appear.
- `SHADOW-L7` — tests/lockup/bounded-walk.test.ts — *a self-referential occurrence chain recurses.* Forced by
  an override whose recurrence instant names its own master and a slot pair that reference each other.
- `SHADOW-L8` — tests/lockup/render-is-total.test.ts — *a catalog member renders as a throw and the shadow
  run produces nothing, which reads as a clean run.* Forced by a table over every `Catalog` arm, every
  `TranslationRefusal`, every `TombstoneCause` and every `UnresolvedReason`, asserting each renders.

### SHADOW-I39. A deletion under unproven coverage is published and flagged, never dropped

**Reversed in review.** The first implementation had `deletionsOf` return `[]` whenever the plan's coverage
was not `proven`, arguing that publishing such a deletion publishes the thing SHADOW-I19 forbids. That was
backwards, and it was wrong on the facts twice over:

- **It was not a narrow guard.** Only `absentFromSnapshot` tombstones are coverage-gated inside the planner
  (`absenceIsProven`); a `replace` write's retire leg comes from `decideReassignedWrite` and is produced
  regardless of coverage. Coverage is unproven on ordinary paths — `recordingTooOld`, `localReadIncomplete`,
  `siblingSourceUnproven` (which downgrades every partition if any one is unproven). So a planned DELETE of a
  real calendar event could vanish from `catalog.deletions` while its sibling recreate was published.
- **It broke SHADOW-I20 in the one field that matters.** A dropped deletion rendered byte-for-byte like a
  clean run, and `licensedBy: "unproven"` and `shadow.deletions.unproven_count` — the fields that exist so
  the bug can be named — were structurally unreachable.

Every deletion the planner emits is now catalogued, tagged with the coverage kind that licensed it, and
counted by `shadow.deletions.unproven_count`. A non-zero count is the alarm; zero is a fact, not a
suppression. The safety claim is unchanged and is still proved: under the real planner, no listing kind
crossed with any tombstone cause produces a deletion under unproven coverage, because by SHADOW-I1 an
unproven listing is `partial`, whose authority is `none`.

**Proved by.**
`tests/overwrite/unproven-deletion.test.ts :: SHADOW-O8: the real planner produces no deletion under unproven coverage`;
`tests/overwrite/unproven-deletion.test.ts :: SHADOW-O8: a deletion a planner emits under unproven coverage is published and flagged`;
`tests/overwrite/unproven-deletion.test.ts :: SHADOW-O8: a replace's retire leg under unproven coverage is counted too`;
`tests/overwrite/unproven-deletion.test.ts :: SHADOW-O8: a proven plan under the same shape does still catalogue its deletion`.

### SHADOW-I40. A mirror stamped by another installation is a finding, not a silence

`classifyProvenance` gives four dispositions, and `planReconciliation` reports only `indeterminate` mirrors
it cannot attribute. A destination event stamped `ours` by a *different* installation and claimed by none of
our mappings is equally unattributable from here: we cannot tell whether it is another Keeper.sh
installation's mirror that must be left alone or an orphan of ours. It must never become a deletion — that
is the whole of SHADOW-O16 — but it must also not vanish, so the shadow adds it to `unresolved` under
`provenanceIndeterminate`, the one reason that already means "this package cannot attribute this event".
The planner's own indeterminate reports are left untouched, so the two never double-count the same event.

**Proved by.**
`tests/overwrite/echo.test.ts :: SHADOW-O16: another installation's mirror is not catalogued as an orphan deletion`;
`tests/overwrite/echo.test.ts :: SHADOW-O16: the foreign mirror is not silently ignored either`;
`tests/overwrite/indeterminate-provenance.test.ts :: SHADOW-O17: the reported entry names the remote id a reviewer would look up`.

### SHADOW-I41. A corrupt stored row is reported under the id its mirror row was recorded with

`KnownState.corrupt` disables every deletion for that plan and is reported by id, so the id has to be the one
an operator can look up. A stored source payload and the mirror row that mirrors it are joined on the event
UID, not on the stored row's own primary key: those two differ whenever the source was re-ingested under a
new remote id. The corrupt row therefore carries the mirror's `sourceRemoteId` — the baseline the diff would
have been computed against — and falls back to the stored row's id only when nothing mirrors it.

**Corrected in review.** A UID is not an identity. A series carries a master, its overrides and its slots all
under one UID, which `ics-revision-collapse-telemetry.test.ts` records as routine, and the first
implementation resolved a corrupt row with `mirrors.find(uid matches)` — so one unreadable payload was
reported under a *sibling's* remote id and excluded that sibling, not itself, from `known.events`. The
unreadable baseline then looked present, and its stale-revision guard was skipped. Two rules now hold:

- the corrupt row is attributed to the mirror whose `sourceRemoteId` equals the stored row's own id, or to
  the single mirror sharing the UID when there is exactly one, and otherwise to the stored row's own id —
  never to an arbitrary sibling;
- **every** mirror sharing an unreadable UID leaves `known.events`, because a listing that dropped the
  unreadable payload beside a `KnownState` that still holds its siblings is manufactured absence.

**Proved by.**
`tests/overwrite/corrupt-rows.test.ts :: SHADOW-O9: the corrupt row is reported by id rather than being filtered away`;
`tests/translation/corrupt-rows.test.ts :: SHADOW-I23: a corrupt row is reported by its remote id, not dropped`;
`tests/translation/corrupt-rows.test.ts :: SHADOW-I23: an unparseable stored payload becomes a corrupt known row`;
`tests/translation/corrupt-rows.test.ts :: SHADOW-I41: one unreadable occurrence of a uid never borrows a sibling's remote id`;
`tests/translation/corrupt-rows.test.ts :: SHADOW-I41: every mirror sharing an unreadable uid leaves known.events`.

### SHADOW-I42. A fixture default must not swallow the null it is being asked to express

The red-phase `storedSourceEvent` fixture defaulted its payload with `spec.canonical ?? canonicalPayload(…)`,
so the one input written to express "this row was stored without a canonical payload" — `canonical: null` —
silently received a perfectly good payload, and the `unnormalizedLocalEvents` refusal was unreachable from
the suite that claimed to reach every refusal. The default now keys off `Object.hasOwn`, so an explicitly
passed `null` survives. `??` and `||` defaults are the standard way this repository loses a deliberate null;
this is the second time it has hidden a refusal path rather than a value.

**Proved by.**
`tests/translation/refusals.test.ts :: SHADOW-I29: every refusal reason is reachable from a real input`.

### SHADOW-I43. A shadow invariant that breaks still renders a catalog

SHADOW-I21 catches the planner's `ReconcileInternalDataError` and renders `plannerRefused`, but the shadow's
own invariants — a planned removal naming a source identity no mapping claims — threw `ShadowInternalDataError`
out of the catalog stage, past the planner's `try`, and out of `catalogShadowRun` into the caller's sync path.
A dry run riding along on production traffic must never throw into the run it is shadowing, and by SHADOW-I20
a failure must be distinguishable **in the output**. `Catalog` therefore has a fourth arm, `shadowRefused`,
carrying the invariant string, rendered as `shadow.outcome` plus `shadow.shadow_invariant`. It is reachable
today only through an injected `PlanUnit`, which is precisely the case where a contradiction must be named.

**Proved by.**
`tests/catalog/failure-is-not-silence.test.ts :: SHADOW-I43: a broken shadow invariant renders as its own outcome, not as a throw`;
`tests/lockup/render-is-total.test.ts :: SHADOW-L8: every catalog shape renders without throwing`.

### SHADOW-I44. Source provenance is carried, never manufactured

The first implementation stamped every synthesized source event `provenance: { kind: "foreign" }` because
`StoredSourceEvent` had no provenance field, which made reconcile's echo guard structurally unreachable:
`classifyObservations` runs over the **source** listing, so an `ours` row is `suppressedEcho` and an
`indeterminate` one is reported — and laundering both into `foreign` turned our own echo into a write back to
the calendar it came from. That is ICAL-I37 verbatim ("an event carrying our provenance is emitted as ours,
never laundered into foreign"), and the entry that claimed it was discharged upstream was wrong: upstream can
only honour it if this package forwards what the caller read.

`StoredSourceEvent.provenance` is a required `Provenance`, read from the same stored row the fingerprint comes
from, and `synthesizeSourceListing` forwards it unchanged through a switch over the three arms. A caller who
cannot determine it says `indeterminate` — a value the planner reports — and cannot say `foreign` by omission,
because the field has no default.

**Proved by.**
`tests/overwrite/echo.test.ts :: SHADOW-O15: an event carrying our own provenance is not echoed back as a write`;
`tests/overwrite/echo.test.ts :: SHADOW-O15: the same drift from a foreign row is a write, so the guard is what suppressed it`;
`tests/overwrite/echo.test.ts :: SHADOW-O15: an indeterminate source row is reported rather than written or laundered`.

### SHADOW-I45. A row that names an unmapped source calendar refuses the translation

`partitionBySourceCalendar` keeps only the rows whose `sourceCalendar` is in `mappedSourceCalendars`, so a
mirror, a stored event or a withheld row naming any other calendar was silently discarded: its destination
event went unclaimed and the run said nothing about it. Silence standing in for "we could not account for
this input" is SHADOW-I20's failure at the translation layer. `rowOnAnUnmappedSourceCalendar` names the row
and the calendar it claimed, and refuses.

Related, and fixed with it: `LocalReadCompleteness.withheld` now carries the source calendar per row, so each
unit's listing receives only its own withheld events instead of every unit reporting — and mis-attributing —
the whole destination's list.

A caller that passes `retirement` may declare such a mirror in `unlinkedMirrors`. An undeclared one still
refuses (SHADOW-I50).

**Proved by.**
`tests/translation/refusals.test.ts :: SHADOW-I29: every refusal reason is reachable from a real input`;
`tests/translation/refusals.test-d.ts :: SHADOW-I29: a switch over the refusal reasons is exhaustive`.

### SHADOW-I46. An anchor is not a zero-length event

`DeletionEntry.time` is the field an operator uses to find the real calendar event, and a recurring master
has no single occurrence to report. Reporting its anchor as `{ start: anchor.start, end: anchor.start }` — or
an all-day anchor as `endDateExclusive === startDate` — manufactures exactly the degenerate range
`tests/ics/degenerate-range-source-ingest.test.ts` exists to warn about, in the field that is supposed to
locate the event. `EntryTime` is therefore a three-arm union: `occurrence` carries a real `EventTime`,
`seriesAnchor` carries the protocol's `RecurrenceAnchor` unchanged, and `unrecorded` says so out loud for an
identity with no recorded time. Nothing is fabricated, and `removedTimeOf` no longer needs to throw.

**Proved by.**
`tests/catalog/deletion-identity.test.ts :: SHADOW-I15: a deletion entry names the uid, the remote id and the delete handle separately`;
`tests/listing/degenerate-ranges.test.ts :: SHADOW-I25: five degenerate ranges are forwarded unchanged`.

---

## Learned catching up with the live engine

Every behaviour below is opt-in. A caller that passes none of the new inputs gets the plan it always got.

### SHADOW-I47. One unproven source stops only its own deletions

All-or-nothing coverage made one unread source silence every deletion on the destination, while the live engine
has judged each source on its own window for some time. With `coverageRule: "perSource"` the unproven source is
still named, and never loses a copy.

**Proved by.**
`tests/live-parity/per-source-coverage.test.ts :: SHADOW-I47: a verified source keeps creating and deleting beside an unverified one`;
`tests/live-parity/per-source-coverage.test.ts :: SHADOW-I47: the unverified source is still named and never loses a copy`;
`tests/live-parity/per-source-coverage.test.ts :: SHADOW-I47: without the option one unverified source still silences every source`.

### SHADOW-I48. A withheld event with a uid shields that uid, not the destination

One series over the occurrence budget downgraded the whole read. With `withheldRule: "shieldNamedUids"` the
listing stays a snapshot and carries the withheld uid, which keeps every occurrence of that series. A withheld
row with no uid still downgrades the read.

**Proved by.**
`tests/live-parity/shielded-series.test.ts :: SHADOW-I48: ordinary events proceed and every occurrence of the series is kept`;
`tests/live-parity/shielded-series.test.ts :: SHADOW-I48: without the option one withheld series still silences the destination`.

### SHADOW-I49. The input says what the destination read covered

`destinationRead` is `full`, `targeted` with the named copies, or absent. Only a copy the read looked for can be
missing (RECON-I87).

**Proved by.**
`tests/live-parity/destination-read.test.ts :: SHADOW-I49: a copy missing from a full read is recreated and names the lost copy`;
`tests/live-parity/destination-read.test.ts :: SHADOW-I49: a targeted read speaks only for the copies it named`;
`tests/live-parity/destination-read.test.ts :: SHADOW-I49: an input that does not say what was read plans nothing for a missing copy`.

### SHADOW-I50. Retirement is one pass over the destination

`retirement` runs `planDestinationRetirement` once after every source (RECON-I88). It makes a destination with no
mapped source valid, since its leftovers still have to go, and reports a copy it cannot attribute once rather
than once per source.

**Proved by.**
`tests/live-parity/retirement.test.ts :: SHADOW-I50: a copy that left the window is retired once and is no longer unresolved`;
`tests/live-parity/retirement.test.ts :: SHADOW-I50: a destination with no mapped source left retires its leftovers`;
`tests/live-parity/retirement.test.ts :: SHADOW-I50: a row on an unmapped source that was not declared still refuses`;
`tests/live-parity/retirement.test.ts :: SHADOW-I50: without the retirement input the per-source reports are unchanged`.

### SHADOW-I51. A copy claimed twice refuses

Claims were checked within one source, so mirrors of two sources could claim one copy and each plan its own
write. The translation now refuses with `mirrorClaimedTwice`.

**Proved by.**
`tests/live-parity/retirement.test.ts :: SHADOW-I51: a copy claimed by mirrors of two sources refuses`;
`tests/live-parity/retirement.test.ts :: SHADOW-I51: a copy both linked and unlinked, or unlinked twice, refuses`.

### SHADOW-I52. The catalog carries conflicts and causes

The planner found conflicts and the catalog dropped them, so a drifted copy read as a steady one. Conflicts are
now listed with their cause, and writes carry their explanation when the caller asks (RECON-I89).

**Proved by.**
`tests/live-parity/conflicts.test.ts :: SHADOW-I52: a copy edited at the destination is catalogued with its cause`;
`tests/live-parity/conflicts.test.ts :: SHADOW-I52: a conflict no mapping explains is refused, not invented`;
`tests/live-parity/destination-read.test.ts :: SHADOW-I52: a run that did not ask for explanations gains no field`.

### SHADOW-I53. Coverage narrowed under the source locks is a truthful witness

The live engine reads events and coverage together under the source locks, before the remote read. The witness
in SHADOW-I7 could not say that without lying, so `SourceReadWitness` gained a second form. The caller must still
refuse a run whose mapped sources changed during the read.

**Proved by.**
`tests/live-parity/retirement.test.ts :: SHADOW-I53: coverage narrowed under the source locks is a truthful witness`.
