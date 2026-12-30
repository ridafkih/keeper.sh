import { describe, expect, test } from "vitest";
import { caldavCapabilities } from "../../../../../packages/sync-kit/caldav/src/capabilities";
import { googleCapabilities } from "../../../../../packages/sync-kit/google/src/capabilities";
import { microsoftCapabilities } from "../../../../../packages/sync-kit/microsoft/src/capabilities";
import { capabilitiesByFamily, providerFamilyOf } from "../../../src/dry-run/input/capabilities";
import { captureOf, mapped, outcomeOf } from "./run-fixture";

describe("provider families", () => {
  test("the local constants equal the adapters' own capabilities", () => {
    expect(capabilitiesByFamily).toEqual({
      caldav: caldavCapabilities,
      google: googleCapabilities,
      microsoft: microsoftCapabilities,
    });
  });

  test.each([
    ["google", "google"],
    ["outlook", "microsoft"],
    ["caldav", "caldav"],
    ["icloud", "caldav"],
    ["fastmail", "caldav"],
  ] as const)("%s plans as %s", (provider, family) => {
    const { input } = mapped({ provider });
    expect(input.destination.key.provider).toBe(family);
    expect(input.normalization.provider).toBe(family);
    expect(input.capabilities).toEqual(capabilitiesByFamily[family]);
  });

  test("a provider the kit does not know is unmappable", () => {
    expect(providerFamilyOf("ics")).toBeNull();
    expect(outcomeOf(captureOf({ provider: "ics" }))).toEqual({
      kind: "unmappable",
      reason: "unknown_provider",
    });
  });
});
