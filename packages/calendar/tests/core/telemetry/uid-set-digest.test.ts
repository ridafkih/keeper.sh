import { describe, expect, it } from "vitest";
import { createTelemetryIdentifiers } from "../../../src/core/telemetry/identifier-hasher";
import {
  UID_HASH_SAMPLE_SIZE,
  createUidSetDigest,
  estimateUidSetSimilarity,
  sampleUidHashes,
} from "../../../src/core/telemetry/uid-set-digest";

const hash = createTelemetryIdentifiers("test-telemetry-secret-with-enough-length").forUser("user-1");

const uids = (prefix: string, from: number, to: number): string[] =>
  Array.from({ length: to - from }, (_value, index) => hash(`${prefix}-${String(from + index)}@example.com`));

const ESTIMATE_TOLERANCE = 0.2;

describe("uid set digest", () => {
  it("estimates the overlap between two calendars of one user", () => {
    const work = uids("event", 0, 300);
    const personal = uids("event", 150, 450);
    const trueJaccard = 150 / 450;

    const estimate = estimateUidSetSimilarity(createUidSetDigest(work), createUidSetDigest(personal));

    expect(Math.abs(estimate - trueJaccard)).toBeLessThan(ESTIMATE_TOLERANCE);
  });

  it("reads identical sets as identical and disjoint sets as nearly disjoint", () => {
    const calendar = uids("event", 0, 200);
    const other = uids("other", 0, 200);

    expect(estimateUidSetSimilarity(createUidSetDigest(calendar), createUidSetDigest(calendar.toReversed())))
      .toBe(1);
    expect(estimateUidSetSimilarity(createUidSetDigest(calendar), createUidSetDigest(other)))
      .toBeLessThan(ESTIMATE_TOLERANCE);
  });

  it("stays the same compact size whatever the set size", () => {
    expect(createUidSetDigest(uids("event", 0, 5)).length)
      .toBe(createUidSetDigest(uids("event", 0, 5000)).length);
  });

  it("samples the smallest hashes so samples of overlapping calendars overlap too", () => {
    const work = uids("event", 0, 300);
    const personal = uids("event", 0, 400);

    const workSample = sampleUidHashes(work);
    const personalSample = sampleUidHashes(personal);

    expect(workSample).toHaveLength(UID_HASH_SAMPLE_SIZE);
    expect(personalSample.filter((uidHash) => workSample.includes(uidHash)).length).toBeGreaterThan(0);
  });
});
