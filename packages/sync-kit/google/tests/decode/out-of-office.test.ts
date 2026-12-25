import { describe, expect, test } from "vitest";
import { normalizeForGoogle } from "../../src/write/normalize";
import { serializeEvent } from "../../src/write/serialize";
import { listingOf } from "../support/expect";
import { createHarness, marchWindow, operationContext, scopeOver } from "../support/harness";
import { timedItem } from "../support/items";

const readBack = async (eventType: string, transparency: string | null) => {
  const harness = createHarness();
  harness.fake.putItems([
    {
      ...timedItem({
        id: "away",
        start: "2026-03-20T09:00:00.000Z",
        end: "2026-03-20T17:00:00.000Z",
        eventType,
      }),
      transparency,
    },
  ]);
  const listing = listingOf(
    await harness.provider.listChanges(
      { scope: scopeOver(marchWindow), resume: null },
      operationContext(harness.environment),
    ),
  );
  const event = listing.events?.at(0);
  if (!event) {
    throw new Error(`the ${eventType} event was not listed`);
  }
  return { event, hash: harness.environment.hash };
};

describe("time off read from Google keeps blocking time", () => {
  test.each([
    ["outOfOffice", null, "oof"],
    ["outOfOffice", "opaque", "oof"],
    ["outOfOffice", "transparent", "free"],
    ["birthday", null, "free"],
    ["birthday", "opaque", "busy"],
    ["focusTime", "opaque", "busy"],
    ["default", "transparent", "free"],
  ] as const)("%s with transparency %s is read as %s", async (eventType, transparency, expected) => {
    const { event } = await readBack(eventType, transparency);

    expect(event.content.availability).toBe(expected);
  });

  test("time off without a transparency is copied to Google as blocking time", async () => {
    const { event, hash } = await readBack("outOfOffice", null);
    const shaped = normalizeForGoogle(event.content, hash);
    if (!shaped.ok) {
      throw new Error("time off was refused");
    }

    expect(serializeEvent(shaped.value, null).transparency).toBe("opaque");
  });
});
