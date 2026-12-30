import arkenv from "arkenv";
import { describe, expect, it, vi } from "vitest";
import {
  isCalendarSampled,
  readDryRunSettings,
  samplePositionOf,
} from "../../../src/dry-run/settings";

vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgres://localhost/unused";
  process.env.REDIS_URL ??= "redis://localhost";
});

const { schema } = await import("../../../src/env");
const { createDryRun } = await import("../../../src/dry-run");

const LISTED_ID = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";
const OTHER_LISTED_ID = "7c9e6679-7425-40de-944b-e07fc1f90ae7";

const ON = {
  ENCRYPTION_KEY: "key",
  SYNC_DRY_RUN_ENABLED: "true",
  SYNC_DRY_RUN_SAMPLE_RATE: "0.5",
};

describe("dry run settings", () => {
  it.each([
    ["nothing set", {}],
    ["no encryption key", { ...ON, ENCRYPTION_KEY: "" }],
    ["enabled blank", { ...ON, SYNC_DRY_RUN_ENABLED: "" }],
    ["enabled TRUE", { ...ON, SYNC_DRY_RUN_ENABLED: "TRUE" }],
    ["enabled 1", { ...ON, SYNC_DRY_RUN_ENABLED: "1" }],
    ["rate blank and no calendars", { ...ON, SYNC_DRY_RUN_SAMPLE_RATE: "" }],
    ["rate abc", { ...ON, SYNC_DRY_RUN_SAMPLE_RATE: "abc" }],
    ["rate -1", { ...ON, SYNC_DRY_RUN_SAMPLE_RATE: "-1" }],
    ["rate 2", { ...ON, SYNC_DRY_RUN_SAMPLE_RATE: "2" }],
    ["rate bad beside listed calendars", {
      ...ON,
      SYNC_DRY_RUN_CALENDAR_IDS: LISTED_ID,
      SYNC_DRY_RUN_SAMPLE_RATE: "NaN",
    }],
    ["listed calendars split by a semicolon", {
      ...ON,
      SYNC_DRY_RUN_CALENDAR_IDS: `${LISTED_ID};${OTHER_LISTED_ID}`,
    }],
    ["row limit abc", { ...ON, SYNC_DRY_RUN_MAX_ROWS: "abc" }],
    ["row limit 0", { ...ON, SYNC_DRY_RUN_MAX_ROWS: "0" }],
  ])("stays off with %s, and the worker still starts", async (_name, environment) => {
    const parsed = arkenv(schema, {
      env: { DATABASE_URL: "postgres://localhost/x", REDIS_URL: "redis://localhost", ...environment },
    });
    expect(readDryRunSettings(parsed)).toBeNull();

    let redisReads = 0;
    const dryRun = createDryRun(parsed);
    await dryRun.start({
      get: () => {
        redisReads += 1;
        return Promise.resolve(null);
      },
    });

    expect(redisReads).toBe(0);
    expect(dryRun.begin({ calendarId: "calendar-1", jobId: "job-1", userId: "user-1" })).toBeNull();
  });

  it.each([
    ["encryption_key_missing", { ENCRYPTION_KEY: "" }],
    ["enabled_value_unreadable", { SYNC_DRY_RUN_ENABLED: "TRUE" }],
    ["nothing_sampled", { SYNC_DRY_RUN_SAMPLE_RATE: "" }],
    ["sample_rate_unreadable", { SYNC_DRY_RUN_SAMPLE_RATE: "5%" }],
    ["max_rows_unreadable", { SYNC_DRY_RUN_MAX_ROWS: "10k" }],
    ["calendar_ids_unreadable", { SYNC_DRY_RUN_CALENDAR_IDS: `"${LISTED_ID}"` }],
    ["calendar_ids_unreadable", { SYNC_DRY_RUN_CALENDAR_IDS: `${LISTED_ID} ${OTHER_LISTED_ID}` }],
    ["calendar_ids_unreadable", { SYNC_DRY_RUN_CALENDAR_IDS: `${LISTED_ID},7c9e6679` }],
  ])("says %s once instead of staying silent", async (reason, changes) => {
    const lines: unknown[] = [];
    const dryRun = createDryRun({ ...ON, ...changes }, (fields) => lines.push(fields));
    await dryRun.start({ get: () => Promise.resolve(null) });
    expect(lines).toEqual([{
      "dry_run.reason": reason,
      "dry_run.schema": 1,
      "dry_run.state": "off",
      "operation.name": "sync-dry-run.state",
      "operation.type": "internal",
    }]);
  });

  it.each([{}, { SYNC_DRY_RUN_ENABLED: "" }, { SYNC_DRY_RUN_ENABLED: "false" }])(
    "says nothing when nobody asked for it: %j",
    async (environment) => {
      const lines: unknown[] = [];
      await createDryRun(environment, (fields) => lines.push(fields))
        .start({ get: () => Promise.resolve(null) });
      expect(lines).toEqual([]);
    },
  );

  it("can lower the row limit but not raise it", () => {
    expect(readDryRunSettings(ON)?.maxRows).toBe(5000);
    expect(readDryRunSettings({ ...ON, SYNC_DRY_RUN_MAX_ROWS: "200" })?.maxRows).toBe(200);
    expect(readDryRunSettings({ ...ON, SYNC_DRY_RUN_MAX_ROWS: "90000" })?.maxRows).toBe(5000);
  });

  it("always includes listed calendars, even at rate 0", () => {
    const settings = readDryRunSettings({
      ENCRYPTION_KEY: "key",
      SYNC_DRY_RUN_CALENDAR_IDS: ` ${LISTED_ID}, ,${OTHER_LISTED_ID.toUpperCase()} `,
      SYNC_DRY_RUN_ENABLED: "true",
    });
    expect(settings).not.toBeNull();
    if (settings) {
      expect(isCalendarSampled(settings, LISTED_ID)).toBe(true);
      expect(isCalendarSampled(settings, OTHER_LISTED_ID)).toBe(true);
      expect(isCalendarSampled(settings, "calendar-3")).toBe(false);
    }
  });

  it("keeps every sampled calendar when the rate goes up", () => {
    const calendarIds = Array.from({ length: 2000 }, (_unused, index) => `calendar-${index}`);
    const sampledAt = (rate: string): string[] => {
      const settings = readDryRunSettings({ ...ON, SYNC_DRY_RUN_SAMPLE_RATE: rate });
      return calendarIds.filter((id) => settings !== null && isCalendarSampled(settings, id));
    };
    const tenth = sampledAt("0.1");
    const half = new Set(sampledAt("0.5"));

    expect(tenth.length).toBeGreaterThan(140);
    expect(tenth.length).toBeLessThan(260);
    expect(tenth.every((id) => half.has(id))).toBe(true);
    expect(sampledAt("1")).toEqual(calendarIds);
    expect(samplePositionOf("calendar-1")).toBe(samplePositionOf("calendar-1"));
  });
});
