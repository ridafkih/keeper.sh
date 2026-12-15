import { describe, expect, it, vi } from "vitest";
import { createSourceVersionTracking } from "../../src/utils/source-version-tracking";

const createStore = () => ({
  read: vi.fn(() => Promise.resolve(null)),
  write: vi.fn(() => Promise.resolve()),
});

const fetchResult = (sourceVersion?: string) => ({
  events: [],
  ...sourceVersion && { sourceVersion },
});

describe("createSourceVersionTracking", () => {
  it.each(["in-sync", "success"])("records the fetched version after a %s ingest", async (outcome) => {
    const store = createStore();
    const tracking = createSourceVersionTracking(store);

    tracking.observeFetch(fetchResult("v1"));
    tracking.observeIngestEvent({ outcome });
    await tracking.recordCommittedVersion();

    expect(store.write).toHaveBeenCalledWith("v1");
  });

  it.each(["superseded", "error", "full-sync-required", "unchanged"])(
    "records nothing after a %s ingest",
    async (outcome) => {
      const store = createStore();
      const tracking = createSourceVersionTracking(store);

      tracking.observeFetch(fetchResult("v1"));
      tracking.observeIngestEvent({ outcome });
      await tracking.recordCommittedVersion();

      expect(store.write).not.toHaveBeenCalled();
    },
  );

  it("records nothing when the fetch carried no version", async () => {
    const store = createStore();
    const tracking = createSourceVersionTracking(store);

    tracking.observeFetch(fetchResult());
    tracking.observeIngestEvent({ outcome: "success" });
    await tracking.recordCommittedVersion();

    expect(store.write).not.toHaveBeenCalled();
  });

  it("records nothing when the ingest never reported", async () => {
    const store = createStore();
    const tracking = createSourceVersionTracking(store);

    tracking.observeFetch(fetchResult("v1"));
    await tracking.recordCommittedVersion();

    expect(store.write).not.toHaveBeenCalled();
  });
});
