import type { KitAction, Label, LiveAction, LiveReason } from "./vocabulary";
import { setAsideCauses, undecidableCauses } from "./vocabulary";

interface LabelEvidence {
  readonly liveAction: LiveAction;
  readonly liveReasons: readonly LiveReason[];
  readonly kitAction: KitAction;
  readonly kitCause: string | null;
  readonly kitPairedAnotherEvent: boolean;
  readonly sourceChanged: boolean;
}

const setAsideCauseSet: ReadonlySet<string> = new Set(setAsideCauses);
const undecidableCauseSet: ReadonlySet<string> = new Set(undecidableCauses);
const kitWrites: ReadonlySet<KitAction> = new Set(["update", "recreate", "replace"]);
const kitInactions: ReadonlySet<KitAction> = new Set(["none", "conflict", "unresolved"]);
const driftReasons: ReadonlySet<LiveReason> = new Set([
  "copy_content",
  "copy_availability",
  "copy_time",
]);
const sourceEditReasons: ReadonlySet<LiveReason> = new Set(["local_changed", "reidentified"]);

const labelOfConflictingWrite = (reasons: readonly LiveReason[]): Label => {
  if (reasons.length > 0 && reasons.every((reason) => driftReasons.has(reason))) {
    return "drift_only";
  }
  if (reasons.some((reason) => sourceEditReasons.has(reason))) {
    return "drift_blocks_source_edit";
  }
  return "live_only";
};

const labelOfBookkeeping = (evidence: LabelEvidence): Label => {
  const { kitAction, sourceChanged } = evidence;
  if (sourceChanged && kitWrites.has(kitAction)) {
    return "lost_edit";
  }
  if (!sourceChanged && kitInactions.has(kitAction)) {
    return "live_bookkeeping";
  }
  if (kitInactions.has(kitAction)) {
    return "different_action";
  }
  return "kit_only";
};

const labelOfLiveWrite = (evidence: LabelEvidence): Label => {
  const { kitAction, kitPairedAnotherEvent, liveReasons } = evidence;
  if (kitAction === "conflict") {
    return labelOfConflictingWrite(liveReasons);
  }
  if (kitInactions.has(kitAction)) {
    return "live_only";
  }
  if (!kitWrites.has(kitAction)) {
    return "different_action";
  }
  if (kitPairedAnotherEvent) {
    return "different_pairing";
  }
  return "same";
};

const labelOf = (evidence: LabelEvidence): Label => {
  const { kitAction, kitCause, liveAction } = evidence;
  if (kitCause !== null && setAsideCauseSet.has(kitCause)) {
    return "set_aside";
  }
  if (kitCause !== null && undecidableCauseSet.has(kitCause)) {
    return "undecidable";
  }
  if (liveAction === "bookkeeping") {
    return labelOfBookkeeping(evidence);
  }
  if (liveAction === "write") {
    return labelOfLiveWrite(evidence);
  }
  const kitActs = !kitInactions.has(kitAction);
  if (liveAction === "none") {
    if (kitActs) {
      return "kit_only";
    }
    return "same";
  }
  if (!kitActs) {
    return "live_only";
  }
  if (liveAction === kitAction) {
    return "same";
  }
  return "different_action";
};

export { labelOf };
export type { LabelEvidence };
