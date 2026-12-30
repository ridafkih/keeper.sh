import type { DryRunWork, LogFields, RunCapture } from "../contract";
import { visitPaced } from "./pace";
import { encodedBytes, joinKey } from "./safe-values";

const RECORD_SCHEMA = 1;
const MAX_ROW_BYTES_PER_PART = 12 * 1024;
const SEPARATOR_BYTES = 1;

const composeParts = function* composeParts(
  capture: Pick<RunCapture, "calendarId" | "runId" | "userId">,
  encodedRows: readonly string[],
): DryRunWork<readonly LogFields[]> {
  const groups: string[][] = [];
  let occupied = Number.POSITIVE_INFINITY;
  yield* visitPaced(encodedRows, (row) => {
    const size = encodedBytes(row) + SEPARATOR_BYTES;
    if (occupied + size > MAX_ROW_BYTES_PER_PART) {
      groups.push([]);
      occupied = 0;
    }
    groups.at(-1)?.push(row);
    occupied += size;
  });
  return groups.map((rows, position) => ({
    "calendar.id": joinKey(capture.calendarId),
    "dry_run.part": position + 1,
    "dry_run.parts_total": groups.length,
    "dry_run.rows": rows,
    "dry_run.schema": RECORD_SCHEMA,
    "operation.name": "sync-dry-run.part",
    "operation.type": "internal",
    "sync.run_id": joinKey(capture.runId),
    "user.id": joinKey(capture.userId),
  }));
};

export { MAX_ROW_BYTES_PER_PART, RECORD_SCHEMA, composeParts };
