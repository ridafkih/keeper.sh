import { describe, expect, it } from "vitest";
import { resolveSyncedEventWriteError } from "../../src/mutations/synced-event-write";

const writable = {
  sourceEventUid: "abc123@google.com",
};

describe("resolveSyncedEventWriteError", () => {
  it("allows an event from a connected calendar", () => {
    expect(resolveSyncedEventWriteError(writable)).toBeNull();
  });

  it("refuses an event without a source UID", () => {
    expect(resolveSyncedEventWriteError({ ...writable, sourceEventUid: null })).toMatch(/no source UID/);
  });

  it("refuses a copy Keeper.sh pushed into the calendar", () => {
    expect(
      resolveSyncedEventWriteError({ ...writable, sourceEventUid: "0f3c9a@keeper.sh" }),
    ).toMatch(/copy kept in sync by Keeper\.sh/);
  });
});
