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

It also stays off without `ENCRYPTION_KEY`, and any value it cannot read means off. The sample is chosen from a hash of the calendar id, so it is stable and raising the rate only adds calendars.

**Off switch.** Setting the Redis key `sync-dry-run:off` to any value stops every worker within about 25 seconds. A switch that cannot be read counts as off. Unsetting `SYNC_DRY_RUN_ENABLED` needs a restart.

It also turns itself off until the next restart after three failures in a row, one slice of work of a second, or three slices over 250 ms.

## What is logged

Join everything on `sync.run_id`. It is set on the live line of a sampled run only. Do not join on `operation.name`: the live line is `sync:calendar` when the engine reported a result and `push-sync` when it did not get that far.

| Line | Count | Holds |
|---|---|---|
| live line | one | what it always held, plus `sync.run_id` |
| `sync-dry-run.part` | zero or more | `dry_run.rows`, one JSON string per event or copy: both plans, both reasons, the live steps, evidence, safety checks and a label |
| `sync-dry-run.summary` | one, last | status, windows, reads, sources, totals of both engines, labels, checks, digests, cost |
| `sync-dry-run.state` | one per change | on, off or tripped, with the reason |

How to read a summary:

- Trust a comparison only when `dry_run.status` is `compared`, `dry_run.complete` and `dry_run.sum_ok` are true, and both `dry_run.*_plan_unaccounted` counts are 0.
- `dry_run.zero_counts_omitted` is always true: a missing count under `checks`, `kit`, `labels` or `left_out` is zero. A log store may limit the number of fields on a line, and these counts are mostly zero.
- `dry_run.sources_logged` can be lower than `dry_run.sources_total`. The list stops at 100 sources or 6 KB.
- `dry_run.sources` ages carry two answers, `would_be_stale` (14 days, OAuth sources) and `would_be_stale_if_polled` (2 days). The capture does not know how a source is read, so the reader has to choose.
- `dry_run.kit_unresolved_unaccounted` counts what the kit reported as unresolved and no row could carry.
- `dry_run.compose_ms` and `dry_run.resident_mb` show what the dry run cost.
- A summary with another status has no rows and no provider name. Take the provider from the live line.
- A live line with a `sync.run_id` and no summary means that the process stopped, or that the dry run was switched off or tripped, before the run was compared.
- `expired` means the job never settled, was replaced because the same job began again, or stopped before its lock was released, for example when taking the lock threw.

Uids, delete ids and content are keyed hashes. Provider reasons and error classes pass only if they are plain tokens with fewer than six digits, otherwise they read `unlisted`.

## Differences to expect

These are not faults in the comparison.

- A copy edited at the destination: live restores it, the kit reports a conflict (`drift_only`, `drift_blocks_source_edit`).
- An occurrence that takes a new identity in the same slot and was edited at the same time, even in its title: live only stores the new hash and loses the edit, the kit writes it (`lost_edit`).
- An unchanged occurrence that takes a new identity, in a run that read only some copies and not this one: live writes the copy again, the kit does nothing (`live_only`).
- A copy that left the sync window while its event moved back in: live deletes it, the kit updates it (`different_action`).
- An event marked as working elsewhere, copied to Google: both plan a create, but live never sends it. The live step reads `no_copy_id`, and the summary names the substitution.

## What this cannot prove

- Reading and writing. The kit's own listing, parsing, time zones, recurrence, retries and conditional writes are never used. The summary says so in `dry_run.*_tested`.
- Anything both engines share: the content hash, the matching of copies to mappings and the stored rows. An error there reads as agreement. The safety checks are computed apart from both planners to narrow this.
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
