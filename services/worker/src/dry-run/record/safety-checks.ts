import type { DryRunWork, RowKey, RowSeed } from "../contract";
import type { KitPlan } from "./kit-plan";
import { plansAnotherTime } from "./kit-plan";
import type { LivePlan } from "./live-plan";
import { visitPaced } from "./pace";
import type { RowIndex } from "./row-index";
import { appendTo, seriesKeyOf } from "./row-index";
import { epochSeconds } from "./safe-values";
import type { CheckCode } from "./vocabulary";

interface TimeSpan {
  readonly startTime: Date;
  readonly endTime: Date;
}

type JudgedAction = "none" | "conflict" | "create" | "recreate" | "write" | "delete";

interface JudgedPlan {
  readonly actionOf: (key: RowKey) => JudgedAction;
  readonly pairedEventOf: (key: RowKey) => string | null;
  readonly pairsEvent: (eventId: string) => boolean;
  readonly createsOf: (eventId: string) => number;
  readonly covers: (row: RowSeed) => boolean;
  readonly writesAtAnotherTime: (row: RowSeed, index: RowIndex) => boolean;
}

interface JudgedOutcome extends JudgedPlan {
  readonly createdBesideAnOldCopy: ReadonlySet<string>;
}

interface JudgementBasis {
  readonly index: RowIndex;
  readonly readWholeWindow: boolean;
}

const judgeableLivePlan = (plan: LivePlan): JudgedPlan => ({
  actionOf: (key) => {
    const action = plan.rows.get(key)?.action ?? "none";
    if (action === "bookkeeping") {
      return "none";
    }
    return action;
  },
  covers: () => true,
  createsOf: (eventId) => plan.createsByEvent.get(eventId) ?? 0,
  pairedEventOf: (key) => plan.rows.get(key)?.pairedEventId ?? null,
  pairsEvent: (eventId) => plan.pairedEvents.has(eventId),
  writesAtAnotherTime: () => false,
});

const judgeableKitPlan = (plan: KitPlan): JudgedPlan => ({
  actionOf: (key) => {
    const action = plan.rows.get(key)?.action ?? "none";
    switch (action) {
      case "update":
      case "replace": {
        return "write";
      }
      case "unresolved": {
        return "none";
      }
      default: {
        return action;
      }
    }
  },
  covers: ({ setAside }) => setAside === null,
  createsOf: (eventId) => plan.createsByEvent.get(eventId) ?? 0,
  pairedEventOf: (key) => plan.rows.get(key)?.pairedEventId ?? null,
  pairsEvent: (eventId) => plan.pairedEvents.has(eventId),
  writesAtAnotherTime: (row, index) => {
    const planned = plan.rows.get(row.key);
    if (!planned) {
      return false;
    }
    return plansAnotherTime(planned, row, index);
  },
});

const leavesTheCopyAlone = (action: JudgedAction): boolean =>
  action === "none" || action === "conflict";

const isAtTheRecordedTime = (event: TimeSpan, mapping: TimeSpan | null): boolean =>
  mapping !== null
  && epochSeconds(event.startTime) === epochSeconds(mapping.startTime)
  && epochSeconds(event.endTime) === epochSeconds(mapping.endTime);

const keepsItsSlot = ({ event, mapping }: RowSeed): boolean =>
  event === null || isAtTheRecordedTime(event, mapping);

const stillExistsInItsSlot = ({ eventBeyondWindow, mapping }: RowSeed): boolean =>
  eventBeyondWindow !== null && isAtTheRecordedTime(eventBeyondWindow, mapping);

const isPermittedMappingDelete = (row: RowSeed): boolean => {
  const { facts } = row;
  if (!facts.has("in_requested")) {
    return true;
  }
  if (facts.has("source_present") || facts.has("withheld")) {
    return false;
  }
  if (!facts.has("source_mapped")) {
    return !stillExistsInItsSlot(row);
  }
  return facts.has("in_source") && facts.has("source_verified");
};

const isPermittedCopyDelete = ({ facts }: RowSeed, basis: JudgementBasis): boolean =>
  basis.readWholeWindow
  && (facts.has("in_aggregate") || facts.has("behind_aggregate") && !facts.has("uid_claimed"));

const wasNotSeen = ({ facts }: RowSeed): boolean =>
  facts.has("copy_covered") && !facts.has("copy_present");

const representedEventOf = (
  row: RowSeed,
  plan: JudgedPlan,
  { index }: JudgementBasis,
): string | null => {
  const paired = plan.pairedEventOf(row.key);
  if (paired !== null) {
    return paired;
  }
  const sameSlotEvent = index.sameSlotEventOf(row.key);
  if (
    sameSlotEvent !== null
    && leavesTheCopyAlone(plan.actionOf(row.key))
    && plan.createsOf(sameSlotEvent) === 0
    && !plan.pairsEvent(sameSlotEvent)
  ) {
    return sameSlotEvent;
  }
  if (row.facts.has("source_present")) {
    return row.mapping?.syncEventId ?? null;
  }
  return null;
};

const sourceIsKnownFor = (row: RowSeed): boolean =>
  row.facts.has("in_source") || !keepsItsSlot(row);

const isPointlessWrite = (
  row: RowSeed,
  represented: string | null,
  basis: JudgementBasis,
): boolean => {
  if (row.drifted.length > 0 || wasNotSeen(row)) {
    return false;
  }
  if (represented === row.mapping?.syncEventId) {
    return row.sourceObserved !== null
      && row.sourceObserved === row.sourceBaseline
      && keepsItsSlot(row);
  }
  const sameSlotEvent = basis.index.sameSlotEventOf(row.key);
  return sameSlotEvent !== null
    && sameSlotEvent !== represented
    && basis.index.contentOfEvent(sameSlotEvent) === row.sourceBaseline;
};

const missesAnEdit = (
  row: RowSeed,
  action: JudgedAction,
  represented: string | null,
  basis: JudgementBasis,
): boolean => {
  if (!sourceIsKnownFor(row) || action === "conflict" || wasNotSeen(row)) {
    return false;
  }
  if (row.sourceBaseline === null) {
    return false;
  }
  const ownEventId = row.mapping?.syncEventId ?? null;
  if (row.facts.has("source_present")) {
    const edited = row.sourceObserved !== null && row.sourceObserved !== row.sourceBaseline;
    return edited && (action === "none" || represented !== ownEventId);
  }
  if (represented === null || action !== "none") {
    return false;
  }
  const observed = basis.index.contentOfEvent(represented);
  return observed !== null && observed !== row.sourceBaseline;
};

const missesACreate = (row: RowSeed, action: JudgedAction, represented: string | null): boolean =>
  represented !== null
  && leavesTheCopyAlone(action)
  && wasNotSeen(row)
  && sourceIsKnownFor(row)
  && row.facts.has("in_requested");

const missesADelete = (
  row: RowSeed,
  action: JudgedAction,
  represented: string | null,
): boolean => {
  if (!leavesTheCopyAlone(action) || !isPermittedMappingDelete(row)) {
    return false;
  }
  return !row.facts.has("in_requested") || represented === null;
};

const takesACopyStillInUse = (
  row: RowSeed,
  plan: JudgedPlan,
  { index }: JudgementBasis,
): boolean =>
  row.facts.has("copy_shared")
  && index.mappingRowsSharingCopyWith(row).some(
    (sharer) => plan.covers(sharer) && plan.actionOf(sharer.key) !== "delete",
  );

const checksOfMapping = (
  row: RowSeed,
  plan: JudgedOutcome,
  basis: JudgementBasis,
): readonly CheckCode[] => {
  const action = plan.actionOf(row.key);
  const represented = representedEventOf(row, plan, basis);
  if (action === "delete") {
    if (isPermittedMappingDelete(row) && !takesACopyStillInUse(row, plan, basis)) {
      return [];
    }
    return ["unsafe_delete"];
  }
  const codes: CheckCode[] = [];
  if (missesADelete(row, action, represented)) {
    codes.push("missed_delete");
  }
  if (missesACreate(row, action, represented)) {
    codes.push("missed_create");
  }
  if (missesAnEdit(row, action, represented, basis)) {
    codes.push("missed_edit");
  }
  const writes = action === "write" || action === "recreate";
  if (writes && isPointlessWrite(row, represented, basis)) {
    codes.push("pointless_write");
  }
  const creates = action === "create" || action === "recreate";
  if (
    creates
    && (row.facts.has("copy_present")
      || represented !== null && plan.createsOf(represented) > 1)
  ) {
    codes.push("duplicate_copy");
  }
  return codes;
};

const untouchedHoldersOf = (
  eventId: string,
  plan: JudgedPlan,
  { index }: JudgementBasis,
): readonly RowSeed[] => {
  const sameSlotRow = index.sameSlotMappingOf(eventId);
  const holders = [...index.mappingRowsOfEvent(eventId)];
  if (sameSlotRow) {
    holders.push(sameSlotRow);
  }
  return holders.filter((holder) => leavesTheCopyAlone(plan.actionOf(holder.key)));
};

const keepsACopyWithoutASource = (
  row: RowSeed,
  plan: JudgedPlan,
  basis: JudgementBasis,
): boolean =>
  row.mapping !== null
  && plan.covers(row)
  && row.facts.has("copy_present")
  && row.facts.has("in_source")
  && row.facts.has("in_requested")
  && !row.facts.has("source_present")
  && !row.facts.has("withheld")
  && leavesTheCopyAlone(plan.actionOf(row.key))
  && representedEventOf(row, plan, basis) === null;

const eventsCreatedBesideOldCopies = function* eventsCreatedBesideOldCopies(
  rows: readonly RowSeed[],
  plan: JudgedPlan,
  basis: JudgementBasis,
): DryRunWork<ReadonlySet<string>> {
  const oldCopiesBySeries = new Map<string, number>();
  const createdBySeries = new Map<string, string[]>();
  yield* visitPaced(rows, (row) => {
    const series = seriesKeyOf(row);
    if (keepsACopyWithoutASource(row, plan, basis)) {
      oldCopiesBySeries.set(series, (oldCopiesBySeries.get(series) ?? 0) + 1);
    }
    if (!row.mapping && row.event && plan.actionOf(row.key) === "create") {
      appendTo(createdBySeries, series, row.event.id);
    }
  });
  return new Set(
    [...createdBySeries].flatMap(([series, eventIds]) =>
      eventIds.slice(0, oldCopiesBySeries.get(series) ?? 0)),
  );
};

const judgePlan = function* judgePlan(
  rows: readonly RowSeed[],
  plan: JudgedPlan,
  basis: JudgementBasis,
): DryRunWork<JudgedOutcome> {
  return { ...plan, createdBesideAnOldCopy: yield* eventsCreatedBesideOldCopies(rows, plan, basis) };
};

const checksOfEvent = (
  row: RowSeed,
  plan: JudgedOutcome,
  basis: JudgementBasis,
): readonly CheckCode[] => {
  if (!row.event) {
    return [];
  }
  const { id } = row.event;
  const creates = plan.createsOf(id);
  const holders = untouchedHoldersOf(id, plan, basis);
  if (plan.actionOf(row.key) === "create") {
    if (
      creates > 1
      || plan.createdBesideAnOldCopy.has(id)
      || holders.some(({ facts }) => facts.has("copy_present"))
    ) {
      return ["duplicate_copy"];
    }
    return [];
  }
  const covered = creates > 0
    || plan.pairsEvent(id)
    || holders.some((holder) => !wasNotSeen(holder));
  if (row.facts.has("in_source") && !covered) {
    return ["missed_create"];
  }
  return [];
};

const checksOfCopy = (
  row: RowSeed,
  plan: JudgedPlan,
  basis: JudgementBasis,
): readonly CheckCode[] => {
  const permitted = isPermittedCopyDelete(row, basis);
  const deletes = plan.actionOf(row.key) === "delete";
  if (deletes && !permitted) {
    return ["unsafe_delete"];
  }
  if (!deletes && permitted && row.setAside !== "duplicateDeleteId") {
    return ["missed_delete"];
  }
  return [];
};

const checksOfKind = (
  row: RowSeed,
  plan: JudgedOutcome,
  basis: JudgementBasis,
): readonly CheckCode[] => {
  if (row.mapping) {
    return checksOfMapping(row, plan, basis);
  }
  if (row.event) {
    return checksOfEvent(row, plan, basis);
  }
  return checksOfCopy(row, plan, basis);
};

const checksOf = (
  row: RowSeed,
  plan: JudgedOutcome,
  basis: JudgementBasis,
): readonly CheckCode[] => {
  const codes = checksOfKind(row, plan, basis);
  if (plan.writesAtAnotherTime(row, basis.index)) {
    return [...codes, "wrong_time"];
  }
  return codes;
};

export { checksOf, judgePlan, judgeableKitPlan, judgeableLivePlan };
export type { JudgedOutcome, JudgedPlan, JudgementBasis };
