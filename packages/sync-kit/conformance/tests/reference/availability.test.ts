import { availabilityKinds } from "@keeper.sh/sync-protocol";
import type { EditableContent } from "@keeper.sh/sync-protocol";
import { describe, expect, test } from "vitest";
import { normalizeForReference } from "../../src/reference/normalize";
import { occurrence, timedAt } from "../support/protocol";

const meeting = occurrence(
  "Planning",
  timedAt("2026-03-02T09:00:00.000Z", "2026-03-02T10:00:00.000Z"),
);

const normalizedAs = (availability: EditableContent["availability"]) => {
  const outcome = normalizeForReference({ ...meeting, availability }, (input) => input);
  if (!outcome.ok) {
    throw new Error(`availability ${availability} was refused`);
  }
  return outcome.value;
};

describe("the reference provider keeps every availability a stored event can hold", () => {
  test.each(["busy", "free", "oof", "workingElsewhere"] as const)(
    "%s survives normalisation unchanged",
    (availability) => {
      expect(normalizedAs(availability).content.availability).toBe(availability);
    },
  );

  test("each availability has a fingerprint of its own", () => {
    const fingerprints = availabilityKinds.map((kind) => normalizedAs(kind).fingerprint.value);

    expect(new Set(fingerprints).size).toBe(4);
  });
});
