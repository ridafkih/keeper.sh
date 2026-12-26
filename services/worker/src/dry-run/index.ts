import { randomUUID } from "node:crypto";
import env from "../env";
import { context, widelog } from "../utils/logging";
import type { LogFields } from "./contract";
import { createDryRunRuntime } from "./runtime";
import type { DryRunHandle } from "./runtime";
import { createSystemClock } from "./runtime/clock";
import { DRY_RUN_LIMITS } from "./runtime/limits";
import { readDryRunSettings } from "./settings";
import type { DryRunEnvironment } from "./settings";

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

const createDryRun = (environment: DryRunEnvironment): DryRunHandle => {
  const settings = readDryRunSettings(environment);
  if (!settings) {
    return DISABLED_DRY_RUN;
  }
  return createDryRunRuntime({
    clock: createSystemClock(),
    createRunId: randomUUID,
    limits: DRY_RUN_LIMITS,
    loadEngine,
    residentBytes: () => process.memoryUsage.rss(),
    settings,
    write: writeLine,
  });
};

const dryRun = createDryRun(env);

export { createDryRun, dryRun };
export type { DryRunHandle };
