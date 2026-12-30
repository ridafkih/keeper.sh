import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { EventLeftOutBy, RowFact } from "../../../src/dry-run/contract";
import {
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
} from "../../../src/dry-run/record/vocabulary";

const textOf = (path: string): string =>
  readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");

const decision = textOf("../../../../../docs/decisions/0019-sync-shadow-dry-run.md");
const guide = decision.slice(
  decision.indexOf("### How to read a row"),
  decision.indexOf("## Differences to expect"),
);
const documented = new Set([...guide.matchAll(/`([^`]+)`/g)].map(([, name]) => name));

const encodedKeys = [
  ...textOf("../../../src/dry-run/record/encode-row.ts").matchAll(/\[\s*"([a-z]{1,2})",/g),
].map(([, key]) => key);

const facts = {
  availability_folded: true,
  baseline_unknown: true,
  behind_aggregate: true,
  copy_covered: true,
  copy_present: true,
  copy_shared: true,
  in_aggregate: true,
  in_requested: true,
  in_source: true,
  match_exact: true,
  match_legacy_uid: true,
  source_beyond_window: true,
  source_hash_unknown: true,
  source_mapped: true,
  source_present: true,
  source_verified: true,
  uid_claimed: true,
  withheld: true,
} satisfies Record<RowFact, true>;

const leftOutReasons = {
  missing_uid: true,
  native_duplicate: true,
  native_duplicate_in_series: true,
  over_budget_series: true,
  sync_policy: true,
} satisfies Record<EventLeftOutBy, true>;

describe("the guide to the logged rows", () => {
  it.each([
    ["row key", encodedKeys],
    ["fact", Object.keys(facts)],
    ["reason to leave an event out", Object.keys(leftOutReasons)],
    ["live action", liveActions],
    ["live reason", liveReasons],
    ["live step", liveStepNames],
    ["end state", liveEndStates],
    ["kit action", kitActions],
    ["set-aside cause", setAsideCauses],
    ["cause of an undecidable row", undecidableCauses],
    ["text field", contentFields],
    ["safety check", checkCodes],
    ["label", labels],
  ])("explains every %s", (_name, names) => {
    expect(names.length).toBeGreaterThan(2);
    expect(names.filter((name) => !documented.has(name ?? ""))).toEqual([]);
  });
});
