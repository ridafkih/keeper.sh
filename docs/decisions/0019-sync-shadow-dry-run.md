# 0019. The next sync engine runs beside the live one as a dry run that only logs

- Status: accepted
- Date: 2026-12-26
- Builds on: the `packages/sync-kit` packages and their ledger, `packages/sync-kit/LEARNINGS.md`

## Context and problem statement

The next sync engine (`packages/sync-kit`) has only been tested on made-up calendars. Before it can replace the live engine we need to see what it would do with real destination runs, next to what the live engine did, without any risk to a calendar.

## Decision drivers

1. The dry run never writes to a provider or the database, and never changes the live run's operations, order, results, retries, locks or progress.
2. It is off by default, so a self-hosted instance sees no change.
3. The two engines' logs together hold what is needed to judge a run, and none of the calendar's text.

## Decision

The worker keeps references to what a sampled live run read, planned and did. After the job has settled, a timer maps those inputs for the kit, plans with the kit in memory, compares the two plans row by row and logs the result.

The kit is given the data the live engine already fetched. It makes no request of its own, and no provider client, token or database handle can be reached from `services/worker/src/dry-run`. `tests/dry-run/end-to-end/isolation.test.ts` holds that. `tests/dry-run/end-to-end/beside-the-live-engine.test.ts` runs the real job with the dry run on and off, over nine kinds of run, and compares provider calls, flushes, locks, database writes, broadcasts, progress, results and the live log.

### Settings

| Setting | Meaning | Default |
|---|---|---|
| `SYNC_DRY_RUN_ENABLED` | exactly `true` turns it on | off |
| `SYNC_DRY_RUN_SAMPLE_RATE` | share of destination calendars, 0 to 1 | `0` |
| `SYNC_DRY_RUN_CALENDAR_IDS` | calendars that are always included | none |
| `SYNC_DRY_RUN_MAX_ROWS` | can only lower the limit | `5000` |

It also stays off without `ENCRYPTION_KEY`, and any value it cannot read means off. When it was asked for but cannot run, the worker logs one `sync-dry-run.state` line at start with the setting to fix, and never the value: `enabled_value_unreadable`, `encryption_key_missing`, `sample_rate_unreadable`, `max_rows_unreadable`, `calendar_ids_unreadable` (an entry is not a calendar id) or `nothing_sampled`. The sample is chosen from a hash of the calendar id, so it is stable and raising the rate only adds calendars.

**Off switch.** Setting the Redis key `sync-dry-run:off` to any value stops every worker, usually within 15 seconds and within about 35 seconds when Redis answers slowly. A switch that cannot be read counts as off. Unsetting `SYNC_DRY_RUN_ENABLED` needs a restart.

It also turns itself off until the next restart after three failures in a row, one slice of work of a second, or three slices over 250 ms within an hour.

## What is logged

Join everything on `sync.run_id`. It is set on the live line of a sampled run only. Do not join on `operation.name`: the live line is `sync:calendar` when the engine reported a result and `push-sync` when it did not get that far.

| Line | Count | Holds |
|---|---|---|
| live line | one | what it always held, plus `sync.run_id` |
| `sync-dry-run.part` | zero or more | `dry_run.rows`, one JSON string per event or copy: both plans, both reasons, the live steps, evidence, safety checks and a label |
| `sync-dry-run.summary` | one, last | status, windows, reads, sources, totals of both engines, labels, checks, digests, cost |
| `sync-dry-run.state` | one per change of state or reason | on, off or tripped, with the reason |

How to read a summary:

- Trust a comparison only when `dry_run.status` is `compared`, `dry_run.complete` and `dry_run.sum_ok` are true, and both `dry_run.*_plan_unaccounted` counts are 0.
- `dry_run.zero_counts_omitted` is always true: a missing count under `checks`, `kit`, `labels`, `left_out` or `set_aside` is zero. A log store may limit the number of fields on a line, and these counts are mostly zero.
- `dry_run.sources_logged` can be lower than `dry_run.sources_total`. The list stops at 100 sources or 6 KB. Refused sources take the first places, and `dry_run.sources_refused` counts them all.
- `dry_run.dropped_total` counts the sampled runs since the process started that were given up: over a limit, expired, cleared when the dry run stopped, or interrupted while their record was written (`recorder_failed` with the detail `not_written`). `dry_run.unreported_total` counts those of them that never got a line of their own. Both are on every summary except `dropped_shutdown`, so a gap in the log can be sized.
- `dry_run.dropped_total` is not the number of runs without a comparison. Runs that end as `live_skipped`, `live_read_failed`, `sources_changed`, `live_superseded`, `kit_refused`, `kit_failed`, or `recorder_failed` with another detail, are not in it. Count those by their status.
- `dry_run.set_aside.*` counts the rows of series that were kept from the kit, because it cannot plan them yet. When the reason is two mappings for one event in one slot, `dry_run.substitutions` holds `duplicate_mappings_would_refuse_destination`: the kit on its own would refuse the whole destination. When the reason is two events in one slot, it holds `duplicate_events_would_stay_unwritten`: the kit would write neither event and still plan the rest, while live writes both. The digests of such a run differ.
- `dry_run.foreign_remote_reported` is true when Outlook was read in full, or when such a copy was seen anyway. The Google and CalDAV readers never return a copy that Keeper.sh did not make, and a targeted read asks for known copies only. A `foreign_remote` count of zero says nothing there.
- The two digests are equal only when both plans do the same to the same rows at the same times.
- `dry_run.sources` ages carry two answers, `would_be_stale` (14 days, OAuth sources) and `would_be_stale_if_polled` (2 days). The capture does not know how a source is read, so the reader has to choose.
- `dry_run.kit_unresolved_unaccounted` counts what the kit reported as unresolved and no row could carry.
- `dry_run.compose_ms` and `dry_run.resident_mb` show what the dry run cost.
- A run that the kit refused, or that failed while it was mapped, planned or recorded, keeps its live rows, with the label `undecidable`. If the kit's planner itself refused or failed, the live plan was still checked. Otherwise no check ran. A summary with any other status has no rows and no provider name. Take the provider from the live line.
- A live line with a `sync.run_id` and no summary means that the process stopped, or that the dry run was switched off or tripped, before the run was compared.
- `skipped_size` with the detail `text`, and `dropped_memory` with `held_text`, mean that the events' text was over the limit for one run (20 million characters) or for all waiting runs (40 million).
- `expired` means the job never settled, was replaced because the same job began again, or stopped before its lock was released, for example when taking the lock threw.

### How to read a row

Each entry of `dry_run.rows` is one JSON object. A key that is missing has no value, or the value is empty. Times are in seconds since 1970.

| Key | Meaning |
|---|---|
| `k` | kind of row: `m` a mapping, `e` an event without a mapping, `c` a copy that no mapping holds |
| `m`, `ev`, `es`, `sc` | ids of the mapping, the event, its stored event state and its source calendar |
| `s`, `e` | start and end as the mapping recorded them. For an event or a copy, its own times |
| `ns`, `ne` | the event's times now, if they are not `s` and `e` |
| `f` | facts, listed below |
| `lo` | why live left the event of this mapping out, listed below |
| `lp`, `lr` | what live planned, and why |
| `le` | the event live paired with this mapping, if it is not `ev` |
| `ls` | what live did, in order. Each step is `[step, succeeded, status code, reason]`, and the steps are `update`, `delete`, `add`, `flush` (the database write) and `undo`. The list holds 24 steps at most: the first 23 and the last |
| `lx` | how many steps `ls` leaves out, all of them just before its last entry |
| `lf` | how the copy ended up after live, listed below |
| `kp`, `kr` | what the kit planned, and why |
| `ke` | the event the kit paired with this mapping, if it is not the one live used |
| `kt` | the time the kit planned, if it is not the event's time, or `unreadable` |
| `dr` | what changed on the copy since it was last written: `content`, `availability` or `time` |
| `df` | which fields differ between the copy and the current event (`title`, `description`, `location`, `all_day`), without their text. Given when live writes the copy or only updates its database row |
| `sb`, `so` | hash of the event when it was last written, and of the event now |
| `ce`, `co` | hash of the copy as expected, and as read |
| `u`, `d` | hash of the copy's uid and of its delete id |
| `cl`, `ck` | safety checks that live and the kit failed, listed below |
| `x` | the label, which sums up how the two plans compare, listed below |

A row whose plans agree and do nothing is logged only as a sample of 20. A run logs at most 2,000 rows, those with a failed check first, then those whose plans differ. `dry_run.rows_omitted` counts every row left out. In a run without a kit plan every row is logged up to that limit, and the `undecidable` rows that live did nothing to come last. Idle rows labelled `set_aside`, and idle rows of a shared copy, take their place among the rows whose plans differ, so in a very large run they can push out planned creates. When `dry_run.complete` is false, the run was over that limit, and some of the omitted rows hold planned changes. The totals, labels, checks and digests in the summary still count them.

**What was planned (`lp`, `kp`).** Live has `none`, `create`, `write` (delete the old copy and make it again, or update it in place), `delete` and `bookkeeping` (update only the database row). The kit has `none`, `create`, `update`, `recreate` (the copy is missing), `replace`, `delete`, `conflict` (the copy was edited, so it is left alone; the exceptions are under "Differences to expect") and `unresolved` (the kit cannot tell what is right, so it does nothing).

**Why live acts (`lr`).**

| Value | Meaning |
|---|---|
| `local_changed` | the source event changed since it was last written |
| `copy_missing` | the read did not find the copy |
| `copy_content`, `copy_availability`, `copy_time` | the copy no longer has the event's text, availability or time |
| `reidentified` | the occurrence took a new identity, and live writes its copy again |
| `left_window` | the mapping's time lies outside the destination's sync window |
| `source_absent` | the source event was not among the events read |
| `source_unmapped` | the source calendar is no longer linked, or the mapping never stored it |
| `unclaimed_copy` | no mapping holds this copy |
| `delete_id_learned`, `identity_learned` | bookkeeping only: live stores a new delete id, or the new identity of the occurrence |

`kr` uses the kit's own names for its reasons. On a row kept from the kit it is `duplicateIdentity`, `duplicateDeleteId`, `invalidTime` or `ambiguousCopy`. On a row without a kit plan it is `kit_refused`, `kit_failed` or `not_mapped`.

**End states (`lf`).**

| Value | Meaning |
|---|---|
| `unchanged` | live planned nothing, or a create that left nothing behind |
| `done` | what live planned was carried out and recorded |
| `old_copy_kept` | the read saw the copy, and live could not change or delete it |
| `no_copy` | live deleted the old copy and there is no new one |
| `not_seen` | the read did not find the copy where it was recorded, and live made no new one. The copy may be gone, or somebody may have moved it out of the window. `ls` says whether a delete succeeded |
| `duplicate_possible` | live made a copy that it could neither record nor remove |
| `not_attempted` | live planned a change, but the run ended first |
| `unknown` | the evidence does not settle it. For example, a call was rejected, a write was not recorded, or a delete failed on a copy that the read never looked for |

**Labels (`x`).**

| Value | Meaning |
|---|---|
| `same` | both plans do the same |
| `live_only`, `kit_only` | only that engine acts |
| `different_action` | both act, in different ways |
| `different_pairing` | both write the copy, for different events |
| `different_time` | both do the same, but the kit at another time, or at one that cannot be read |
| `drift_only` | live overwrites a copy that was edited at the destination, and the kit reports a conflict |
| `drift_blocks_source_edit` | the same, but the event's times changed as well, and the kit holds that change back, unless somebody already moved the copy to the event's new times. Any other source edit is written over the hand edit by both, with the label `same` |
| `live_bookkeeping` | live only updates its database row, and the kit does nothing |
| `lost_edit` | live only updates its database row although the source changed, and the kit writes the change |
| `set_aside` | the row was kept from the kit. `kr` gives the reason |
| `undecidable` | there is no kit plan. `kr` says why |

**Safety checks (`cl`, `ck`).** They are computed from the facts, not from either plan.

| Value | The engine |
|---|---|
| `unsafe_delete` | deletes a copy that is still needed, or whose source nobody could read. It does not cover the old copy of an event that moved to where its own calendar is not covered (`source_beyond_window`, with `ns` and `ne`): that copy is at the wrong time, but the event then has none, and no check says so. For a mapping that never stored its source calendar, it fires when the event was read under the id that the mapping holds, at the recorded time, and also when the row has `withheld` or `copy_shared`, even if the event was not read |
| `missed_delete` | keeps a mapping or a copy that has no source any more |
| `missed_create` | leaves an event without a copy |
| `missed_edit` | leaves a source change unwritten |
| `pointless_write` | writes a copy that is already right |
| `duplicate_copy` | makes a second copy |
| `wrong_time` | writes at a time that is not the event's. A replacement carries no planned time in the kit's plan, so it is judged by the event's time |

**Facts (`f`).**

- `in_requested`, `in_source` and `in_aggregate` say which windows hold the times in `s` and `e`: the destination's sync window, what the source calendar covers, and what all sources cover together. Without `source_mapped`, `in_source` only repeats `in_requested`. `behind_aggregate` means between the start of the first and the start of the last.
- `source_present` means that the event was read. `source_beyond_window` means that it still exists but lies outside what its own calendar covers. `source_mapped` and `source_verified` say that its calendar is linked and that its coverage is known.
- `withheld` means that the series has more occurrences than live may read.
- `copy_covered` means that the read looked for the copy: by its id in a targeted read, and at its recorded time in a full read. `copy_present` means that it was found. Covered but not present is no proof that the copy is gone. In a full read of Google or CalDAV, a copy that somebody moved out of the window looks the same. Without `copy_covered`, a missing copy says nothing at all.
- `copy_shared` marks a copy that more than one mapping holds. Deleting it is unsafe while another mapping needs it. Writing it for one event leaves the others without a copy, and no check reports that. So a `drift_only` row with this fact may be no hand edit at all: live takes the copy from the other event, and the kit leaves it alone. `uid_claimed` marks a copy without a mapping whose uid a mapping names.
- `match_exact` and `match_legacy_uid` say how the copy was matched to its mapping.
- `availability_folded` means that the destination cannot store the event's availability, so both engines write "busy".
- `baseline_unknown` means that what was last written to the copy is not known, so an empty `dr` does not rule out a hand edit. CalDAV mappings never store the text, so every changed event has this fact there, and so has a renumbered one, unless the event now in its slot is unchanged. `source_hash_unknown` means that the mapping holds no source hash, so no missed edit can be claimed.

**Why live left an event out (`lo`).** `missing_uid`, `sync_policy` and `over_budget_series` name the rule. `native_duplicate` means that the destination already holds the original event. `native_duplicate_in_series` means that another occurrence of the same series was left out for that reason. This one may have been too, or it may have been cancelled. Without `in_source`, or without `source_mapped`, it may also lie outside the window that live reads, which spans only what the linked sources cover. The log cannot tell which. An edited occurrence that a sync rule excluded is found by its time, so in an all-day series that is not stored at midnight UTC it has no `lo`, or `native_duplicate_in_series` if that applies to the series. `dry_run.left_out.excluded_by_policy` still counts it.

A run without a kit plan because it could not be mapped or recorded carries only the two copy facts, and no checks.

Uids, delete ids and content are keyed hashes, and so are the ids of series occurrences, which are not database ids. Join those on the mapping id `m`. A provider reason passes only if it is on the list in `record/provider-reasons.ts`, and an error class only if it is named like one. Otherwise they read `unlisted`. A step gives the provider's reason if it is on the list, and the error class if not. The live Google provider reports no reason, so a refused Google write shows only its status code and error class.

## Differences to expect

These are not faults in the comparison.

- A copy edited at the destination: live restores it, the kit reports a conflict (`drift_only`). If the event's times changed too, the kit still reports a conflict and holds the change back (`drift_blocks_source_edit`). Its reason is then `mirrorTimeChanged`, because it compares the copy with the event's new times. If the copy was moved by hand to exactly those times, the reason is `mirrorContentChanged` although no text changed, and nothing is held back. `dr` says what was changed on the copy. If only something else changed in the source, such as the title or the availability, the kit writes that change over the hand edit, as live does (`same`). To count hand edits, count the rows with `dr`, not the two labels. A row with `baseline_unknown` may still hide one. When the mapping stores no text hash, as with CalDAV, the kit cannot see that the copy's text was edited, so if the event then changes or moves it writes over the edit, as live does (`same`).
- An occurrence that takes a new identity in the same slot and was edited at the same time, even in its title: live only stores the new hash and loses the edit, the kit writes it (`lost_edit`). Live does write it, with the label `same`, in a run that did not read the copy, and when the mapping has no stored value for the part that changed: no text hash for an edit to the text, or no availability for an edit to the availability. CalDAV mappings never store the text hash, so expect few `lost_edit` rows there.
- An unchanged occurrence that takes a new identity, in a run that read only some copies and not this one: live writes the copy again, the kit does nothing (`live_only`).
- An occurrence that takes a new identity while its mapping holds no source hash (`source_hash_unknown`): live only updates its database row, the kit writes the copy again because it cannot know that nothing changed (`kit_only`). If the event was also edited and the mapping has no stored value for the part that changed, live writes the copy too (`same`). No check can fire. `df` helps to tell the two cases apart: it names the fields when live may have lost an edit to the text. When it is empty the copy already holds the event's text, but live may still have lost an edit to something else, such as the availability or the time zone, and the log cannot show that. A destination that rewrites text on its own also shows up there.
- An event that moved from outside what its source calendar covers to inside it, while its mapping still holds the old time: live never writes the new time, on any run, because it only compares mappings whose old time the source covers. The kit writes it (`kit_only`). Live fails the check `missed_edit`, or `missed_create` when the copy is missing. This is a fault in the live engine.
- A copy that left the sync window while its event moved back in: live deletes it, the kit updates it (`different_action`).
- An event marked as working elsewhere, copied to Google: both plan a create, but live never sends it. The live step reads `no_copy_id`, and the summary names the substitution.
- An edited or moved occurrence, inside the window, of a series that is over the recurrence budget: live cannot read the series, keeps the copies of its plain occurrences, and deletes the copy of the edited one. The kit is given the same events, so it plans the same delete. The label is `same`, and both engines fail the check `unsafe_delete`. This is a fault in the live engine, not in the comparison.
- A mapping that never stored its source calendar, for an event that was read but lies outside what its own calendar covers: both engines delete the copy as if the calendar were no longer linked. The label is `same`, and both fail the check `unsafe_delete`. No check fires when the event moved there, when the occurrence took a new identity (a row of its own then shows the event with `source_beyond_window`), or when the coverage of its calendar is not known. If live reuses the copy for a new occurrence of the series instead, the label is `different_action` and only the kit fails, although the event has no copy after either plan.

## What this cannot prove

- Reading and writing. The kit's own listing, parsing, time zones, recurrence, retries and conditional writes are never used. The summary says so in `dry_run.*_tested`.
- Anything both engines share: the content hash, the matching of copies to mappings and the stored rows. An error there reads as agreement. The kit also knows each copy by its mapping id, so its own guard against two mappings that claim one copy cannot fire here. The check `unsafe_delete` covers that case. The safety checks are computed apart from both planners to narrow this.
- How the kit behaves over time. Every comparison starts from the state the live engine left.
- Large destinations. Runs over the row limit are skipped, so count statuses before drawing a conclusion.

It is not free either. It shares the worker's process, memory and event loop, and works about 5% of one core at most. While a run waits behind another, copying the text it needs out of the provider's answers can take the same again for a moment.

## Before the kit may write

- The provider adapters: description length cap, meeting links and conferences, reminders, private copies, `TRANSP:OPAQUE`, Graph permanent deletion, UTC output, category case, installation stamp, `If-Match`, offsetless times, renamed CalDAV objects, create keys (the CalDAV writer may refuse the planner's), the recurrence field, `writeAccessDenied`, ICS parser gaps and the collection time zone.
- Google reading: working locations, birthdays and unknown event types are read differently from the live engine, and so are 403 reasons, Windows zone names with an offset, and all-day events away from midnight UTC.
- Microsoft reading: the calendar list stops after Graph's first page (`@odata.nextLink` is ignored) and is still reported as complete. So do the occurrences of a series, when the adapter expands it: the ones after the first page are missing from a listing that claims to be complete. The live engine reads every page.
- CalDAV reading: when the server refuses or fails the listing of the calendar home, even with a 401, the calendar list is empty and still reported as complete. The live engine reports the 401 as an authentication error.
- CalDAV credentials: the adapter sends the account's password to whatever host or scheme the server names as the calendar home. The live engine keeps every request on the account's own origin.
- CalDAV sign-in: a password with characters outside ASCII is not sent as UTF-8 over Basic authentication, so an account that works in the live engine can be refused.
- The planner gaps in RECON-I90.

## Open questions for a person

1. Should a copy edited at the destination be restored, as today, or left alone and reported? The kit leaves it alone only until the source changes in something other than its times, and it cannot see an edit to the text of a CalDAV copy at all once the event changes.
2. The dry run drops work when the worker uses more than 700 MB. That number is a starting point, not a measurement. Compare it with the normal memory use of the worker before raising the sample rate.
3. Should an event marked as working elsewhere reach a Google calendar?

Start at a rate near `0.01` and compare the live `duration_ms` of sampled and unsampled calendars before raising it.
