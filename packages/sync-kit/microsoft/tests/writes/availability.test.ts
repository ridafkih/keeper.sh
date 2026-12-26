import type { Availability } from "@keeper.sh/sync-protocol";
import { availabilityKinds } from "@keeper.sh/sync-protocol";
import type { FreeBusyStatus } from "@microsoft/microsoft-graph-types";
import { describe, expect, test } from "vitest";
import { listingOf, outcomeOf } from "../support/expect";
import { createHarness, marchWindow, operationContext, scopeOver } from "../support/harness";
import { createIntent, timedContent } from "../support/intents";
import { foreignEvent, seedOf, timedItem } from "../support/items";

const normalizedAs = (harness: ReturnType<typeof createHarness>, availability: Availability) => {
  const normalized = harness.provider.normalize({ ...timedContent(), availability });
  if (!normalized.ok) {
    throw new Error(`normalizing "${availability}" refused it`);
  }
  return normalized.value;
};

const listedAvailabilities = async (
  harness: ReturnType<typeof createHarness>,
): Promise<readonly Availability[]> => {
  const listing = listingOf(
    await harness.provider.listChanges(
      { scope: scopeOver(marchWindow), resume: null },
      operationContext(harness.environment, { deadlineMs: 5000 }),
    ),
  );
  return (listing.events ?? []).map((event) => event.content.availability);
};

const itemShownAs = (showAs: FreeBusyStatus | null) => ({
  ...timedItem({
    id: "id-shown",
    start: "2026-03-14T09:00:00.0000000",
    end: "2026-03-14T10:00:00.0000000",
  }),
  showAs,
});

describe("Outlook names all four availabilities itself, so none is folded", () => {
  test.each(availabilityKinds)("%s is written, echoed and read back unchanged", async (availability) => {
    const harness = createHarness();
    harness.fake.seedFromProvider(seedOf([]));

    const created = outcomeOf(
      await harness.provider.write(
        createIntent(
          `idempotency-${availability}`,
          normalizedAs(harness, availability),
          "microsoft-tests",
        ),
        operationContext(harness.environment, { deadlineMs: 5000 }),
      ),
    );

    if (created.kind !== "created") {
      throw new Error(`a create answered "${created.kind}"`);
    }
    expect(created.echo.kind).toBe("matched");
    expect(await listedAvailabilities(harness)).toEqual([availability]);
  });

  test.each([
    ["free", "free"],
    ["busy", "busy"],
    ["oof", "oof"],
    ["workingElsewhere", "workingElsewhere"],
    ["tentative", "busy"],
    ["unknown", "busy"],
    [null, "busy"],
  ] as const)("showAs %s reads as %s", async (showAs, availability) => {
    const harness = createHarness();
    harness.fake.seedFromProvider(seedOf([]));
    harness.fake.putItems([itemShownAs(showAs)]);

    expect(await listedAvailabilities(harness)).toEqual([availability]);
  });

  test.each(availabilityKinds)("a seeded %s event keeps its availability", async (availability) => {
    const harness = createHarness();
    const seeded = foreignEvent({
      uid: "seeded",
      start: "2026-03-14T09:00:00.000Z",
      end: "2026-03-14T10:00:00.000Z",
    });
    harness.fake.seedFromProvider(
      seedOf([{ ...seeded, content: { ...seeded.content, availability } }]),
    );

    expect(await listedAvailabilities(harness)).toEqual([availability]);
  });

  test("each availability has its own fingerprint", () => {
    const harness = createHarness();
    const fingerprints = availabilityKinds.map(
      (availability) => normalizedAs(harness, availability).fingerprint.value,
    );

    expect(new Set(fingerprints).size).toBe(availabilityKinds.length);
  });
});
