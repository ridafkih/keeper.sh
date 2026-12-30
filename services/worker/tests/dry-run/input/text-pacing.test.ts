import type { EventMapping, MaterializedSyncableEvent } from "@keeper.sh/calendar";
import { describe, expect, it } from "vitest";
import { TEXT_PER_STEP } from "../../../src/dry-run/event-text";
import { mapRunCapture } from "../../../src/dry-run/input";
import { dryRunEngine } from "../../../src/dry-run/runtime/engine";
import { AS_OF, createWorld, drain, HOUR_MS, stableId } from "../support/destination-world";
import { aCopyOf, aMappingOf, anEvent, captureOf, drained } from "./run-fixture";

const OCCURRENCES = 40;
const longText = "x".repeat(TEXT_PER_STEP);

const occurrencesHolding = (description: string): MaterializedSyncableEvent[] =>
  Array.from({ length: OCCURRENCES }, (_unused, index) =>
    anEvent(`occurrence-${index}`, {
      description,
      endTime: new Date(Date.UTC(2026, 6, 1, 10 + index)),
      eventStateId: "series",
      startTime: new Date(Date.UTC(2026, 6, 1, 9 + index)),
    }));

const stepsToMap = (description: string, changes: Partial<EventMapping>): number => {
  const events = occurrencesHolding(description);
  const mappings = events.map((event) => aMappingOf(event, changes));
  const remotes = mappings.map((mapping, index) =>
    aCopyOf(mapping, events[index] ?? anEvent("missing")));
  return drained(mapRunCapture(captureOf({ events, mappings, remotes }), AS_OF)).yields;
};

const stepsToRecord = async (description: string): Promise<number> => {
  const world = createWorld();
  for (let index = 0; index < OCCURRENCES; index += 1) {
    const startTime = new Date(Date.UTC(2026, 6, 1, 9 + index));
    const { event } = world.addMirrored(`occurrence ${index}`, {
      description,
      endTime: new Date(startTime.getTime() + HOUR_MS),
      eventStateId: stableId("series"),
      startTime,
    });
    world.editEvent(event, { summary: "Renamed" });
  }
  const capture = await world.runLive();
  const outcome = drain(mapRunCapture(capture, AS_OF));
  if (outcome.kind !== "mapped") {
    throw new Error("the run was not mapped");
  }
  return drained(dryRunEngine.composeRunRecord({
    asOf: AS_OF,
    capture,
    fingerprinter: dryRunEngine.createFingerprinter("pacing-test-key"),
    kit: drain(dryRunEngine.planMappedRun(outcome.run)),
    mapped: outcome.run,
    timings: { longestSliceMs: 0, mapMs: 0, planMs: 0, queuedMs: 0 },
  })).yields;
};

describe("a series with a very long description", () => {
  it("rests after each long text it hashes for an event", () => {
    const stored = { remoteContentHash: "stored" };
    expect(stepsToMap(longText, stored) - stepsToMap("short", stored)).toBe(OCCURRENCES);
  });

  it("rests again for each long text it hashes for a copy", () => {
    expect(stepsToMap(longText, {}) - stepsToMap("short", {})).toBe(2 * OCCURRENCES);
  });

  it("rests while the live reasons are worked out", async () => {
    expect(await stepsToRecord(longText) - await stepsToRecord("short")).toBe(OCCURRENCES);
  });
});
