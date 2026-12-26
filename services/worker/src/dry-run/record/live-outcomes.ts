import type { DeleteResult, ObservedProviderWrite, PushResult } from "@keeper.sh/calendar";
import type { DryRunWork, RowKey, RowSeed, RunCapture } from "../contract";
import type { LivePlan, LiveRowPlan } from "./live-plan";
import { visitPaced } from "./pace";
import { appendTo } from "./row-index";
import { errorClassToken, failureToken } from "./safe-values";
import type { LiveEndState, LiveStep, LiveStepName } from "./vocabulary";

interface LiveRowOutcome {
  readonly steps: readonly LiveStep[];
  readonly omittedSteps: number;
  readonly endState: LiveEndState;
}

interface Progress {
  readonly steps: LiveStep[];
  readonly lastResults: Map<LiveStepName, boolean>;
  omittedSteps: number;
  uncertain: boolean;
}

type LastResults = ReadonlyMap<LiveStepName, boolean>;

const MAX_LOGGED_STEPS = 24;

const startProgress = (): Progress => ({
  lastResults: new Map(),
  omittedSteps: 0,
  steps: [],
  uncertain: false,
});

const noteStep = (progress: Progress, step: LiveStep): void => {
  progress.lastResults.set(step[0], step[1]);
  if (progress.steps.length === MAX_LOGGED_STEPS) {
    progress.steps.pop();
    progress.omittedSteps += 1;
  }
  progress.steps.push(step);
};

interface Claims {
  readonly byUpdate: Map<string, RowKey[]>;
  readonly byDeleteId: Map<string, RowKey[]>;
  readonly byEventId: Map<string, RowKey[]>;
  readonly byCreatedDeleteId: Map<string, RowKey[]>;
}

interface RecordedChanges {
  readonly insertedEventIds: ReadonlySet<string>;
  readonly touchedMappingIds: ReadonlySet<string>;
}

type ProviderResult = PushResult | DeleteResult;

const updateKeyOf = (deleteId: string, eventId: string): string => `${deleteId}\u0000${eventId}`;

const claimsOf = function* claimsOf(plan: LivePlan): DryRunWork<Claims> {
  const claims: Claims = {
    byCreatedDeleteId: new Map(),
    byDeleteId: new Map(),
    byEventId: new Map(),
    byUpdate: new Map(),
  };
  yield* visitPaced(plan.rows, ([key, { operation }]) => {
    if (!operation) {
      return;
    }
    if (operation.type !== "add") {
      appendTo(claims.byDeleteId, operation.deleteId, key);
    }
    if (operation.type !== "remove") {
      appendTo(claims.byEventId, operation.event.id, key);
    }
    if (operation.type === "replace") {
      appendTo(claims.byUpdate, updateKeyOf(operation.deleteId, operation.event.id), key);
    }
  });
  return claims;
};

const stepOfResult = (step: LiveStepName, result: ProviderResult | undefined): LiveStep => {
  if (!result) {
    return [step, false, null, "no_result"];
  }
  if (step === "add" && result.success && !("remoteId" in result && result.remoteId)) {
    return [step, true, result.statusCode ?? null, "no_copy_id"];
  }
  return [step, result.success, result.statusCode ?? null, failureToken(result.reason, result.errorType)];
};

const stepNameOf = (write: ObservedProviderWrite): LiveStepName => {
  if (write.phase === "undo") {
    return "undo";
  }
  if (write.kind === "push") {
    return "add";
  }
  return write.kind;
};

const claimantsOf = (
  write: ObservedProviderWrite,
  claims: Claims,
): readonly (readonly RowKey[])[] => {
  switch (write.kind) {
    case "push": {
      return write.events.map((event) => claims.byEventId.get(event.id) ?? []);
    }
    case "update": {
      return write.updates.map(
        ({ deleteId, event }) => claims.byUpdate.get(updateKeyOf(deleteId, event.id)) ?? [],
      );
    }
    default: {
      if (write.phase === "undo") {
        return write.deleteIds.map((deleteId) => claims.byCreatedDeleteId.get(deleteId) ?? []);
      }
      return write.deleteIds.map((deleteId) => claims.byDeleteId.get(deleteId) ?? []);
    }
  }
};

const rememberCreatedCopy = (
  write: ObservedProviderWrite,
  position: number,
  keys: readonly RowKey[],
  claims: Claims,
): void => {
  if (write.kind !== "push" || write.outcome.kind !== "settled") {
    return;
  }
  const result = write.outcome.results[position];
  if (!result?.success || !result.remoteId) {
    return;
  }
  for (const key of keys) {
    appendTo(claims.byCreatedDeleteId, result.deleteId ?? result.remoteId, key);
  }
};

const recordedChangesOf = (capture: RunCapture): RecordedChanges => ({
  insertedEventIds: new Set(
    capture.recorded.flatMap(({ inserts }) => inserts.map(({ syncEventId }) => syncEventId)),
  ),
  touchedMappingIds: new Set(
    capture.recorded.flatMap(({ deletes, updates }) => [
      ...deletes,
      ...(updates ?? []).map(({ id }) => id),
    ]),
  ),
});

const wasRecorded = (row: RowSeed, recorded: RecordedChanges): boolean => {
  if (row.mapping) {
    return recorded.touchedMappingIds.has(row.mapping.id);
  }
  return row.event !== null && recorded.insertedEventIds.has(row.event.id);
};

const endOfAddedCopy = (
  results: LastResults,
  withoutTheNewCopy: LiveEndState,
): LiveEndState => {
  if (results.get("flush")) {
    return "done";
  }
  if (results.get("undo")) {
    return withoutTheNewCopy;
  }
  return "duplicate_possible";
};

const endOfCreate = (results: LastResults): LiveEndState => {
  if (!results.get("add")) {
    return "unchanged";
  }
  return endOfAddedCopy(results, "unchanged");
};

const endOfAnUntouchedCopy = ({ facts }: RowSeed): LiveEndState => {
  if (facts.has("copy_present")) {
    return "old_copy_kept";
  }
  if (facts.has("copy_covered")) {
    return "not_seen";
  }
  return "unknown";
};

const endOfRemovedCopy = (row: RowSeed, results: LastResults): LiveEndState => {
  if (results.get("delete")) {
    return "no_copy";
  }
  return endOfAnUntouchedCopy(row);
};

const endOfWrite = (row: RowSeed, results: LastResults): LiveEndState => {
  if (results.get("update")) {
    if (results.get("flush")) {
      return "done";
    }
    return "unknown";
  }
  const withoutANewCopy = endOfRemovedCopy(row, results);
  if (!results.get("add") || withoutANewCopy === "old_copy_kept") {
    return withoutANewCopy;
  }
  return endOfAddedCopy(results, withoutANewCopy);
};

const endOfDelete = (row: RowSeed, results: LastResults): LiveEndState => {
  if (!results.get("delete")) {
    return endOfAnUntouchedCopy(row);
  }
  if (row.mapping && !results.get("flush")) {
    return "unknown";
  }
  if (endOfAnUntouchedCopy(row) === "not_seen") {
    return "not_seen";
  }
  return "done";
};

const endOfBookkeeping = (results: LastResults): LiveEndState => {
  if (results.get("flush")) {
    return "done";
  }
  return "not_attempted";
};

const endStateOf = (
  row: RowSeed,
  plan: LiveRowPlan | null,
  progress: Progress,
): LiveEndState => {
  if (progress.uncertain) {
    return "unknown";
  }
  if (!plan || plan.action === "none") {
    return "unchanged";
  }
  if (plan.action === "bookkeeping") {
    return endOfBookkeeping(progress.lastResults);
  }
  if (progress.steps.length === 0) {
    return "not_attempted";
  }
  if (plan.action === "create") {
    return endOfCreate(progress.lastResults);
  }
  if (plan.action === "write") {
    return endOfWrite(row, progress.lastResults);
  }
  return endOfDelete(row, progress.lastResults);
};

const outcomeOf = (
  row: RowSeed,
  plan: LiveRowPlan | null,
  progress: Progress,
): LiveRowOutcome => ({
  endState: endStateOf(row, plan, progress),
  omittedSteps: progress.omittedSteps,
  steps: progress.steps,
});

const createdNothingTraceable = (write: ObservedProviderWrite, position: number): boolean => {
  if (write.kind !== "push" || write.outcome.kind !== "settled") {
    return false;
  }
  const result = write.outcome.results[position];
  return result?.success === true && !result.remoteId;
};

const followLiveSteps = function* followLiveSteps(
  capture: RunCapture,
  plan: LivePlan,
): DryRunWork<(row: RowSeed) => LiveRowOutcome> {
  const claims = yield* claimsOf(plan);
  const progressByRow = new Map<RowKey, Progress>();
  const progressOf = (key: RowKey): Progress => {
    const known = progressByRow.get(key);
    if (known) {
      return known;
    }
    const started = startProgress();
    progressByRow.set(key, started);
    return started;
  };

  const writes = capture.writes.toSorted((left, right) => left.sequence - right.sequence);
  for (const write of writes) {
    const name = stepNameOf(write);
    const { outcome } = write;
    yield* visitPaced(claimantsOf(write, claims).entries(), ([position, keys]) => {
      for (const key of keys) {
        const progress = progressOf(key);
        if (outcome.kind === "rejected") {
          noteStep(progress, [name, false, null, errorClassToken(outcome.errorName)]);
          progress.uncertain ||= write.phase === "operation";
          continue;
        }
        noteStep(progress, stepOfResult(name, outcome.results[position]));
        if (keys.length > 1 || createdNothingTraceable(write, position)) {
          progress.uncertain = true;
        }
      }
      rememberCreatedCopy(write, position, keys, claims);
    });
  }

  const recorded = recordedChangesOf(capture);
  yield;
  return (row) => {
    const planned = plan.rows.get(row.key) ?? null;
    const progress = progressByRow.get(row.key) ?? startProgress();
    if (!planned || !wasRecorded(row, recorded)) {
      return outcomeOf(row, planned, progress);
    }
    const flushed: Progress = {
      ...progress,
      lastResults: new Map(progress.lastResults),
      steps: [...progress.steps],
    };
    noteStep(flushed, ["flush", true, null, null]);
    return outcomeOf(row, planned, flushed);
  };
};

export { followLiveSteps };
export type { LiveRowOutcome };
