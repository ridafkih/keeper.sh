import type { RowKey, RowSeed } from "../contract";
import type { KitPlan } from "./kit-plan";
import type { LivePlan } from "./live-plan";
import type { RowIndex } from "./row-index";
import { epochSeconds } from "./safe-values";
import type { CheckCode } from "./vocabulary";

type JudgedAction = "none" | "conflict" | "create" | "recreate" | "write" | "delete";

interface JudgedPlan {
  readonly actionOf: (key: RowKey) => JudgedAction;
  readonly pairedEventOf: (key: RowKey) => string | null;
  readonly pairsEvent: (eventId: string) => boolean;
  readonly createsOf: (eventId: string) => number;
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
  createsOf: (eventId) => plan.createsByEvent.get(eventId) ?? 0,
  pairedEventOf: (key) => plan.rows.get(key)?.pairedEventId ?? null,
  pairsEvent: (eventId) => plan.pairedEvents.has(eventId),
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
  createsOf: (eventId) => plan.createsByEvent.get(eventId) ?? 0,
  pairedEventOf: (key) => plan.rows.get(key)?.pairedEventId ?? null,
  pairsEvent: (eventId) => plan.pairedEvents.has(eventId),
});

const leavesTheCopyAlone = (action: JudgedAction): boolean =>
  action === "none" || action === "conflict";

const isPermittedMappingDelete = ({ facts }: RowSeed): boolean => {
  if (!facts.has("in_requested")) {
    return true;
  }
  if (facts.has("source_present")) {
    return false;
  }
  if (!facts.has("source_mapped")) {
    return true;
  }
  return facts.has("in_source") && facts.has("source_verified") && !facts.has("withheld");
};

const isPermittedCopyDelete = ({ facts }: RowSeed, basis: JudgementBasis): boolean =>
  basis.readWholeWindow
  && (facts.has("in_aggregate") || facts.has("behind_aggregate") && !facts.has("uid_claimed"));

const isProvenMissing = ({ facts }: RowSeed): boolean =>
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

const keepsItsSlot = (row: RowSeed): boolean =>
  row.event === null
  || row.mapping !== null
    && epochSeconds(row.event.startTime) === epochSeconds(row.mapping.startTime)
    && epochSeconds(row.event.endTime) === epochSeconds(row.mapping.endTime);

const isPointlessWrite = (
  row: RowSeed,
  represented: string | null,
  basis: JudgementBasis,
): boolean => {
  if (row.drifted.length > 0 || isProvenMissing(row)) {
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
  if (!row.facts.has("in_source") || action === "conflict" || isProvenMissing(row)) {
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
  && isProvenMissing(row)
  && row.facts.has("in_source")
  && row.facts.has("in_requested");

const missesADelete = (
  row: RowSeed,
  action: JudgedAction,
  represented: string | null,
): boolean => {
  if (!leavesTheCopyAlone(action) || !isPermittedMappingDelete(row) || isProvenMissing(row)) {
    return false;
  }
  return !row.facts.has("in_requested") || represented === null;
};

const checksOfMapping = (
  row: RowSeed,
  plan: JudgedPlan,
  basis: JudgementBasis,
): readonly CheckCode[] => {
  const action = plan.actionOf(row.key);
  const represented = representedEventOf(row, plan, basis);
  if (action === "delete") {
    if (isPermittedMappingDelete(row)) {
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

const checksOfEvent = (
  row: RowSeed,
  plan: JudgedPlan,
  basis: JudgementBasis,
): readonly CheckCode[] => {
  if (!row.event) {
    return [];
  }
  const { id } = row.event;
  const creates = plan.createsOf(id);
  const holders = untouchedHoldersOf(id, plan, basis);
  if (plan.actionOf(row.key) === "create") {
    if (creates > 1 || holders.some(({ facts }) => facts.has("copy_present"))) {
      return ["duplicate_copy"];
    }
    return [];
  }
  const covered = creates > 0
    || plan.pairsEvent(id)
    || holders.some((holder) => !isProvenMissing(holder));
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

const checksOf = (
  row: RowSeed,
  plan: JudgedPlan,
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

export { checksOf, judgeableKitPlan, judgeableLivePlan };
export type { JudgedPlan, JudgementBasis };
