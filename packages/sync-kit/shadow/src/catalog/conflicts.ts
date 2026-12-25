import type { Plan } from "@keeper.sh/sync-reconcile";
import { sourceIdentityKey } from "@keeper.sh/sync-reconcile";
import type { TranslationUnit } from "../translate/unit";
import type { ConflictEntry } from "./entries";
import { indexesOf, resolvedMirrorOf } from "./resolution";

interface ConflictsRequest {
  readonly unit: TranslationUnit;
  readonly plan: Plan;
}

const conflictsOf = (request: ConflictsRequest): readonly ConflictEntry[] => {
  if (request.plan.conflicts.length === 0) {
    return [];
  }
  const indexes = indexesOf(request.unit);
  return request.plan.conflicts.map((conflict) => ({
    cause: conflict.cause,
    identityKey: sourceIdentityKey(conflict.identity),
    mirrorId: resolvedMirrorOf(conflict.identity, indexes).remoteEventId,
    sourceCalendar: request.unit.sourceCalendar,
  }));
};

export { conflictsOf };
export type { ConflictsRequest };
