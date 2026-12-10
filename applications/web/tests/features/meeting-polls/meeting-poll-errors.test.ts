import { describe, expect, it } from "vitest";
import { describeMeetingPollError } from "../../../src/features/meeting-polls/meeting-poll-errors";
import { HttpError } from "../../../src/lib/fetcher";

describe("describeMeetingPollError", () => {
  it("explains why a calendar link could not be read", () => {
    const error = new HttpError(400, "/api/meeting-polls/poll/participants", {
      error: "Not found",
      reason: "auth-required",
    });

    expect(describeMeetingPollError(error)).toContain("needs a login");
  });

  it("passes on the server's own message", () => {
    const error = new HttpError(400, "/api/meeting-polls", { error: "The last day is before the first day" });

    expect(describeMeetingPollError(error)).toBe("The last day is before the first day");
  });

  it("falls back to a plain retry message", () => {
    expect(describeMeetingPollError(new Error("offline"))).toBe("Something went wrong. Try again.");
  });
});
