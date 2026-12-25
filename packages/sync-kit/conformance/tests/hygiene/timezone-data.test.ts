import { describe, expect, test } from "vitest";
import { packageRoot, readSource } from "../support/sources";

const vendoredTimezoneDirectory = new URL("../../docker/icu-timezone/", `file://${packageRoot}../`)
  .pathname;

const timezoneDirectoryNamedBy = (script: string): string | null => {
  const assignment = script.split(" ").find((word) => word.startsWith("ICU_TIMEZONE_FILES_DIR="));
  if (!assignment) {
    return null;
  }
  const directory = assignment.slice("ICU_TIMEZONE_FILES_DIR=".length);
  return new URL(`${directory}/`, `file://${packageRoot}`).pathname;
};

const offsetIn = (timeZone: string, at: string): string | null => {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    timeZoneName: "longOffset",
  }).formatToParts(new Date(at));
  return parts.find((part) => part.type === "timeZoneName")?.value ?? null;
};

describe("the suite judges zones by the timezone data production ships", () => {
  test("the test script points at the vendored timezone data", async () => {
    const manifest = JSON.parse(await readSource("package.json"));

    expect(timezoneDirectoryNamedBy(manifest.scripts.test)).toBe(vendoredTimezoneDirectory);
  });

  test("the vendored timezone data is present where the script points", async () => {
    expect(await Bun.file(`${vendoredTimezoneDirectory}zoneinfo64.res`).exists()).toBe(true);
  });

  test.each([
    ["America/Edmonton", "GMT-06:00"],
    ["America/Vancouver", "GMT-07:00"],
  ])("%s keeps its summer offset through December 2026", (timeZone, offset) => {
    expect(offsetIn(timeZone, "2026-12-15T18:00:00.000Z")).toBe(offset);
  });
});
