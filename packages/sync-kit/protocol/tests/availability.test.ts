import { describe, expect, test } from "vitest";
import { availabilityKinds } from "../src/index";

describe("availability names every state a stored event can hold", () => {
  test.each(["busy", "free", "oof", "workingElsewhere"])("%s is a known availability", (stored) => {
    expect(availabilityKinds).toContain(stored);
  });

  test("no other availability is known", () => {
    expect(availabilityKinds).toHaveLength(4);
  });
});
