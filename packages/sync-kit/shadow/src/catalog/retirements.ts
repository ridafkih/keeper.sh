import { assertNever } from "@keeper.sh/sync-protocol";
import type {
  DestinationRetirement,
  Plan,
  PlannedWrite,
  SourceIdentity,
} from "@keeper.sh/sync-reconcile";
import {
  calendarKeyString,
  planDestinationRetirement,
  sourceIdentityKey,
} from "@keeper.sh/sync-reconcile";
import type { RetirementBasis } from "../translate/retirement";
import type { TranslationUnit } from "../translate/unit";
import type { UnresolvedEntry } from "./entries";
import { signatureOf } from "./order";
import { indexesOf, resolvedMirrorOf } from "./resolution";
import type { UnitIndexes } from "./resolution";

interface PlannedUnit {
  readonly unit: TranslationUnit;
  readonly plan: Plan;
}

const mirrorIdOf = (identity: SourceIdentity, indexes: UnitIndexes): string =>
  resolvedMirrorOf(identity, indexes).remoteEventId.value;

const mirrorIdsTouchedBy = (write: PlannedWrite, indexes: UnitIndexes): readonly string[] => {
  if (write.kind === "replace") {
    return [mirrorIdOf(write.identity, indexes)];
  }
  switch (write.intent.kind) {
    case "create": {
      if (!write.supersedes) {
        return [];
      }
      return [write.supersedes.id.value];
    }
    case "update": {
      return [write.intent.target.value];
    }
    case "delete":
    case "retire": {
      return [mirrorIdOf(write.identity, indexes)];
    }
    default: {
      return assertNever(write.intent);
    }
  }
};

const plannedMirrorIdsOf = (planned: PlannedUnit): readonly string[] => {
  const indexes = indexesOf(planned.unit);
  return [
    ...planned.plan.writes.flatMap((write) => mirrorIdsTouchedBy(write, indexes)),
    ...planned.plan.tombstones.flatMap((tombstone): readonly string[] => {
      if (tombstone.kind === "forgetKnownRow") {
        return [];
      }
      return [mirrorIdOf(tombstone.identity, indexes)];
    }),
  ];
};

const retirementsOf = (
  basis: RetirementBasis | null,
  planned: readonly PlannedUnit[],
): readonly DestinationRetirement[] => {
  if (!basis) {
    return [];
  }
  return planDestinationRetirement({
    ...basis,
    alreadyPlannedMirrorIds: new Set(planned.flatMap((entry) => plannedMirrorIdsOf(entry))),
  });
};

const rowKeyOf = (sourceCalendarKey: string, identityKey: string): string =>
  signatureOf([sourceCalendarKey, identityKey]);

const retiredRowKeys = (
  planned: readonly PlannedUnit[],
  retirements: readonly DestinationRetirement[],
): ReadonlySet<string> => {
  const retiredIds = new Set(retirements.map((retirement) => retirement.target.value));
  return new Set(
    planned.flatMap(({ unit }) =>
      unit.mappings.entries
        .filter((mapping) => retiredIds.has(mapping.destination.id.value))
        .map((mapping) =>
          rowKeyOf(
            calendarKeyString(unit.sourceCalendar),
            sourceIdentityKey(mapping.sourceIdentity),
          ),
        ),
    ),
  );
};

const claimedCopyIds = (basis: RetirementBasis): ReadonlySet<string> =>
  new Set([...basis.linked, ...basis.unlinked].map((mirror) => mirror.destination.id.value));

const settledAcrossTheDestination = (
  unresolved: readonly UnresolvedEntry[],
  basis: RetirementBasis | null,
  planned: readonly PlannedUnit[],
  retirements: readonly DestinationRetirement[],
): readonly UnresolvedEntry[] => {
  if (!basis) {
    return unresolved;
  }
  const retired = retiredRowKeys(planned, retirements);
  const accountedCopies = new Set(claimedCopyIds(basis));
  return unresolved.filter((entry) => {
    if (entry.reason === "outsideProvenCoverage" && entry.identityKey !== null && entry.sourceCalendar) {
      return !retired.has(rowKeyOf(calendarKeyString(entry.sourceCalendar), entry.identityKey));
    }
    if (entry.reason !== "provenanceIndeterminate" || entry.identityKey !== null || !entry.id) {
      return true;
    }
    if (accountedCopies.has(entry.id.value)) {
      return false;
    }
    accountedCopies.add(entry.id.value);
    return true;
  });
};

export { retirementsOf, settledAcrossTheDestination };
export type { PlannedUnit };
