import type { MaterializedSyncableEvent } from "@keeper.sh/calendar";
import { describe, expect, it } from "vitest";
import type { RowFact, RowKey, RowSeed } from "../../../src/dry-run/contract";
import { indexRows } from "../../../src/dry-run/record/row-index";
import type { JudgedPlan } from "../../../src/dry-run/record/safety-checks";
import { checksOf, judgePlan } from "../../../src/dry-run/record/safety-checks";
import { checkCodes } from "../../../src/dry-run/record/vocabulary";
import { HOUR_MS, copyOf, eventOf, finished, mappingOf, uuidOf } from "./record-fixture";

type PlannedAction = ReturnType<JudgedPlan["actionOf"]>;

const event = eventOf(1);
const mapping = mappingOf(event, 1);
const steadyFacts: readonly RowFact[] = [
  "in_requested",
  "in_source",
  "in_aggregate",
  "source_present",
  "source_mapped",
  "source_verified",
  "copy_covered",
  "copy_present",
  "match_exact",
];

const factsWithout = (...left: RowFact[]): ReadonlySet<RowFact> =>
  new Set(steadyFacts.filter((fact) => !left.includes(fact)));

const mappingRow = (changes: Partial<RowSeed> = {}): RowSeed => ({
  copyExpected: "copy",
  copyObserved: "copy",
  drifted: [],
  event,
  eventBeyondWindow: null,
  facts: factsWithout(),
  key: `mapping:${mapping.id}`,
  leftOutBy: null,
  mapping,
  remote: copyOf(mapping),
  setAside: null,
  sourceBaseline: "source",
  sourceObserved: "source",
  ...changes,
});
const orphanRow = (changes: Partial<RowSeed> = {}): RowSeed =>
  mappingRow({ event: null, facts: factsWithout("source_present"), sourceObserved: null, ...changes });
const unlinkedRowReadBeyondItsWindow = (eventBeyondWindow: MaterializedSyncableEvent): RowSeed =>
  orphanRow({
    eventBeyondWindow,
    facts: new Set([
      ...factsWithout("source_present", "source_mapped", "source_verified"),
      "source_beyond_window",
    ]),
  });
const eventRow = (facts: readonly RowFact[] = ["in_requested", "in_source", "source_present"]): RowSeed =>
  mappingRow({
    copyExpected: null,
    copyObserved: null,
    facts: new Set(facts),
    key: `event:${event.id}`,
    mapping: null,
    remote: null,
    sourceBaseline: null,
  });
const copyRow = (facts: readonly RowFact[]): RowSeed =>
  mappingRow({
    event: null,
    facts: new Set(["copy_present", ...facts]),
    key: "copy:0",
    mapping: null,
    sourceBaseline: null,
    sourceObserved: null,
  });

interface Judgement {
  readonly action: PlannedAction;
  readonly creates?: number;
  readonly pairs?: string;
  readonly readWholeWindow?: boolean;
  readonly beside?: readonly RowSeed[];
  readonly atAnotherTime?: boolean;
}

const judge = (row: RowSeed, judgement: Judgement): readonly string[] => {
  const actionOf = (key: RowKey): PlannedAction => {
    if (key === row.key) {
      return judgement.action;
    }
    return "none";
  };
  const plan: JudgedPlan = {
    actionOf,
    covers: () => true,
    createsOf: () => judgement.creates ?? 0,
    pairedEventOf: (key) => {
      if (key === row.key) {
        return judgement.pairs ?? null;
      }
      return null;
    },
    pairsEvent: (id) => id === judgement.pairs,
    writesAtAnotherTime: () => judgement.atAnotherTime ?? false,
  };
  const rows = [row, ...judgement.beside ?? []];
  const index = finished(indexRows(rows));
  const basis = { index, readWholeWindow: judgement.readWholeWindow ?? true };
  return checksOf(row, finished(judgePlan(rows, plan, basis)), basis);
};

const editedRow = mappingRow({ sourceObserved: "edited" });
const missingCopyRow = mappingRow({ facts: factsWithout("copy_present", "match_exact"), remote: null });

const movedAwayRow = (...added: RowFact[]): RowSeed => {
  const moved = { ...mapping, id: uuidOf("mapping", 2), syncEventId: uuidOf("event", 700) };
  return orphanRow({
    facts: new Set([...factsWithout("source_present"), ...added]),
    key: `mapping:${moved.id}`,
    mapping: {
      ...moved,
      endTime: new Date(mapping.endTime.getTime() + 60_000),
      startTime: new Date(mapping.startTime.getTime() + 60_000),
    },
  });
};
const sharingRow = mappingRow({
  facts: new Set([...factsWithout(), "copy_shared"]),
  key: `mapping:${uuidOf("mapping", 3)}`,
  mapping: { ...mapping, id: uuidOf("mapping", 3), syncEventId: uuidOf("event", 3) },
});

const cases: readonly (readonly [string, RowSeed, Judgement, readonly string[]])[] = [
  ["a steady copy left alone", mappingRow(), { action: "none" }, []],
  ["a steady copy deleted", mappingRow(), { action: "delete" }, ["unsafe_delete"]],
  ["a steady copy written", mappingRow(), { action: "write", pairs: event.id }, ["pointless_write"]],
  [
    "a drifted copy written",
    mappingRow({ drifted: ["content"] }),
    { action: "write", pairs: event.id },
    [],
  ],
  ["a source edit written", editedRow, { action: "write", pairs: event.id }, []],
  ["a source edit ignored", editedRow, { action: "none" }, ["missed_edit"]],
  ["a source edit held by a conflict", editedRow, { action: "conflict" }, []],
  [
    "a source edit outside the source window",
    mappingRow({ facts: factsWithout("in_source"), sourceObserved: "edited" }),
    { action: "none" },
    [],
  ],
  [
    "an event that moved into its source window ignored",
    mappingRow({
      event: eventOf(40),
      facts: factsWithout("in_source"),
      sourceObserved: "edited",
    }),
    { action: "none" },
    ["missed_edit"],
  ],
  [
    "an absent source kept although its copy was not listed",
    orphanRow({ facts: factsWithout("source_present", "copy_present", "match_exact"), remote: null }),
    { action: "none" },
    ["missed_delete"],
  ],
  [
    "a withheld series of a mapping without a source kept",
    orphanRow({
      facts: new Set([...factsWithout("source_present", "source_mapped"), "withheld"]),
    }),
    { action: "none" },
    [],
  ],
  ["a missing copy ignored", missingCopyRow, { action: "none" }, ["missed_create"]],
  ["a missing copy recreated", missingCopyRow, { action: "recreate", creates: 1, pairs: event.id }, []],
  [
    "a missing copy the read did not cover",
    mappingRow({ facts: factsWithout("copy_covered", "copy_present"), remote: null }),
    { action: "none" },
    [],
  ],
  [
    "a present copy recreated",
    mappingRow({ sourceObserved: "edited" }),
    { action: "recreate", creates: 1, pairs: event.id },
    ["duplicate_copy"],
  ],
  [
    "a missing copy recreated twice",
    missingCopyRow,
    { action: "recreate", creates: 2, pairs: event.id },
    ["duplicate_copy"],
  ],
  ["an absent source deleted", orphanRow(), { action: "delete" }, []],
  ["an absent source kept", orphanRow(), { action: "none" }, ["missed_delete"]],
  [
    "an absent source of an unverified window deleted",
    orphanRow({ facts: factsWithout("source_present", "source_verified", "in_source") }),
    { action: "delete" },
    ["unsafe_delete"],
  ],
  [
    "a withheld series deleted",
    orphanRow({ facts: new Set([...factsWithout("source_present"), "withheld"]) }),
    { action: "delete" },
    ["unsafe_delete"],
  ],
  [
    "an absent event outside its source window deleted",
    orphanRow({ facts: factsWithout("source_present", "in_source") }),
    { action: "delete" },
    ["unsafe_delete"],
  ],
  [
    "a copy outside the requested window deleted",
    mappingRow({ facts: factsWithout("in_requested") }),
    { action: "delete" },
    [],
  ],
  [
    "a copy outside the requested window kept",
    mappingRow({ facts: factsWithout("in_requested") }),
    { action: "none" },
    ["missed_delete"],
  ],
  [
    "a copy of an unmapped source deleted",
    orphanRow({ facts: factsWithout("source_present", "source_mapped", "in_source") }),
    { action: "delete" },
    [],
  ],
  [
    "a copy of an unmapped source kept",
    orphanRow({ facts: factsWithout("source_present", "source_mapped", "in_source") }),
    { action: "none" },
    ["missed_delete"],
  ],
  [
    "a source edit written at another time",
    editedRow,
    { action: "write", atAnotherTime: true, pairs: event.id },
    ["wrong_time"],
  ],
  [
    "a source edit ignored when no source hash was ever stored",
    mappingRow({ sourceBaseline: null, sourceObserved: "edited" }),
    { action: "none" },
    [],
  ],
  [
    "a new event created while its series keeps a copy without a source",
    eventRow(),
    { action: "create", beside: [movedAwayRow()], creates: 1 },
    ["duplicate_copy"],
  ],
  [
    "a new event created while a withheld series keeps its copy",
    eventRow(),
    { action: "create", beside: [movedAwayRow("withheld")], creates: 1 },
    [],
  ],
  [
    "the copy of an event that was read, deleted because its mapping never stored a source",
    unlinkedRowReadBeyondItsWindow(event),
    { action: "delete" },
    ["unsafe_delete"],
  ],
  [
    "the old copy of an event that moved, deleted because its mapping never stored a source",
    unlinkedRowReadBeyondItsWindow({ ...event, startTime: new Date(event.startTime.getTime() - HOUR_MS) }),
    { action: "delete" },
    [],
  ],
  [
    "a shared copy deleted while another mapping keeps it",
    orphanRow({ facts: new Set([...factsWithout("source_present"), "copy_shared"]) }),
    { action: "delete", beside: [sharingRow] },
    ["unsafe_delete"],
  ],
  ["a new event created", eventRow(), { action: "create", creates: 1 }, []],
  ["a new event ignored", eventRow(), { action: "none" }, ["missed_create"]],
  ["a new event outside its source window ignored", eventRow(["in_requested"]), { action: "none" }, []],
  ["a new event paired with a mapping", eventRow(), { action: "none", pairs: event.id }, []],
  ["a new event created twice", eventRow(), { action: "create", creates: 2 }, ["duplicate_copy"]],
  [
    "an event created although its copy is there",
    eventRow(),
    { action: "create", beside: [mappingRow()], creates: 1 },
    ["duplicate_copy"],
  ],
  ["an unclaimed copy inside the coverage deleted", copyRow(["in_aggregate"]), { action: "delete" }, []],
  ["an unclaimed copy inside the coverage kept", copyRow(["in_aggregate"]), { action: "none" }, ["missed_delete"]],
  ["an unclaimed copy behind the coverage deleted", copyRow(["behind_aggregate"]), { action: "delete" }, []],
  [
    "a copy behind the coverage with a claimed uid deleted",
    copyRow(["behind_aggregate", "uid_claimed"]),
    { action: "delete" },
    ["unsafe_delete"],
  ],
  ["an unclaimed copy past the coverage deleted", copyRow([]), { action: "delete" }, ["unsafe_delete"]],
  ["an unclaimed copy past the coverage kept", copyRow([]), { action: "none" }, []],
  [
    "an unclaimed copy deleted after a targeted read",
    copyRow(["in_aggregate"]),
    { action: "delete", readWholeWindow: false },
    ["unsafe_delete"],
  ],
];

describe("checksOf", () => {
  it.each(cases)("judges %s", (_name, row, judgement, expected) => {
    expect(judge(row, judgement)).toEqual(expected);
  });

  it("calls it pointless to write another event over the one in the same slot", () => {
    const orphan = orphanRow();
    const sameSlot = { ...eventRow(), event: { ...event, id: uuidOf("event", 900) } };
    const renamed: RowSeed = { ...sameSlot, key: `event:${uuidOf("event", 900)}`, sourceObserved: "source" };
    expect(judge(orphan, { action: "write", beside: [renamed], pairs: uuidOf("event", 5) }))
      .toEqual(["pointless_write"]);
  });

  it("has a case that raises every code and a case that raises none", () => {
    const raised = cases.flatMap((scenario) => scenario[3]);
    expect(new Set(raised)).toEqual(new Set(checkCodes));
    expect(cases.some((scenario) => scenario[3].length === 0)).toBe(true);
  });
});
