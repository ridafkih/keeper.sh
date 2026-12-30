import type { DestinationCoverage } from "@keeper.sh/sync-reconcile";
import { describe, expect, test } from "vitest";
import type { DestinationSyncInput, ShadowOptions } from "../../src/index";
import { cataloged, firstOf, runShadow } from "../support/scenario";
import {
  destinationPartial,
  destinationSnapshot,
  mirrorRow,
  ownMirrorEvent,
  shadowOptions,
  slotIdentity,
  storedSourceEvent,
  syncInput,
} from "../support/fixtures";

const identity = slotIdentity("evt-one", "2026-03-10T09:00:00.000Z", "2026-03-10T10:00:00.000Z");
const fresh = slotIdentity("evt-new", "2026-03-10T09:00:00.000Z", "2026-03-10T10:00:00.000Z");

const explaining = (): ShadowOptions => ({ ...shadowOptions(), explainWrites: true });

const missingCopy = (destinationRead: DestinationCoverage | null): DestinationSyncInput => {
  const input = syncInput({
    storedSourceEvents: [storedSourceEvent({ identity })],
    mirrors: [mirrorRow({ identity })],
    destinationListing: destinationSnapshot(),
  });
  if (!destinationRead) {
    return input;
  }
  return { ...input, destinationRead };
};

const targetedAt = (ids: readonly string[]): DestinationSyncInput => ({
  ...missingCopy({ kind: "namedMirrors", ids: new Set(ids) }),
  destinationListing: destinationPartial(),
});

describe("what the destination read speaks for", () => {
  test("SHADOW-I49: a copy missing from a full read is recreated and names the lost copy", () => {
    const catalog = cataloged(runShadow(missingCopy({ kind: "wholeWindow" }), explaining()));

    expect(firstOf(catalog.creations).explanation).toEqual({
      cause: "mirrorMissing",
      sourceId: { kind: "remoteEventId", value: "evt-one" },
      mirrorId: { kind: "remoteEventId", value: "mirror-evt-one" },
    });
  });

  test("SHADOW-I49: a targeted read speaks only for the copies it named", () => {
    const covered = cataloged(runShadow(targetedAt(["mirror-evt-one"]), explaining()));
    const uncovered = cataloged(runShadow(targetedAt(["mirror-evt-other"]), explaining()));

    expect(covered.creations.length).toBe(1);
    expect(uncovered.creations).toEqual([]);
  });

  test("SHADOW-I49: an input that does not say what was read plans nothing for a missing copy", () => {
    expect(cataloged(runShadow(missingCopy(null))).creations).toEqual([]);
  });
});

describe("why each write was planned", () => {
  const changedInput = (): DestinationSyncInput =>
    syncInput({
      storedSourceEvents: [
        storedSourceEvent({ identity, fingerprint: "fp-changed", revision: 2 }),
        storedSourceEvent({ identity: fresh }),
      ],
      mirrors: [mirrorRow({ identity })],
      destinationListing: destinationSnapshot({
        events: [ownMirrorEvent({ id: "mirror-evt-one", uid: "evt-one" })],
      }),
    });

  test("SHADOW-I52: creations and updates carry the cause, the source event and the copy", () => {
    const catalog = cataloged(runShadow(changedInput(), explaining()));

    expect(firstOf(catalog.creations).explanation?.cause).toBe("sourceIsNew");
    expect(firstOf(catalog.updates).explanation?.cause).toBe("sourceChanged");
    expect(firstOf(catalog.updates).explanation?.mirrorId?.value).toBe("mirror-evt-one");
  });

  test("SHADOW-I52: a run that did not ask for explanations gains no field", () => {
    const catalog = cataloged(runShadow(changedInput()));

    expect(firstOf(catalog.creations)).not.toHaveProperty("explanation");
    expect(firstOf(catalog.updates)).not.toHaveProperty("explanation");
  });
});
