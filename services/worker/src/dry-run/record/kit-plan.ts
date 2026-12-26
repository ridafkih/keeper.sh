import type { WriteExplanation } from "@keeper.sh/sync-reconcile";
import { sourceIdentityKey } from "@keeper.sh/sync-reconcile";
import type { DryRunWork, KitRun, MappedRun, RowKey, RowSeed } from "../contract";
import { visitPaced } from "./pace";
import type { RowIndex } from "./row-index";
import type { KitAction } from "./vocabulary";

type KitCatalog = Extract<KitRun, { kind: "planned" }>["catalog"];

interface KitRowPlan {
  readonly action: KitAction;
  readonly cause: string;
  readonly pairedEventId: string | null;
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

const seriesOf = ({ event, mapping }: RowSeed): string => {
  if (mapping) {
    return JSON.stringify([mapping.sourceCalendarId, mapping.eventStateId]);
  }
  return JSON.stringify([event?.calendarId, event?.eventStateId ?? event?.id]);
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
): DryRunWork<Map<string, RowSeed[]>> {
  const leftOver: RowSeed[] = [];
  yield* visitPaced(seeds, (row) => {
    if (
      !row.mapping
      && row.event
      && row.facts.has("source_present")
      && !rows.has(row.key)
      && !pairedEvents.has(row.event.id)
    ) {
      leftOver.push(row);
    }
  });
  return Map.groupBy(leftOver.toSorted(bySlot), seriesOf);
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
  ): void => {
    let row: RowSeed | null = null;
    if (mirrorId !== null) {
      row = index.rowOfCopyId(mirrorId);
    }
    const cause = explanation?.cause ?? "unexplained";
    const pairedEventId = explanation?.sourceId.value ?? row?.mapping?.syncEventId ?? null;
    claim(row, { action, cause, pairedEventId });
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
    });
  });
  yield* visitPaced(catalog.retirements, (retirement) => {
    claim(index.rowOfCopyId(retirement.target.value), {
      action: "delete",
      cause: retirement.cause,
      pairedEventId: null,
    });
  });
  yield* visitPaced(catalog.updates, (update) => {
    claimMirrorWrite(update.target.value, "update", update.explanation);
  });
  yield* visitPaced(catalog.replacements, (replacement) => {
    claimMirrorWrite(
      replacement.explanation?.mirrorId?.value ?? null,
      "replace",
      replacement.explanation,
    );
  });
  yield* visitPaced(catalog.creations, ({ explanation }) => {
    if (!explanation) {
      unaccounted += 1;
      return;
    }
    const eventId = explanation.sourceId.value;
    countCreate(eventId);
    if (explanation.mirrorId) {
      claimMirrorWrite(explanation.mirrorId.value, "recreate", explanation);
      return;
    }
    const row = index.eventRow(eventId) ?? index.mappingRowsOfEvent(eventId)[0] ?? null;
    claim(row, { action: "create", cause: explanation.cause, pairedEventId: eventId });
  });

  const reportOnce = (row: RowSeed, action: KitAction, cause: string): void => {
    if (!rows.has(row.key)) {
      rows.set(row.key, { action, cause, pairedEventId: null });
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
  if (conflictsOnOrphans.length > 0) {
    const eventsLeftOver = yield* eventsWithoutKitPlan(mapped.rows, rows, pairedEvents);
    yield* visitPaced(conflictsOnOrphans.toSorted(bySlot), (row) => {
      const plan = rows.get(row.key);
      const event = eventsLeftOver.get(seriesOf(row))?.shift()?.event;
      if (plan?.action === "conflict" && event) {
        rows.set(row.key, { ...plan, pairedEventId: event.id });
        rememberPairing(event.id, plan.cause);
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

export { planKitRows };
export type { KitCatalog, KitPlan, KitRowPlan };
