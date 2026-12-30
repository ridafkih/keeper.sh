import type { Availability, EditableContent } from "@keeper.sh/sync-protocol";
import { describe, expect, test } from "vitest";
import { normalizeForGoogle } from "../../src/write/normalize";
import { patchBodyOf, serializeEvent } from "../../src/write/serialize";
import { listingOf, outcomeOf } from "../support/expect";
import { createHarness, marchWindow, operationContext, scopeOver } from "../support/harness";
import { createIntent, timedContent } from "../support/intents";

const contentWith = (availability: Availability): EditableContent => ({
  ...timedContent(),
  availability,
});

const normalizedWith = (availability: Availability) => {
  const shaped = normalizeForGoogle(
    contentWith(availability),
    createHarness().environment.hash,
  );
  if (!shaped.ok) {
    throw new Error(`content marked ${availability} was refused`);
  }
  return shaped.value;
};

describe("Google holds two availabilities, so the other two block time as busy", () => {
  test.each(["oof", "workingElsewhere"] as const)("%s is shaped into busy", (availability) => {
    expect(normalizedWith(availability).content.availability).toBe("busy");
    expect(normalizedWith(availability).fingerprint).toEqual(normalizedWith("busy").fingerprint);
  });

  test.each(["busy", "free"] as const)("%s is kept as it is", (availability) => {
    expect(normalizedWith(availability).content.availability).toBe(availability);
  });

  test("free and busy keep distinct fingerprints", () => {
    expect(normalizedWith("free").fingerprint).not.toEqual(normalizedWith("busy").fingerprint);
  });

  test.each([
    ["busy", "opaque"],
    ["free", "transparent"],
    ["oof", "opaque"],
    ["workingElsewhere", "opaque"],
  ] as const)("%s is sent as %s on create and on update", (availability, transparency) => {
    const shaped = normalizedWith(availability);

    expect(serializeEvent(shaped, null).transparency).toBe(transparency);
    expect(patchBodyOf(shaped).transparency).toBe(transparency);
  });

  test.each(["oof", "workingElsewhere"] as const)(
    "a copy written as %s echoes and reads back without a difference",
    async (availability) => {
      const harness = createHarness();
      const shaped = normalizedWith(availability);
      const written = outcomeOf(
        await harness.provider.write(
          createIntent(
            "mirror-availability",
            { ...shaped, content: contentWith(availability) },
            harness.environment.installation.value,
          ),
          operationContext(harness.environment),
        ),
      );
      const listing = listingOf(
        await harness.provider.listChanges(
          { scope: scopeOver(marchWindow), resume: null },
          operationContext(harness.environment),
        ),
      );

      expect(written).toMatchObject({ kind: "created", echo: { kind: "matched" } });
      expect(listing.events?.at(0)?.content.availability).toBe("busy");
      expect(listing.events?.at(0)?.fingerprint).toEqual(shaped.fingerprint);
    },
  );
});
