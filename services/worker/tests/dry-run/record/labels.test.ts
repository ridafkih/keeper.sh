import { describe, expect, it } from "vitest";
import type { LabelEvidence } from "../../../src/dry-run/record/labels";
import { labelOf } from "../../../src/dry-run/record/labels";
import type { KitAction, LiveAction } from "../../../src/dry-run/record/vocabulary";
import { labels } from "../../../src/dry-run/record/vocabulary";

const evidenceOf = (
  liveAction: LiveAction,
  kitAction: KitAction,
  changes: Partial<LabelEvidence> = {},
): LabelEvidence => ({
  kitAction,
  kitCause: null,
  kitPairedAnotherEvent: false,
  kitPlansAnotherTime: false,
  liveAction,
  liveReasons: [],
  sourceChanged: false,
  ...changes,
});

const cases: readonly (readonly [LabelEvidence, string])[] = [
  [evidenceOf("delete", "none", { kitCause: "duplicateIdentity" }), "set_aside"],
  [evidenceOf("none", "none", { kitCause: "duplicateDeleteId" }), "set_aside"],
  [evidenceOf("none", "none", { kitCause: "invalidTime" }), "set_aside"],
  [evidenceOf("none", "none", { kitCause: "ambiguousCopy" }), "set_aside"],
  [evidenceOf("write", "none", { kitCause: "kit_refused" }), "undecidable"],
  [evidenceOf("none", "none", { kitCause: "kit_failed" }), "undecidable"],
  [evidenceOf("none", "none"), "same"],
  [evidenceOf("none", "unresolved"), "same"],
  [evidenceOf("create", "create"), "same"],
  [evidenceOf("delete", "delete"), "same"],
  [evidenceOf("write", "update"), "same"],
  [evidenceOf("write", "recreate"), "same"],
  [evidenceOf("write", "replace"), "same"],
  [evidenceOf("write", "conflict", { liveReasons: ["copy_content"] }), "drift_only"],
  [evidenceOf("write", "conflict", { liveReasons: ["copy_time", "copy_availability"] }), "drift_only"],
  [
    evidenceOf("write", "conflict", { liveReasons: ["local_changed", "copy_content"] }),
    "drift_blocks_source_edit",
  ],
  [
    evidenceOf("write", "conflict", { liveReasons: ["reidentified"], sourceChanged: true }),
    "drift_blocks_source_edit",
  ],
  [evidenceOf("write", "conflict", { liveReasons: ["copy_content", "reidentified"] }), "drift_only"],
  [
    evidenceOf("write", "conflict", {
      liveReasons: ["copy_content", "reidentified"],
      sourceChanged: true,
    }),
    "drift_blocks_source_edit",
  ],
  [evidenceOf("none", "none", { kitCause: "not_mapped" }), "undecidable"],
  [evidenceOf("write", "update", { kitPlansAnotherTime: true }), "different_time"],
  [evidenceOf("create", "create", { kitPlansAnotherTime: true }), "different_time"],
  [evidenceOf("write", "conflict", { liveReasons: ["copy_missing"] }), "live_only"],
  [evidenceOf("bookkeeping", "update", { sourceChanged: true }), "lost_edit"],
  [evidenceOf("bookkeeping", "none"), "live_bookkeeping"],
  [evidenceOf("bookkeeping", "none", { sourceChanged: true }), "different_action"],
  [evidenceOf("bookkeeping", "update"), "kit_only"],
  [evidenceOf("write", "update", { kitPairedAnotherEvent: true }), "different_pairing"],
  [evidenceOf("write", "none"), "live_only"],
  [evidenceOf("create", "none"), "live_only"],
  [evidenceOf("delete", "conflict"), "live_only"],
  [evidenceOf("none", "create"), "kit_only"],
  [evidenceOf("none", "delete"), "kit_only"],
  [evidenceOf("write", "delete"), "different_action"],
  [evidenceOf("delete", "update"), "different_action"],
  [evidenceOf("create", "recreate"), "different_action"],
];

describe("labelOf", () => {
  it.each(cases)("labels %j as %s", (evidence, expected) => {
    expect(labelOf(evidence)).toBe(expected);
  });

  it("has a case for every label", () => {
    expect(new Set(cases.map(([, label]) => label))).toEqual(new Set(labels));
  });
});
