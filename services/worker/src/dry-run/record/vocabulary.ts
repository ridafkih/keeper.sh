const liveActions = ["none", "create", "write", "delete", "bookkeeping"] as const;
type LiveAction = (typeof liveActions)[number];

const liveReasons = [
  "local_changed",
  "copy_missing",
  "copy_content",
  "copy_availability",
  "copy_time",
  "reidentified",
  "left_window",
  "source_absent",
  "source_unmapped",
  "unclaimed_copy",
  "delete_id_learned",
  "identity_learned",
] as const;
type LiveReason = (typeof liveReasons)[number];

const contentFields = ["title", "description", "location", "all_day"] as const;
type ContentField = (typeof contentFields)[number];

const liveStepNames = ["update", "delete", "add", "flush", "undo"] as const;
type LiveStepName = (typeof liveStepNames)[number];
type LiveStep = readonly [
  step: LiveStepName,
  succeeded: boolean,
  status: number | null,
  reason: string | null,
];

const liveEndStates = [
  "unchanged",
  "done",
  "old_copy_kept",
  "no_copy",
  "duplicate_possible",
  "not_attempted",
  "already_gone",
  "unknown",
] as const;
type LiveEndState = (typeof liveEndStates)[number];

const kitActions = [
  "none",
  "create",
  "update",
  "recreate",
  "replace",
  "delete",
  "conflict",
  "unresolved",
] as const;
type KitAction = (typeof kitActions)[number];

const checkCodes = [
  "unsafe_delete",
  "missed_delete",
  "missed_create",
  "missed_edit",
  "pointless_write",
  "duplicate_copy",
  "wrong_time",
] as const;
type CheckCode = (typeof checkCodes)[number];

const labels = [
  "set_aside",
  "undecidable",
  "same",
  "drift_only",
  "drift_blocks_source_edit",
  "lost_edit",
  "live_bookkeeping",
  "different_pairing",
  "different_time",
  "live_only",
  "kit_only",
  "different_action",
] as const;
type Label = (typeof labels)[number];

const undecidableCauses = ["kit_refused", "kit_failed", "not_mapped"] as const;
type UndecidableCause = (typeof undecidableCauses)[number];

const setAsideCauses = [
  "duplicateIdentity",
  "duplicateDeleteId",
  "invalidTime",
  "ambiguousCopy",
] as const;

export {
  checkCodes,
  contentFields,
  kitActions,
  labels,
  liveActions,
  liveEndStates,
  liveReasons,
  liveStepNames,
  setAsideCauses,
  undecidableCauses,
};
export type {
  CheckCode,
  ContentField,
  KitAction,
  Label,
  LiveAction,
  LiveEndState,
  LiveReason,
  LiveStep,
  LiveStepName,
  UndecidableCause,
};
