import { expect, it, vi } from "vitest";
import type { DestinationRunRecorder } from "../src/destination-run-recorder";
import type { syncDestinationsForUser } from "../src/sync-user";

interface RealSyncModule {
  readonly syncDestinationsForUser: typeof syncDestinationsForUser;
}

const recorderCalls: string[] = [];

const recorder: DestinationRunRecorder = {
  begin: () => {
    recorderCalls.push("begin");
    return {
      finished: () => recorderCalls.push("finished"),
      read: () => recorderCalls.push("read"),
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

await import("./destination-failure-reported-when-lease-lost.test");

it("ran the whole suite with a recorder attached", () => {
  const begun = recorderCalls.filter((call) => call === "begin").length;
  const released = recorderCalls.filter((call) => call === "released").length;

  expect(begun).toBeGreaterThan(0);
  expect(released).toBe(begun);
});
