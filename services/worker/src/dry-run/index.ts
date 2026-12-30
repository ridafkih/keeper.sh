import { randomUUID } from "node:crypto";
import env from "../env";
import { context, widelog } from "../utils/logging";
import type { LogFields } from "./contract";
import { createDryRunRuntime } from "./runtime";
import type { DryRunHandle } from "./runtime";
import { createSystemClock } from "./runtime/clock";
import { DRY_RUN_LIMITS } from "./runtime/limits";
import { describeState } from "./runtime/state-line";
import { resolveDryRunSettings } from "./settings";
import type { DryRunEnvironment, UnusableSettingsReason } from "./settings";

const DISABLED_DRY_RUN: DryRunHandle = {
  begin: () => null,
  close: () => null,
  jobSettled: () => null,
  start: () => Promise.resolve(),
};

const writeLine = (fields: LogFields): void => {
  context(() => {
    widelog.setFields(fields);
    widelog.flush();
  });
};

const loadEngine = async () => {
  const { dryRunEngine } = await import("./runtime/engine");
  return dryRunEngine;
};

const reportUnusable = (
  reason: UnusableSettingsReason,
  write: (fields: LogFields) => void,
): DryRunHandle => ({
  ...DISABLED_DRY_RUN,
  start: () => {
    try {
      write(describeState({ reason, state: "off" }));
      return Promise.resolve();
    } catch {
      return Promise.resolve();
    }
  },
});

const createDryRun = (
  environment: DryRunEnvironment,
  write: (fields: LogFields) => void = writeLine,
): DryRunHandle => {
  const resolution = resolveDryRunSettings(environment);
  if (resolution.kind === "disabled") {
    return DISABLED_DRY_RUN;
  }
  if (resolution.kind === "unusable") {
    return reportUnusable(resolution.reason, write);
  }
  return createDryRunRuntime({
    clock: createSystemClock(),
    createRunId: randomUUID,
    limits: DRY_RUN_LIMITS,
    loadEngine,
    residentBytes: () => process.memoryUsage.rss(),
    settings: resolution.settings,
    write,
  });
};

const dryRun = createDryRun(env);

export { createDryRun, dryRun };
export type { DryRunHandle };
