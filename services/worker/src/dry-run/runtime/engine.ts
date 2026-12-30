import type { Plan } from "@keeper.sh/sync-reconcile";
import {
  catalogTranslation,
  planUnitWithReconciliation,
  translateDestinationSync,
} from "@keeper.sh/sync-shadow";
import type { Catalog, ShadowOptions, TranslationUnit } from "@keeper.sh/sync-shadow";
import type { DryRunWork, KitRun, MappedRun } from "../contract";
import { mapRunCapture } from "../input";
import {
  composeLiveOnlyRecord,
  composeRunRecord,
  composeStatusRecord,
  createFingerprinter,
} from "../record";
import type { DryRunEngine } from "./engine-contract";
import { errorNameOf } from "./error-name";

type PlannedUnits = ReadonlyMap<TranslationUnit, () => Plan>;

const attemptPlan = (unit: TranslationUnit): (() => Plan) => {
  try {
    const plan = planUnitWithReconciliation(unit);
    return () => plan;
  } catch (error) {
    return () => {
      throw error;
    };
  }
};

const planAlready =
  (planned: PlannedUnits) =>
  (unit: TranslationUnit): Plan => {
    const planOfUnit = planned.get(unit);
    if (!planOfUnit) {
      return planUnitWithReconciliation(unit);
    }
    return planOfUnit();
  };

const describeCatalog = (catalog: Catalog): KitRun => {
  if (catalog.kind === "cataloged") {
    return { kind: "planned", catalog };
  }
  if (catalog.kind === "notTranslated") {
    return { kind: "refused", reason: catalog.reason };
  }
  return { kind: "refused", reason: catalog.kind };
};

const planUnitsApart = function* planUnitsApart(mapped: MappedRun): DryRunWork<KitRun> {
  const options: ShadowOptions = { ...mapped.options, plan: planUnitWithReconciliation };
  const translation = translateDestinationSync(mapped.input, options);
  yield;
  const planned = new Map<TranslationUnit, () => Plan>();
  if (translation.kind === "translated") {
    for (const unit of translation.units) {
      planned.set(unit, attemptPlan(unit));
      yield;
    }
  }
  return describeCatalog(catalogTranslation(translation, { ...options, plan: planAlready(planned) }));
};

const planMappedRun = function* planMappedRun(mapped: MappedRun): DryRunWork<KitRun> {
  try {
    return yield* planUnitsApart(mapped);
  } catch (error) {
    return { kind: "failed", errorName: errorNameOf(error) };
  }
};

const dryRunEngine: DryRunEngine = {
  composeLiveOnlyRecord,
  composeRunRecord,
  composeStatusRecord,
  createFingerprinter,
  mapRunCapture,
  planMappedRun,
};

export { dryRunEngine };
