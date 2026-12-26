import { describe, expect, it } from "vitest";
import type { DryRunWork, KitRun, LogFields } from "../../../src/dry-run/contract";
import { createDryRunRuntime } from "../../../src/dry-run/runtime";
import { dryRunEngine } from "../../../src/dry-run/runtime/engine";
import type { DryRunEngine } from "../../../src/dry-run/runtime/engine-contract";
import { DRY_RUN_LIMITS } from "../../../src/dry-run/runtime/limits";
import { createWorld } from "../support/destination-world";
import { createFakeClock } from "../support/fake-clock";

const SECRET = "canary-7f3a";

const replay = async (
  provider: string,
  engine: DryRunEngine = dryRunEngine,
): Promise<LogFields[]> => {
  const world = createWorld({ provider });
  world.addEvent("new", {
    description: `${SECRET} description`,
    location: `${SECRET} location`,
    meetingLink: `https://meet.example/${SECRET}`,
    sourceEventUid: `${SECRET}@source.example`,
    summary: `${SECRET} title`,
  });
  world.editEvent(world.addMirrored("edited").event, { summary: `${SECRET} edited` });
  const captured = await world.runLive();

  const time = createFakeClock();
  const lines: LogFields[] = [];
  const runtime = createDryRunRuntime({
    clock: time.clock,
    createRunId: () => "7a0c1f2e-0000-4000-8000-000000000001",
    limits: DRY_RUN_LIMITS,
    loadEngine: () => Promise.resolve(engine),
    residentBytes: () => 0,
    settings: { encryptionKey: "key", includedCalendarIds: new Set(), maxRows: 5000, sampleRate: 1 },
    write: (fields) => lines.push(fields),
  });
  runtime.start({ get: () => Promise.resolve(null) });
  await time.advance(0);
  const capture = runtime.begin({ calendarId: "calendar-1", jobId: "job-1", userId: "user-1" });
  if (!capture || !captured.context || !captured.decision || !captured.finish) {
    throw new Error("nothing was captured");
  }
  capture.read(captured.context);
  capture.syncObserver.decided(captured.decision);
  for (const write of captured.writes) {
    capture.syncObserver.wrote(write);
  }
  for (const changes of captured.recorded) {
    capture.syncObserver.recorded(changes);
  }
  capture.finished(captured.finish);
  capture.released();
  runtime.jobSettled("job-1");
  await time.advance(30_000);
  return lines;
};

describe("a sampled run from capture to log lines", () => {
  it.each(["google", "outlook", "caldav", "icloud", "fastmail"])("compares %s", async (provider) => {
    const lines = await replay(provider);
    const summary = lines.at(-1);

    expect(lines.map((line) => line["operation.name"])).toEqual([
      "sync-dry-run.state", "sync-dry-run.part", "sync-dry-run.summary",
    ]);
    expect(summary?.["dry_run.status"]).toBe("compared");
    expect(summary?.["dry_run.digest.live"]).toBe(summary?.["dry_run.digest.kit"]);
    expect(JSON.stringify(lines)).not.toContain(SECRET);
    for (const line of lines) {
      expect(Object.keys(line)).not.toEqual(expect.arrayContaining(["outcome"]));
    }
  });

  it("refuses a provider it does not know without comparing", async () => {
    const lines = await replay("unheard-of");
    expect(lines.at(-1)?.["dry_run.status"]).toBe("kit_refused");
  });

  it.each<[string, string, KitRun]>([
    ["kit_failed", "RangeError", { kind: "failed", errorName: "RangeError" }],
    ["kit_refused", "mirrorClaimedTwice", { kind: "refused", reason: "mirrorClaimedTwice" }],
  ])("keeps the live rows when the outcome is %s", async (status, detail, outcome) => {
    const lines = await replay("google", {
      ...dryRunEngine,
      planMappedRun: function* planMappedRun(): DryRunWork<KitRun> {
        yield;
        return outcome;
      },
    });
    const summary = lines.at(-1);

    expect(summary?.["dry_run.status"]).toBe(status);
    expect(summary?.["dry_run.status_detail"]).toBe(detail);
    expect(summary?.["dry_run.labels.undecidable"]).toBe(summary?.["dry_run.rows_considered"]);
    expect(summary?.["dry_run.live.planned_create"]).toBe(1);
    expect(summary?.["dry_run.live.planned_write"]).toBe(1);
    expect(lines.filter((line) => line["operation.name"] === "sync-dry-run.part")).toHaveLength(1);
  });
});
