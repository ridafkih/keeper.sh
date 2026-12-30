import { describe, expect, it } from "vitest";
import type { PlannedKit, Scenario } from "./record-fixture";
import {
  HOUR_MS,
  asOf,
  copyOf,
  eventOf,
  mappingOf,
  recordScenario,
  requestedWindow,
  rowOfEvent,
  rowOfMapping,
  sourceId,
  uuidOf,
} from "./record-fixture";

const original = eventOf(1);
const mapping = mappingOf(original, 1);
const editedRun: Scenario = {
  events: [{ ...original, summary: "edited" }],
  mappings: [mapping],
  remotes: [copyOf(mapping)],
};

const withCatalog = (
  change: (catalog: PlannedKit["catalog"]) => Partial<PlannedKit["catalog"]>,
) => (kit: PlannedKit): PlannedKit => ({
  ...kit,
  catalog: { ...kit.catalog, ...change(kit.catalog) },
});

const onlyOf = <Item>(items: readonly Item[]): Item => {
  const [item] = items;
  if (!item || items.length !== 1) {
    throw new Error(`expected one item, got ${items.length}`);
  }
  return item;
};

describe("joining the kit plan to the rows", () => {
  it("reads a delete and a create of one mapping as a replacement", async () => {
    const kits: PlannedKit[] = [];
    await recordScenario({ events: [original] }, (kit) => {
      kits.push(kit);
      return kit;
    });
    const { creations } = onlyOf(kits).catalog;
    const record = await recordScenario(
      { mappings: [mapping], remotes: [copyOf(mapping)] },
      withCatalog(() => ({ creations })),
    );
    expect(rowOfMapping(record, 1)).toMatchObject({ kp: "replace", kr: "sourceIsNew", x: "different_action" });
    expect(record.summary["dry_run.kit_plan_unaccounted"]).toBe(0);
  });

  it("reads a planned replacement as a write of its copy", async () => {
    const record = await recordScenario(editedRun, withCatalog(({ updates }) => {
      const { explanation, ...update } = onlyOf(updates);
      if (!explanation) {
        throw new Error("the update was not explained");
      }
      return {
        replacements: [{
          ...update,
          explanation: { ...explanation, cause: "representationChanged" as const },
          recreateIdempotencyKey: { kind: "idempotencyKey" as const, value: "again" },
          retireHandle: { kind: "deleteHandle" as const, value: mapping.deleteIdentifier },
        }],
        updates: [],
      };
    }));
    expect(rowOfMapping(record, 1)).toMatchObject({
      kp: "replace",
      kr: "representationChanged",
      x: "same",
    });
    expect(record.summary).toMatchObject({
      "dry_run.kit.replace": 1,
      "dry_run.kit_plan_unaccounted": 0,
    });
  });

  it("counts a planned write that no row explains", async () => {
    const record = await recordScenario({ events: [original] }, withCatalog(({ creations }) => {
      const { explanation: _left, ...unexplained } = onlyOf(creations);
      return { creations: [unexplained] };
    }));
    expect(record.summary["dry_run.kit_plan_unaccounted"]).toBe(1);
    expect(rowOfEvent(record, original.id)).toMatchObject({ ck: ["missed_create"], x: "live_only" });
  });

  it("counts two plans for one copy", async () => {
    const record = await recordScenario(editedRun, withCatalog(({ updates }) => ({
      updates: [...updates, ...updates],
    })));
    expect(record.summary["dry_run.kit_plan_unaccounted"]).toBe(1);
  });

  it("counts a plan for a copy it was never given", async () => {
    const record = await recordScenario(editedRun, withCatalog(({ updates }) => ({
      updates: updates.map((update) => ({
        ...update,
        target: { ...update.target, value: uuidOf("mapping", 404) },
      })),
    })));
    expect(record.summary["dry_run.kit_plan_unaccounted"]).toBe(1);
  });

  it("names the source event the kit paired when live paired another", async () => {
    const other = uuidOf("event", 2);
    const record = await recordScenario(editedRun, withCatalog(({ updates }) => ({
      updates: updates.map((update) => {
        if (!update.explanation) {
          throw new Error("the update was not explained");
        }
        return {
          ...update,
          explanation: { ...update.explanation, sourceId: { ...update.explanation.sourceId, value: other } },
        };
      }),
    })));
    expect(rowOfMapping(record, 1)).toMatchObject({ ke: other, kp: "update", x: "different_pairing" });
  });

  it("joins the occurrences of one series to the conflicts that hold them, in time order", async () => {
    const series = uuidOf("event", 50);
    const [first, second] = [1, 2].map((ordinal) => ({
      ...eventOf(ordinal),
      eventStateId: series,
    }));
    if (!first || !second) {
      throw new Error("the series needs two occurrences");
    }
    const mappings = [mappingOf(first, 1), mappingOf(second, 2)];
    const later = [first, second].map((event, position) => ({
      ...event,
      endTime: new Date(event.endTime.getTime() + 72 * HOUR_MS),
      id: uuidOf("event", 900 + position),
      startTime: new Date(event.startTime.getTime() + 72 * HOUR_MS),
    }));
    const record = await recordScenario({
      events: later.toReversed(),
      mappings,
      remotes: mappings.map((held) => copyOf(held, { editableContentHash: "other" })),
    });
    expect([1, 2].map((ordinal) => rowOfMapping(record, ordinal))).toMatchObject([
      { kp: "conflict", le: uuidOf("event", 900), x: "drift_blocks_source_edit" },
      { kp: "conflict", le: uuidOf("event", 901), x: "drift_blocks_source_edit" },
    ]);
    expect(rowOfMapping(record, 1).ke).toBeUndefined();
    expect(rowOfMapping(record, 2).ke).toBeUndefined();
    expect(rowOfEvent(record, uuidOf("event", 900))).toMatchObject({ kp: "none", x: "same" });
    expect(record.summary["dry_run.zero_counts_omitted"]).toBe(true);
    expect(Object.keys(record.summary).filter((name) => name.startsWith("dry_run.checks."))).toEqual([]);
  });

  it("reports why the kit left a row unresolved", async () => {
    const record = await recordScenario({
      mappings: [mapping],
      remotes: [copyOf(mapping)],
      sources: [{
        recordedAt: asOf,
        sourceCalendarId: sourceId,
        window: { ...requestedWindow, timeMin: new Date(mapping.endTime.getTime() + HOUR_MS) },
      }],
    });
    expect(rowOfMapping(record, 1)).toMatchObject({ kp: "unresolved", kr: "outsideProvenCoverage", x: "same" });
    expect(record.summary["dry_run.kit_unresolved_unaccounted"]).toBe(0);
  });
});
