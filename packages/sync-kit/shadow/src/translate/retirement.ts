import type { DestinationRetirementInput, RetirableMirror } from "@keeper.sh/sync-reconcile";
import type { DestinationSyncInput, MirrorRow } from "../input/destination-sync-input";

type RetirementBasis = Omit<DestinationRetirementInput, "alreadyPlannedMirrorIds">;

interface RetirementRequest {
  readonly input: DestinationSyncInput;
  readonly policy: DestinationRetirementInput["policy"];
}

const linkedMirrorOf = (mirror: MirrorRow): RetirableMirror => ({
  destination: mirror.destination,
  uid: mirror.destinationUid,
  sourceId: mirror.sourceRemoteId,
  time: mirror.mirroredTime,
  recurring: mirror.mirroredRecurring,
  precondition: mirror.precondition,
});

const presentSourceIdsOf = (input: DestinationSyncInput): ReadonlySet<string> =>
  new Set([
    ...input.storedSourceEvents.map((stored) => stored.id.value),
    ...input.completeness.withheld.flatMap((withheld) => withheld.event.id?.value ?? []),
  ]);

const buildRetirementBasis = (request: RetirementRequest): RetirementBasis | null => {
  const { input, policy } = request;
  if (!input.retirement) {
    return null;
  }
  return {
    linked: input.mirrors.map((mirror) => linkedMirrorOf(mirror)),
    unlinked: input.retirement.unlinkedMirrors,
    presentSourceIds: presentSourceIdsOf(input),
    destinationEvents: input.destinationListing.events ?? [],
    unclaimedCopyCoverage: input.retirement.unclaimedCopyCoverage,
    policy,
  };
};

export { buildRetirementBasis };
export type { RetirementBasis, RetirementRequest };
