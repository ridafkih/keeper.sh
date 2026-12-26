import type { WriteExplanation } from "@keeper.sh/sync-reconcile";
import { sourceIdentityKey } from "@keeper.sh/sync-reconcile";
import type { Catalog } from "@keeper.sh/sync-shadow";
import type { DryRunWork, KitRun, MappedRun, RowKey, RowSeed } from "../contract";
import { visitPaced } from "./pace";
import type { EventSpan, RowIndex } from "./row-index";
import { seriesKeyOf } from "./row-index";
import { epochSeconds } from "./safe-values";
import type { KitAction } from "./vocabulary";

type KitCatalog = Extract<KitRun, { kind: "planned" }>["catalog"];
type PlannedTime = Extract<Catalog, { kind: "cataloged" }>["updates"][number]["time"];

type PlannedSpan = EventSpan | "unreadable";

interface KitRowPlan {
  readonly action: KitAction;
  readonly cause: string;
  readonly pairedEventId: string | null;
  readonly plannedSpan: PlannedSpan | null;
}

interface KitPlan {
  readonly rows: ReadonlyMap<RowKey, KitRowPlan>;
  readonly pairedEvents: ReadonlyMap<string, string>;
  readonly createsByEvent: ReadonlyMap<string, number>;
  readonly unaccounted: number;
  readonly unresolvedUnaccounted: number;
}

const mergedPlanOf = (known: KitRowPlan, next: KitRowPlan): KitRowPlan | null => {
  if (known.action === "delete" && next.action === "create") {
    return { ...next, action: "replace" };
  }
  return null;
};

const plannedSpanOf = (planned: PlannedTime): PlannedSpan => {
  if (planned.kind !== "occurrence" || planned.time.kind !== "timed") {
    return "unreadable";
  }
  const start = epochSeconds(new Date(planned.time.start.value));
  const end = epochSeconds(new Date(planned.time.end.value));
  if (start === null || end === null) {
    return "unreadable";
  }
  return { end, start };
};

const bySlot = (left: RowSeed, right: RowSeed): number => {
  const [first, second] = [left, right].map(({ event, mapping }) => mapping ?? event);
  if (!first || !second) {
    return 0;
  }
  return first.startTime.getTime() - second.startTime.getTime()
    || first.endTime.getTime() - second.endTime.getTime();
};

const eventsWithoutKitPlan = function* eventsWithoutKitPlan(
  seeds: readonly RowSeed[],
  rows: ReadonlyMap<RowKey, KitRowPlan>,
  pairedEvents: ReadonlyMap<string, string>,
  index: RowIndex,
): DryRunWork<Map<string, RowSeed[]>> {
  const leftOver: RowSeed[] = [];
  yield* visitPaced(seeds, (row) => {
    if (
      !row.mapping
      && row.event
      && row.facts.has("source_present")
      && !rows.has(row.key)
      && !pairedEvents.has(row.event.id)
      && !index.sameSlotMappingOf(row.event.id)
    ) {
      leftOver.push(row);
    }
  });
  return Map.groupBy(leftOver.toSorted(bySlot), seriesKeyOf);
};

const planKitRows = function* planKitRows(
  catalog: KitCatalog,
  mapped: MappedRun,
  index: RowIndex,
): DryRunWork<KitPlan> {
  const rows = new Map<RowKey, KitRowPlan>();
  const pairedEvents = new Map<string, string>();
  const createsByEvent = new Map<string, number>();
  let unaccounted = 0;
  let unresolvedUnaccounted = 0;

  const claim = (row: RowSeed | null, plan: KitRowPlan): void => {
    if (!row || row.setAside !== null) {
      unaccounted += 1;
      return;
    }
    const known = rows.get(row.key);
    if (!known) {
      rows.set(row.key, plan);
      return;
    }
    const merged = mergedPlanOf(known, plan);
    if (!merged) {
      unaccounted += 1;
      return;
    }
    rows.set(row.key, merged);
  };

  const rememberPairing = (sourceId: string, cause: string): void => {
    if (index.eventRow(sourceId)) {
      pairedEvents.set(sourceId, cause);
    }
  };

  const claimMirrorWrite = (
    mirrorId: string | null,
    action: KitAction,
    explanation: WriteExplanation | undefined,
    plannedSpan: PlannedSpan | null,
  ): void => {
    let row: RowSeed | null = null;
    if (mirrorId !== null) {
      row = index.rowOfCopyId(mirrorId);
    }
    const cause = explanation?.cause ?? "unexplained";
    const pairedEventId = explanation?.sourceId.value ?? row?.mapping?.syncEventId ?? null;
    claim(row, { action, cause, pairedEventId, plannedSpan });
    if (pairedEventId !== null) {
      rememberPairing(pairedEventId, cause);
    }
  };

  const countCreate = (eventId: string): void => {
    createsByEvent.set(eventId, (createsByEvent.get(eventId) ?? 0) + 1);
  };

  yield* visitPaced(catalog.deletions, (deletion) => {
    if (deletion.origin === "replaceRetire") {
      return;
    }
    claim(index.rowOfCopyId(deletion.remoteEventId.value), {
      action: "delete",
      cause: deletion.cause,
      pairedEventId: null,
      plannedSpan: null,
    });
  });
  yield* visitPaced(catalog.retirements, (retirement) => {
    claim(index.rowOfCopyId(retirement.target.value), {
      action: "delete",
      cause: retirement.cause,
      pairedEventId: null,
      plannedSpan: null,
    });
  });
  yield* visitPaced(catalog.updates, (update) => {
    claimMirrorWrite(
      update.target.value,
      "update",
      update.explanation,
      plannedSpanOf(update.time),
    );
  });
  yield* visitPaced(catalog.replacements, (replacement) => {
    claimMirrorWrite(
      replacement.explanation?.mirrorId?.value ?? null,
      "replace",
      replacement.explanation,
      null,
    );
  });
  yield* visitPaced(catalog.creations, ({ explanation, time }) => {
    if (!explanation) {
      unaccounted += 1;
      return;
    }
    const eventId = explanation.sourceId.value;
    countCreate(eventId);
    if (explanation.mirrorId) {
      claimMirrorWrite(
        explanation.mirrorId.value,
        "recreate",
        explanation,
        plannedSpanOf(time),
      );
      return;
    }
    const row = index.eventRow(eventId) ?? index.mappingRowsOfEvent(eventId)[0] ?? null;
    claim(row, {
      action: "create",
      cause: explanation.cause,
      pairedEventId: eventId,
      plannedSpan: plannedSpanOf(time),
    });
  });

  const reportOnce = (row: RowSeed, action: KitAction, cause: string): void => {
    if (!rows.has(row.key)) {
      rows.set(row.key, { action, cause, pairedEventId: null, plannedSpan: null });
    }
  };

  const conflictsOnOrphans: RowSeed[] = [];
  yield* visitPaced(catalog.conflicts, (conflict) => {
    const row = index.rowOfCopyId(conflict.mirrorId.value);
    if (!row || row.setAside !== null) {
      unaccounted += 1;
      return;
    }
    reportOnce(row, "conflict", conflict.cause);
    if (row.mapping && !row.facts.has("source_present")) {
      conflictsOnOrphans.push(row);
    }
  });
  const holdEventBy = (row: RowSeed, eventId: string): void => {
    const plan = rows.get(row.key);
    if (plan?.action === "conflict") {
      rows.set(row.key, { ...plan, pairedEventId: eventId });
      rememberPairing(eventId, plan.cause);
    }
  };
  const conflictsOnMovedSlots: RowSeed[] = [];
  yield* visitPaced(conflictsOnOrphans.toSorted(bySlot), (row) => {
    const eventId = index.sameSlotEventOf(row.key);
    if (eventId === null) {
      conflictsOnMovedSlots.push(row);
      return;
    }
    if (!pairedEvents.has(eventId) && !rows.has(`event:${eventId}`)) {
      holdEventBy(row, eventId);
    }
  });
  if (conflictsOnMovedSlots.length > 0) {
    const eventsLeftOver = yield* eventsWithoutKitPlan(mapped.rows, rows, pairedEvents, index);
    yield* visitPaced(conflictsOnMovedSlots, (row) => {
      const event = eventsLeftOver.get(seriesKeyOf(row))?.shift()?.event;
      if (event) {
        holdEventBy(row, event.id);
      }
    });
  }

  const mirrorIdByIdentity = new Map<string, string>();
  yield* visitPaced(mapped.input.mirrors, (mirror) => {
    mirrorIdByIdentity.set(sourceIdentityKey(mirror.sourceIdentity), mirror.destination.id.value);
  });

  const unresolvedRowOf = (id: string | null, identityKey: string | null): RowSeed | null => {
    if (id !== null) {
      const named = index.rowOfCopyId(id)
        ?? index.eventRow(id)
        ?? index.mappingRowsOfEvent(id)[0];
      if (named) {
        return named;
      }
    }
    const mirrorId = mirrorIdByIdentity.get(identityKey ?? "");
    if (!mirrorId) {
      return null;
    }
    return index.rowOfCopyId(mirrorId);
  };

  yield* visitPaced(catalog.unresolved, (unresolved) => {
    const row = unresolvedRowOf(unresolved.id?.value ?? null, unresolved.identityKey);
    if (!row) {
      unresolvedUnaccounted += 1;
      return;
    }
    reportOnce(row, "unresolved", unresolved.reason);
  });

  return { createsByEvent, pairedEvents, rows, unaccounted, unresolvedUnaccounted };
};

const plansAnotherTime = (
  { pairedEventId, plannedSpan }: Pick<KitRowPlan, "pairedEventId" | "plannedSpan">,
  { event, mapping }: RowSeed,
  index: RowIndex,
): boolean => {
  if (plannedSpan === "unreadable") {
    return true;
  }
  const wanted = index.spanOfEvent(pairedEventId ?? mapping?.syncEventId ?? event?.id ?? null);
  if (!plannedSpan || !wanted) {
    return false;
  }
  return plannedSpan.start !== wanted.start || plannedSpan.end !== wanted.end;
};

export { planKitRows, plansAnotherTime };
export type { KitCatalog, KitPlan, KitRowPlan, PlannedSpan };
