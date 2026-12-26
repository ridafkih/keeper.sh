import { createHash } from "node:crypto";
import {
  createEditableEventContentHash,
  createSyncEventContentHash,
  overlapsTimeWindow,
  syncCalendar,
} from "@keeper.sh/calendar";
import type {
  DestinationEventReadDiagnostics,
  EventAvailability,
  EventMapping,
  MaterializedSyncableEvent,
  PendingChanges,
  RemoteEvent,
  SyncWindow,
} from "@keeper.sh/calendar";
import type { Catalog } from "@keeper.sh/sync-shadow";
import {
  createAggregateAuthorityWindow,
  createDestinationReconciliationScope,
} from "../../../../../packages/sync/src/sync-user";
import type {
  DryRunWork,
  KitRun,
  LogFields,
  MappedRun,
  RunCapture,
  RunRecord,
} from "../../../src/dry-run/contract";
import { createCaptureStore } from "../../../src/dry-run/runtime/captures";
import { dryRunEngine } from "../../../src/dry-run/runtime/engine";
import { DRY_RUN_LIMITS } from "../../../src/dry-run/runtime/limits";

type PlannedCatalog = Extract<Catalog, { kind: "cataloged" }>;

interface WorldSource {
  readonly id: string;
  readonly window: SyncWindow | null;
}

interface WorldShape {
  readonly provider?: string;
  readonly sources?: readonly WorldSource[];
}

interface ProviderFaults {
  readonly addFails?: boolean;
  readonly deleteFails?: boolean;
  readonly flushFails?: boolean;
  readonly updateFails?: boolean;
  readonly currentChecksBeforeLoss?: number;
}

interface LiveRunOptions extends ProviderFaults {
  readonly coversNothing?: boolean;
  readonly targeted?: boolean;
}

interface ComparedRow {
  readonly [key: string]: unknown;
  readonly cl?: readonly string[];
  readonly ck?: readonly string[];
  readonly "f"?: readonly string[];
  readonly ev?: string;
  readonly "k": string;
  readonly kp?: string;
  readonly lf?: string;
  readonly lp?: string;
  readonly lr?: readonly string[];
  readonly "m"?: string;
  readonly "x"?: string;
}

const AS_OF = new Date("2026-06-15T12:00:00.000Z");
const REQUESTED_WINDOW: SyncWindow = {
  timeMax: new Date("2026-12-01T00:00:00.000Z"),
  timeMin: new Date("2026-06-01T00:00:00.000Z"),
};
const UNCHANGED = Symbol("unchanged column");
const DESTINATION_ID = "destination";
const HOUR_MS = 3_600_000;
const ENCRYPTION_KEY = "differential-test-key";

const stableId = (name: string): string => {
  const hex = createHash("sha256").update(name).digest("hex");
  return [
    hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20, 32),
  ].join("-");
};

const drain = <Result>(work: DryRunWork<Result>): Result => {
  let step = work.next();
  while (!step.done) {
    step = work.next();
  }
  return step.value;
};

const supportedAvailabilitiesOf = (provider: string): EventAvailability[] => {
  if (provider === "outlook") {
    return ["busy", "free", "oof", "workingElsewhere"];
  }
  return ["busy", "free"];
};

const createWorld = (shape: WorldShape = {}) => {
  const provider = shape.provider ?? "google";
  const sources = shape.sources ?? [{ id: "source-1", window: REQUESTED_WINDOW }];
  const supportedAvailabilities = supportedAvailabilitiesOf(provider);
  const events = new Map<string, MaterializedSyncableEvent>();
  const mappings = new Map<string, EventMapping>();
  const copies = new Map<string, RemoteEvent>();
  const overBudgetStateIds = new Set<string>();
  let written = 0;

  const availabilityKeptFor = (event: MaterializedSyncableEvent): EventAvailability => {
    const wanted = event.availability ?? "busy";
    if (supportedAvailabilities.includes(wanted)) {
      return wanted;
    }
    return "busy";
  };

  const copyStateOf = (event: MaterializedSyncableEvent) => ({
    editableAvailability: availabilityKeptFor(event),
    editableContentHash: createEditableEventContentHash(event),
    endTime: event.endTime,
    startTime: event.startTime,
  });

  const storeCopy = (event: MaterializedSyncableEvent): RemoteEvent => {
    written += 1;
    const copy: RemoteEvent = {
      ...copyStateOf(event),
      deleteId: `delete-${written}`,
      isKeeperEvent: true,
      supportedAvailabilities,
      uid: `copy-${written}@keeper.sh`,
    };
    copies.set(copy.deleteId, copy);
    return copy;
  };

  const mappingStateOf = (event: MaterializedSyncableEvent) => ({
    endTime: event.endTime,
    eventStateId: event.eventStateId ?? null,
    remoteAvailability: availabilityKeptFor(event),
    remoteContentHash: createEditableEventContentHash(event),
    remoteEndTime: event.endTime,
    remoteStartTime: event.startTime,
    sourceCalendarId: event.calendarId,
    startTime: event.startTime,
    syncEventHash: createSyncEventContentHash(event),
    syncEventId: event.id,
  });

  const storeMapping = (
    name: string,
    event: MaterializedSyncableEvent,
    copy: RemoteEvent,
  ): EventMapping => {
    const mapping: EventMapping = {
      ...mappingStateOf(event),
      calendarId: DESTINATION_ID,
      deleteIdentifier: copy.deleteId,
      destinationEventUid: copy.uid,
      id: stableId(`mapping ${name}`),
    };
    mappings.set(mapping.id, mapping);
    return mapping;
  };

  const addEvent = (
    name: string,
    changes: Partial<MaterializedSyncableEvent> = {},
  ): MaterializedSyncableEvent => {
    const startTime = changes.startTime ?? new Date("2026-07-01T09:00:00.000Z");
    const event: MaterializedSyncableEvent = {
      calendarId: sources[0]?.id ?? "source-1",
      calendarName: "Source",
      calendarUrl: null,
      endTime: new Date(startTime.getTime() + HOUR_MS),
      eventStateId: stableId(`state ${name}`),
      id: stableId(`event ${name}`),
      sourceEventUid: `${name}@source.example`,
      summary: `Summary ${name}`,
      ...changes,
      startTime,
    };
    events.set(event.id, event);
    return event;
  };

  const mirror = (name: string, event: MaterializedSyncableEvent) => {
    const copy = storeCopy(event);
    return { copy, mapping: storeMapping(name, event, copy) };
  };

  const addMirrored = (name: string, changes: Partial<MaterializedSyncableEvent> = {}) => {
    const event = addEvent(name, changes);
    return { event, ...mirror(name, event) };
  };

  const editEvent = (
    event: MaterializedSyncableEvent,
    changes: Partial<MaterializedSyncableEvent>,
  ): MaterializedSyncableEvent => {
    events.delete(event.id);
    const edited = { ...event, ...changes };
    events.set(edited.id, edited);
    return edited;
  };

  const editMapping = (mapping: EventMapping, changes: Partial<EventMapping>): EventMapping => {
    const edited = { ...mapping, ...changes };
    mappings.set(mapping.id, edited);
    return edited;
  };

  const editCopy = (copy: RemoteEvent, changes: Partial<RemoteEvent>): RemoteEvent => {
    copies.delete(copy.deleteId);
    const edited = { ...copy, ...changes };
    copies.set(edited.deleteId, edited);
    return edited;
  };

  const sourceWindows = new Map(
    sources.flatMap((source) => {
      if (!source.window) {
        return [];
      }
      return [[source.id, source.window] as const];
    }),
  );
  const sourceIds = sources.map((source) => source.id);
  const authoritativeWindow = createAggregateAuthorityWindow(
    sourceIds,
    sourceWindows,
    REQUESTED_WINDOW,
  );

  const isRead = (event: MaterializedSyncableEvent): boolean => {
    const windows = [...sourceWindows.values()];
    if (!sourceWindows.has(event.calendarId) || overBudgetStateIds.has(event.eventStateId ?? "")) {
      return false;
    }
    const timeMin = new Date(Math.min(...windows.map((window) => window.timeMin.getTime())));
    const timeMax = new Date(Math.max(...windows.map((window) => window.timeMax.getTime())));
    return overlapsTimeWindow(event, timeMin, timeMax);
  };

  const readDestination = (localEvents: MaterializedSyncableEvent[], targeted: boolean) => {
    if (!targeted) {
      return {
        authoritativeMappingIds: null,
        remoteEvents: [...copies.values()].filter((copy) =>
          overlapsTimeWindow(copy, REQUESTED_WINDOW.timeMin, REQUESTED_WINDOW.timeMax)),
      };
    }
    const localIds = new Set(localEvents.map((event) => event.id));
    const covered = [...mappings.values()].filter((mapping) => localIds.has(mapping.syncEventId));
    return {
      authoritativeMappingIds: new Set(covered.map((mapping) => mapping.id)),
      remoteEvents: covered.flatMap((mapping) => copies.get(mapping.deleteIdentifier) ?? []),
    };
  };

  const record = ({ deletes, inserts, updates = [] }: PendingChanges): void => {
    for (const mappingId of deletes) {
      mappings.delete(mappingId);
    }
    for (const insert of inserts) {
      written += 1;
      const id = stableId(`inserted mapping ${written}`);
      mappings.set(id, { ...insert, id });
    }
    for (const update of updates) {
      const mapping = mappings.get(update.id);
      if (mapping) {
        const present = Object.fromEntries(
          Object.entries(update).filter(([, value = UNCHANGED]) => value !== UNCHANGED),
        );
        mappings.set(update.id, { ...mapping, ...present });
      }
    }
  };

  const createProvider = (faults: ProviderFaults) => ({
    deleteEvents: (deleteIds: string[]) =>
      Promise.resolve(deleteIds.map((deleteId) => {
        if (faults.deleteFails) {
          return { error: "refused", statusCode: 500, success: false };
        }
        copies.delete(deleteId);
        return { success: true };
      })),
    listRemoteEvents: () => Promise.resolve([]),
    pushEvents: (pushed: MaterializedSyncableEvent[]) =>
      Promise.resolve(pushed.map((event) => {
        if (faults.addFails) {
          return { error: "refused", statusCode: 500, success: false };
        }
        const copy = storeCopy(event);
        return { deleteId: copy.deleteId, remoteId: copy.uid, success: true };
      })),
    updateEvents: (updates: { deleteId: string; event: MaterializedSyncableEvent }[]) =>
      Promise.resolve(updates.map(({ deleteId, event }) => {
        const copy = copies.get(deleteId);
        if (faults.updateFails || !copy) {
          return { error: "refused", statusCode: 404, success: false };
        }
        copies.set(deleteId, { ...copy, ...copyStateOf(event) });
        return { deleteId, remoteId: copy.uid, success: true };
      })),
  });

  const diagnosticsOf = (localEvents: MaterializedSyncableEvent[]): DestinationEventReadDiagnostics => ({
    candidateEventStateCount: events.size,
    emptyTimeRangeCount: 0,
    excludedBySyncPolicyCount: 0,
    invertedTimeRangeCount: 0,
    materializedEventCount: localEvents.length,
    missingSourceEventUidCount: 0,
    outsideReconciliationWindowCount: 0,
    overBudgetSourceEventStateIds: [...overBudgetStateIds],
    overBudgetSourceEventUids: [...overBudgetStateIds],
    syncableEventCount: localEvents.length,
  });

  const runLive = async (options: LiveRunOptions = {}): Promise<RunCapture> => {
    const store = createCaptureStore({
      createRunId: () => stableId("run"),
      limits: DRY_RUN_LIMITS,
      maxRows: 20_000,
      now: () => AS_OF,
      residentBytes: () => 0,
    });
    const capture = store.begin({ calendarId: DESTINATION_ID, jobId: "job", userId: "user" });
    const localEvents = [...events.values()].filter((event) => isRead(event));
    const coveredEvents = localEvents.filter(() => !options.coversNothing);
    const read = readDestination(coveredEvents, options.targeted ?? false);
    const eventReadDiagnostics = diagnosticsOf(localEvents);
    capture.read({
      authoritativeMappingIds: read.authoritativeMappingIds,
      authoritativeWindow,
      destination: { accountId: "account", calendarId: DESTINATION_ID, provider, userId: "user" },
      eventReadDiagnostics,
      localReadAt: AS_OF,
      requestedWindow: REQUESTED_WINDOW,
      sourceCalendarsChangedDuringRead: false,
      sources: sources.map((source) => ({
        recordedAt: new Date(AS_OF.getTime() - HOUR_MS),
        sourceCalendarId: source.id,
        window: source.window,
      })),
      suppressedNativeDuplicateCount: 0,
    });
    let currentChecks = 0;
    let errorName: string | null = null;
    let syncEvent: Record<string, unknown> | null = null;
    try {
      await syncCalendar({
        calendarId: DESTINATION_ID,
        flush: (changes) => {
          if (options.flushFails) {
            return Promise.reject(new Error("flush failed"));
          }
          record(changes);
          return Promise.resolve();
        },
        isCurrent: () => {
          currentChecks += 1;
          return Promise.resolve(currentChecks <= (options.currentChecksBeforeLoss ?? Infinity));
        },
        observer: capture.syncObserver,
        onSyncEvent: (event) => {
          syncEvent = event;
        },
        provider: createProvider(options),
        readState: () => Promise.resolve({
          existingMappings: [...mappings.values()],
          localEvents,
          remoteEvents: read.remoteEvents,
        }),
        reconciliationScope: createDestinationReconciliationScope({
          authoritativeMappingIds: read.authoritativeMappingIds,
          authoritativeSourceWindows: sourceWindows,
          authoritativeWindow,
          eventReadDiagnostics,
          requestedWindow: REQUESTED_WINDOW,
          sourceCalendarIdsAtLocalRead: sourceIds,
        }),
        userId: "user",
      });
    } catch (error) {
      errorName = "Error";
      if (!options.flushFails) {
        throw error;
      }
    }
    capture.finished({ errorName, superseded: false, syncEvent });
    capture.released();
    const settled = store.takeSettled("job");
    if (settled?.kind !== "ready") {
      throw new Error("the live run was not captured");
    }
    return settled.capture;
  };

  const forgetMirror = (mappingId: string): void => {
    copies.delete(mappings.get(mappingId)?.deleteIdentifier ?? "");
    mappings.delete(mappingId);
  };

  const writeMirror = (sourceId: string, mirrorId: string | null): void => {
    const event = events.get(sourceId);
    if (!event) {
      throw new Error(`the kit planned a write for the unknown event ${sourceId}`);
    }
    const mapping = mappings.get(mirrorId ?? "");
    const copy = copies.get(mapping?.deleteIdentifier ?? "");
    if (mapping && copy) {
      copies.set(copy.deleteId, { ...copy, ...copyStateOf(event) });
      mappings.set(mapping.id, { ...mapping, ...mappingStateOf(event) });
      return;
    }
    if (mirrorId) {
      forgetMirror(mirrorId);
    }
    written += 1;
    mirror(`kit ${written}`, event);
  };

  const applyKitPlan = (catalog: PlannedCatalog): void => {
    const writes = [...catalog.creations, ...catalog.updates, ...catalog.replacements];
    for (const { explanation } of writes) {
      if (!explanation) {
        throw new Error("the kit planned a write without explaining it");
      }
      writeMirror(explanation.sourceId.value, explanation.mirrorId?.value ?? null);
    }
    for (const deletion of catalog.deletions) {
      forgetMirror(deletion.remoteEventId.value);
    }
    for (const retirement of catalog.retirements) {
      if (mappings.has(retirement.target.value)) {
        forgetMirror(retirement.target.value);
      } else {
        copies.delete(retirement.handle.value);
      }
    }
  };

  return {
    addCopy: storeCopy,
    addEvent,
    addMirrored,
    applyKitPlan,
    copies,
    editCopy,
    editEvent,
    editMapping,
    events,
    mappings,
    mirror,
    overBudgetStateIds,
    removeEvent: (event: MaterializedSyncableEvent): void => {
      events.delete(event.id);
    },
    runLive,
  };
};

type World = ReturnType<typeof createWorld>;

const mapCapture = (capture: RunCapture): MappedRun => {
  const outcome = drain(dryRunEngine.mapRunCapture(capture, AS_OF));
  if (outcome.kind !== "mapped") {
    throw new Error(`the capture could not be mapped: ${outcome.reason}`);
  }
  return outcome.run;
};

const composeRecord = (capture: RunCapture, mapped: MappedRun, kit: KitRun): RunRecord =>
  drain(dryRunEngine.composeRunRecord({
    asOf: AS_OF,
    capture,
    fingerprinter: dryRunEngine.createFingerprinter(ENCRYPTION_KEY),
    kit,
    mapped,
    timings: { longestSliceMs: 0, mapMs: 0, planMs: 0, queuedMs: 0 },
  }));

const rowsOf = (record: RunRecord): ComparedRow[] =>
  record.parts.flatMap((part) => {
    const rows = part["dry_run.rows"];
    if (!Array.isArray(rows)) {
      throw new TypeError("a part carried no rows");
    }
    return rows.map((row: string) => JSON.parse(row) as ComparedRow);
  });

const compareCapture = (capture: RunCapture) => {
  const mapped = mapCapture(capture);
  const kit = drain(dryRunEngine.planMappedRun(mapped));
  if (kit.kind !== "planned") {
    throw new Error(`the kit did not plan: ${JSON.stringify(kit)}`);
  }
  const record = composeRecord(capture, mapped, kit);
  return { catalog: kit.catalog, kit, mapped, record, rows: rowsOf(record), summary: record.summary };
};

type Comparison = ReturnType<typeof compareCapture>;

const nonZeroCounts = (summary: LogFields, prefix: string): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(summary)
      .filter(([key, value]) => key.startsWith(prefix) && value !== 0)
      .map(([key, value]) => [key.slice(prefix.length), value]),
  );

const labelCounts = (summary: LogFields): Record<string, unknown> =>
  nonZeroCounts(summary, "dry_run.labels.");

export {
  AS_OF,
  compareCapture,
  composeRecord,
  createWorld,
  drain,
  HOUR_MS,
  labelCounts,
  nonZeroCounts,
  REQUESTED_WINDOW,
  rowsOf,
  stableId,
};
export type { ComparedRow, Comparison, PlannedCatalog, World, WorldShape };
