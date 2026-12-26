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

It also stays off without `ENCRYPTION_KEY`, and any value it cannot read means off. When it was asked for but cannot run, the worker logs one `sync-dry-run.state` line at start with the setting to fix, and never the value: `enabled_value_unreadable`, `encryption_key_missing`, `sample_rate_unreadable`, `max_rows_unreadable` or `nothing_sampled`. The sample is chosen from a hash of the calendar id, so it is stable and raising the rate only adds calendars.

**Off switch.** Setting the Redis key `sync-dry-run:off` to any value stops every worker within about 25 seconds. A switch that cannot be read counts as off. Unsetting `SYNC_DRY_RUN_ENABLED` needs a restart.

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
- `dry_run.dropped_total` counts the sampled runs since the process started that were not compared, and `dry_run.unreported_total` those that never got a line of their own. Both are on every summary, so a gap in the log can be sized.
- `dry_run.set_aside.*` counts the rows of series that were kept from the kit, because it cannot plan them yet. When the reason is two mappings for one event in one slot, `dry_run.substitutions` holds `duplicate_mappings_would_refuse_destination`: the kit on its own would refuse the whole destination. The digests of such a run differ.
- `dry_run.foreign_remote_reported` is false for Google and CalDAV, whose readers never return a copy that Keeper.sh did not make. A `foreign_remote` count of zero says nothing there.
- The two digests are equal only when both plans do the same to the same rows at the same times.
- `dry_run.sources` ages carry two answers, `would_be_stale` (14 days, OAuth sources) and `would_be_stale_if_polled` (2 days). The capture does not know how a source is read, so the reader has to choose.
- `dry_run.kit_unresolved_unaccounted` counts what the kit reported as unresolved and no row could carry.
- `dry_run.compose_ms` and `dry_run.resident_mb` show what the dry run cost.
- A run that the kit refused, or that failed while it was mapped, planned or recorded, keeps its live rows, with the label `undecidable`. If the kit's planner itself refused or failed, the live plan was still checked. Otherwise no check ran. A summary with any other status has no rows and no provider name. Take the provider from the live line.
- A live line with a `sync.run_id` and no summary means that the process stopped, or that the dry run was switched off or tripped, before the run was compared.
- `skipped_size` with the detail `text`, and `dropped_memory` with `held_text`, mean that the events' text was over the limit for one run (20 million characters) or for all waiting runs (40 million).
- `expired` means the job never settled, was replaced because the same job began again, or stopped before its lock was released, for example when taking the lock threw.

How to read a row, beyond the two plans (`lp`, `kp`) and their reasons (`lr`, `kr`):

- `kt` is the time the kit planned, given only when it is not the event's time. Such a row is labelled `different_time` and fails the check `wrong_time`. A replacement carries no planned time in the kit's plan, so it is judged by the event's time.
- `lo` says why live left the event of this mapping out: `missing_uid`, `native_duplicate`, `over_budget_series` or `sync_policy`. The fact `source_beyond_window` says that the event still exists but lies outside what its own calendar covers, and `ns` and `ne` say when.
- `copy_shared` marks a copy that more than one mapping holds. Deleting it is unsafe while another mapping needs it.
- `copy_covered` is set only when the live read would have listed the copy. Without it, a missing copy proves nothing.
- `baseline_unknown` and `source_hash_unknown` mean that the mapping never stored what was last written, so no hand edit or missed edit can be claimed.
- `df` names the fields that differ between the copy and the current event, not their text.
- `ls` stops at 24 steps, and `lx` counts the rest.

Uids, delete ids and content are keyed hashes, and so are the ids of series occurrences, which are not database ids. Join those on the mapping id `m`. A provider reason passes only if it is on the list in `record/provider-reasons.ts`, and an error class only if it is named like one. Otherwise they read `unlisted`.

## Differences to expect

These are not faults in the comparison.

- A copy edited at the destination: live restores it, the kit reports a conflict (`drift_only`, `drift_blocks_source_edit`).
- An occurrence that takes a new identity in the same slot and was edited at the same time, even in its title: live only stores the new hash and loses the edit, the kit writes it (`lost_edit`).
- An unchanged occurrence that takes a new identity, in a run that read only some copies and not this one: live writes the copy again, the kit does nothing (`live_only`).
- A copy that left the sync window while its event moved back in: live deletes it, the kit updates it (`different_action`).
- An event marked as working elsewhere, copied to Google: both plan a create, but live never sends it. The live step reads `no_copy_id`, and the summary names the substitution.

- An edited or moved occurrence of a series that is over the recurrence budget: live cannot read the series, keeps the copies of its plain occurrences, and deletes the copy of the edited one. The kit is given the same events, so it plans the same delete. The label is `same`, and both engines fail the check `unsafe_delete`. This is a fault in the live engine, not in the comparison.

## What this cannot prove

- Reading and writing. The kit's own listing, parsing, time zones, recurrence, retries and conditional writes are never used. The summary says so in `dry_run.*_tested`.
- Anything both engines share: the content hash, the matching of copies to mappings and the stored rows. An error there reads as agreement. The kit also knows each copy by its mapping id, so its own guard against two mappings that claim one copy cannot fire here. The check `unsafe_delete` covers that case. The safety checks are computed apart from both planners to narrow this.
- How the kit behaves over time. Every comparison starts from the state the live engine left.
- Large destinations. Runs over the row limit are skipped, so count statuses before drawing a conclusion.

It is not free either. It shares the worker's process, memory and event loop, and works about 5% of one core at most.

## Before the kit may write

- The provider adapters: description length cap, meeting links and conferences, reminders, private copies, `TRANSP:OPAQUE`, Graph permanent deletion, UTC output, category case, installation stamp, `If-Match`, offsetless times, renamed CalDAV objects, create keys (the CalDAV writer may refuse the planner's), the recurrence field, `writeAccessDenied`, ICS parser gaps and the collection time zone.
- Google reading: working locations, birthdays and unknown event types are read differently from the live engine, and so are 403 reasons, Windows zone names with an offset, and all-day events away from midnight UTC.
- The planner gaps in RECON-I90.

## Open questions for a person

1. Should a copy edited at the destination be restored, as today, or left alone and reported?
2. Who can set a Redis key in production? If nobody can do it quickly, the off switch is a redeploy.
3. The dry run drops work when the worker uses more than 700 MB. That number is a guess, because the memory of production workers was not checked.
4. Should an event marked as working elsewhere reach a Google calendar?

Start at a rate near `0.01` and compare the live `duration_ms` of sampled and unsampled calendars before raising it.
