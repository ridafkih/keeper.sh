import type { DeleteResult, PushResult } from "@keeper.sh/calendar";
import { describe, expect, it } from "vitest";
import { liveEndStates, liveStepNames } from "../../../src/dry-run/record/vocabulary";
import type { Scenario } from "./record-fixture";
import {
  captureLiveRun,
  copyOf,
  eventOf,
  mappingOf,
  recordOf,
  recordScenario,
  rowsOf,
} from "./record-fixture";

const original = eventOf(1);
const mapping = mappingOf(original, 1);
const edited = { ...original, summary: "edited" };
const editedRun: Scenario = {
  events: [edited],
  mappings: [mapping],
  remotes: [copyOf(mapping)],
};
const removedRun: Scenario = { mappings: [mapping], remotes: [copyOf(mapping)] };
const newRun: Scenario = { events: [original] };

const pushing = (result: PushResult) => (items: readonly unknown[]): Promise<PushResult[]> =>
  Promise.resolve(items.map(() => result));
const deleting = (result: DeleteResult) => (ids: readonly string[]): Promise<DeleteResult[]> =>
  Promise.resolve(ids.map(() => result));
const refusal = { error: "private words", reason: "quotaExceeded", statusCode: 403, success: false };
const refused = [false, 403, "quotaExceeded"] as const;
const accepted = [true, null, null] as const;
const flushFails = (): Promise<void> => Promise.reject(new Error("database is away"));
const rejects = (): Promise<never> => Promise.reject(new RangeError("private words"));

const cases: readonly (readonly [string, Scenario, readonly unknown[], string])[] = [
  ["nothing to do", { ...editedRun, events: [original] }, [], "unchanged"],
  ["an accepted update", editedRun, [["update", ...accepted], ["flush", ...accepted]], "done"],
  [
    "an update that fell back to delete and add",
    { ...editedRun, provider: { updateEvents: pushing(refusal) } },
    [["update", ...refused], ["delete", ...accepted], ["add", ...accepted], ["flush", ...accepted]],
    "done",
  ],
  [
    "a half-finished replacement",
    { ...editedRun, provider: { pushEvents: pushing(refusal), updateEvents: pushing(refusal) } },
    [["update", ...refused], ["delete", ...accepted], ["add", ...refused]],
    "no_copy",
  ],
  [
    "a replacement whose delete was refused",
    { ...editedRun, provider: { deleteEvents: deleting(refusal), updateEvents: pushing(refusal) } },
    [["update", ...refused], ["delete", ...refused]],
    "old_copy_kept",
  ],
  [
    "a replacement whose new copy was undone",
    { ...editedRun, flush: flushFails, provider: { updateEvents: pushing(refusal) } },
    [["update", ...refused], ["delete", ...accepted], ["add", ...accepted], ["undo", ...accepted]],
    "no_copy",
  ],
  ["an update that was not recorded", { ...editedRun, flush: flushFails }, [["update", ...accepted]], "unknown"],
  ["an accepted create", newRun, [["add", ...accepted], ["flush", ...accepted]], "done"],
  ["a refused create", { ...newRun, provider: { pushEvents: pushing(refusal) } }, [["add", ...refused]], "unchanged"],
  [
    "an unrecorded create that was undone",
    { ...newRun, flush: flushFails },
    [["add", ...accepted], ["undo", ...accepted]],
    "unchanged",
  ],
  [
    "an unrecorded create that could not be undone",
    { ...newRun, flush: flushFails, provider: { deleteEvents: deleting(refusal) } },
    [["add", ...accepted], ["undo", ...refused]],
    "duplicate_possible",
  ],
  [
    "a create the provider reported without an id",
    { ...newRun, provider: { pushEvents: pushing({ success: true }) } },
    [["add", true, null, "no_copy_id"]],
    "unknown",
  ],
  [
    "a rejected create call",
    { ...newRun, provider: { pushEvents: rejects } },
    [["add", false, null, "RangeError"]],
    "unknown",
  ],
  ["an accepted delete", removedRun, [["delete", ...accepted], ["flush", ...accepted]], "done"],
  [
    "a refused delete",
    { ...removedRun, provider: { deleteEvents: deleting(refusal) } },
    [["delete", ...refused]],
    "old_copy_kept",
  ],
  [
    "a delete refused for a reason that is not on the list",
    {
      ...removedRun,
      provider: {
        deleteEvents: deleting({ ...refusal, errorType: "CalDAVHttpError", reason: "exception" }),
      },
    },
    [["delete", false, 403, "CalDAVHttpError"]],
    "old_copy_kept",
  ],
  [
    "a delete refused for an unlisted reason of an unnamed class",
    { ...removedRun, provider: { deleteEvents: deleting({ ...refusal, reason: "private words" }) } },
    [["delete", false, 403, "unlisted"]],
    "old_copy_kept",
  ],
  [
    "a delete of a copy that the read did not find",
    { mappings: [mapping] },
    [["delete", ...accepted], ["flush", ...accepted]],
    "not_seen",
  ],
];

describe("what became of each live operation", () => {
  it.each(cases)("follows %s", async (_name, scenario, steps, endState) => {
    const [row] = rowsOf(await recordScenario(scenario));
    expect(row?.ls ?? []).toEqual(steps);
    expect(row?.lf).toBe(endState);
  });

  it("says not attempted for what a cut-short run never sent", async () => {
    const events = Array.from({ length: 60 }, (_unused, index) => eventOf(index + 1));
    const rows = rowsOf(await recordScenario({ currentChecks: 1, events }));
    expect(rows.filter(({ lf }) => lf === "done")).toHaveLength(50);
    const unsent = rows.filter(({ lf }) => lf === "not_attempted");
    expect(unsent).toHaveLength(10);
    expect(unsent.every(({ lp, ls }) => lp === "create" && !ls)).toBe(true);
  });

  it("says unknown when two rows could claim one delete", async () => {
    const other = mappingOf(eventOf(2), 2, { deleteIdentifier: mapping.deleteIdentifier });
    const rows = rowsOf(await recordScenario({ mappings: [mapping, other] }));
    expect(rows.map(({ lf }) => lf)).toEqual(["unknown", "unknown"]);
  });

  it("reads the calls in the order they were made", async () => {
    const capture = await captureLiveRun({
      ...editedRun,
      provider: { updateEvents: pushing(refusal) },
    });
    const shuffled = { ...capture, writes: capture.writes.toReversed() };
    expect(rowsOf(recordOf(shuffled))).toEqual(rowsOf(recordOf(capture)));
  });

  it("has a case for every step and end state", () => {
    const steps = cases.flatMap((scenario) => scenario[2].map((step) => (step as unknown[])[0]));
    expect(new Set(steps)).toEqual(new Set(liveStepNames));
    const ends = [...cases.map((scenario) => scenario[3]), "not_attempted"];
    expect(new Set(ends)).toEqual(new Set(liveEndStates));
  });
});

describe("a row that live touched very often", () => {
  it("logs a bounded number of steps, says how many it left out, and keeps the end state", async () => {
    const mappings = Array.from({ length: 60 }, (_unused, index) =>
      mappingOf(eventOf(index + 1), index + 1, {
        deleteIdentifier: "one-shared-copy",
        destinationEventUid: "one-shared-uid",
      }));
    const [first] = mappings;
    if (!first) {
      throw new Error("no mapping was made");
    }
    const [row] = rowsOf(await recordScenario({ mappings, remotes: [copyOf(first)] }));
    const steps = row?.ls as readonly unknown[];

    expect(steps).toHaveLength(24);
    expect(Number(row?.lx)).toBeGreaterThan(0);
    expect(Buffer.byteLength(JSON.stringify(row))).toBeLessThan(4096);
  });

  it("leaves the count away when every step fits", async () => {
    const [row] = rowsOf(await recordScenario(removedRun));
    expect(row).not.toHaveProperty("lx");
  });
});
