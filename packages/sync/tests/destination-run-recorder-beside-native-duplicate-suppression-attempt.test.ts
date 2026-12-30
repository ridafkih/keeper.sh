import { expect, it, vi } from "vitest";
import type {
  DestinationRunRecorder,
  SuppressedNativeDuplicate,
} from "../src/destination-run-recorder";
import type { syncDestinationsForUser } from "../src/sync-user";

interface RealSyncModule {
  readonly syncDestinationsForUser: typeof syncDestinationsForUser;
}

const recorderCalls: string[] = [];
const suppressions: {
  count: number;
  suppressed: readonly SuppressedNativeDuplicate[];
}[] = [];

const recorder: DestinationRunRecorder = {
  begin: () => {
    recorderCalls.push("begin");
    return {
      finished: () => recorderCalls.push("finished"),
      read: ({ suppressedNativeDuplicateCount, suppressedNativeDuplicates = [] }) => {
        recorderCalls.push("read");
        suppressions.push({
          count: suppressedNativeDuplicateCount,
          suppressed: suppressedNativeDuplicates,
        });
      },
      released: () => recorderCalls.push("released"),
      runId: "run-1",
      skipped: () => recorderCalls.push("skipped"),
      syncObserver: { decided: () => null, recorded: () => null, wrote: () => null },
    };
  },
};

vi.mock("../src/sync-user", async (importOriginal) => {
  const original = await importOriginal<RealSyncModule>();
  const syncWithRecorder: typeof original.syncDestinationsForUser = (userId, config, callbacks) =>
    original.syncDestinationsForUser(
      userId,
      { ...config, destinationRunRecorder: recorder },
      callbacks,
    );
  return { ...original, syncDestinationsForUser: syncWithRecorder };
});

await import("./native-duplicate-suppression-attempt.test");

it("ran the whole suite with a recorder attached", () => {
  const begun = recorderCalls.filter((call) => call === "begin").length;
  const released = recorderCalls.filter((call) => call === "released").length;

  expect(begun).toBeGreaterThan(0);
  expect(released).toBe(begun);
});

it("told the recorder which events a native copy kept back", () => {
  expect(suppressions.map(({ count }) => count)).toContain(1);
  expect(suppressions.map(({ count }) => count)).toContain(0);
  for (const { count, suppressed } of suppressions) {
    expect(suppressed).toHaveLength(count);
  }
  const all = suppressions.flatMap(({ suppressed }) => suppressed);
  expect(new Set(all.map(({ eventId }) => eventId))).toEqual(new Set(["source-state-1"]));
  expect(new Set(all.map(({ eventStateId }) => eventStateId))).toEqual(new Set(["source-state-1"]));
  expect(all.every(({ startTime }) => startTime instanceof Date)).toBe(true);
});
