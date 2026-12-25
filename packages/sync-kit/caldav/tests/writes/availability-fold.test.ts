import type { Availability, EditableContent, NormalizedContent } from "@keeper.sh/sync-protocol";
import { describe, expect, test } from "vitest";
import { listingOf, outcomeOf } from "../support/expect";
import type { Harness } from "../support/harness";
import { createHarness, decadeWindow, operationContext, scopeOver } from "../support/harness";
import { createIntent, timedContent, updateIntent } from "../support/intents";

const contentShownAs = (availability: Availability): EditableContent => ({
  ...timedContent(),
  availability,
});

const normalisedBy = (
  harness: Harness,
  availability: Availability,
): NormalizedContent<"caldav"> => {
  const normalized = harness.provider.normalize(contentShownAs(availability));
  if (!normalized.ok) {
    throw new Error(`"${availability}" refused normalisation as "${normalized.failure.kind}"`);
  }
  return normalized.value;
};

const foldedAvailabilities = [
  ["busy", "busy"],
  ["free", "free"],
  ["oof", "busy"],
  ["workingElsewhere", "busy"],
] as const satisfies readonly (readonly [Availability, Availability])[];

describe("a calendar object can only say busy or free", () => {
  test.each(foldedAvailabilities)("%s is normalised to %s", (declared, stored) => {
    const harness = createHarness();

    const normalized = normalisedBy(harness, declared);

    expect(normalized.content.availability).toBe(stored);
    expect(normalized.fingerprint).toEqual(normalisedBy(harness, stored).fingerprint);
  });

  test("busy and free keep different fingerprints", () => {
    const harness = createHarness();

    expect(normalisedBy(harness, "busy").fingerprint).not.toEqual(
      normalisedBy(harness, "free").fingerprint,
    );
  });

  test.each(foldedAvailabilities)(
    "a copy of a %s event reads back as %s and is not written again",
    async (declared, stored) => {
      const harness = createHarness();
      const context = operationContext(harness.environment, { deadlineMs: 2000 });
      const normalized = normalisedBy(harness, declared);

      const created = outcomeOf(
        await harness.provider.write(
          createIntent("availability", normalized, "caldav-tests"),
          context,
        ),
      );
      if (created.kind !== "created") {
        throw new Error(`the create ended as "${created.kind}"`);
      }
      const listing = listingOf(
        await harness.provider.listChanges(
          { scope: scopeOver(decadeWindow), resume: null },
          context,
        ),
      );
      const rewritten = outcomeOf(
        await harness.provider.write(
          updateIntent(created.remote.id.value, normalized, created.version),
          context,
        ),
      );

      const [readBack] = listing.events ?? [];
      expect(readBack?.content.availability).toBe(stored);
      expect(readBack?.fingerprint).toEqual(normalized.fingerprint);
      expect(rewritten.kind).toBe("unchanged");
      expect(harness.fake.requestsOf("PUT").length).toBe(1);
    },
    30_000,
  );
});
