import type {
  DeleteHandle,
  EventTime,
  EventUid,
  ObservedPrecondition,
  RemoteEvent,
  RemoteEventId,
  RemoteRef,
  TimeWindow,
} from "@keeper.sh/sync-protocol";
import type { ReconciliationPolicy } from "../policy";
import { isRetirable } from "./echo";
import { compareText } from "./order";
import { observedPreconditionOf } from "./preconditions";

const destinationRetirementCauses = [
  "outsideMirrorWindow",
  "sourceNoLongerMapped",
  "unclaimedCopy",
] as const;
type DestinationRetirementCause = (typeof destinationRetirementCauses)[number];

interface RetirableMirror {
  readonly destination: RemoteRef;
  readonly uid: EventUid;
  readonly sourceId: RemoteEventId;
  readonly time: EventTime;
  readonly recurring: boolean;
  readonly precondition: ObservedPrecondition;
}

interface DestinationRetirementInput {
  readonly linked: readonly RetirableMirror[];
  readonly unlinked: readonly RetirableMirror[];
  readonly presentSourceIds: ReadonlySet<string>;
  readonly destinationEvents: readonly RemoteEvent[];
  readonly unclaimedCopyCoverage: TimeWindow | null;
  readonly alreadyPlannedMirrorIds: ReadonlySet<string>;
  readonly policy: ReconciliationPolicy;
}

interface DestinationRetirement {
  readonly cause: DestinationRetirementCause;
  readonly target: RemoteEventId;
  readonly handle: DeleteHandle;
  readonly uid: EventUid;
  readonly time: EventTime;
  readonly precondition: ObservedPrecondition;
}

const outsideTheMirrorWindow = (mirror: RetirableMirror, policy: ReconciliationPolicy): boolean =>
  !mirror.recurring && !policy.withinWindow(policy.mirrorWindow, mirror.time);

const retiredMirrors = (input: DestinationRetirementInput): readonly DestinationRetirement[] => {
  const observedHandles = new Map(
    input.destinationEvents.map((event) => [event.id.value, event.deleteHandle]),
  );
  const retirementOf = (
    mirror: RetirableMirror,
    cause: DestinationRetirementCause,
  ): DestinationRetirement => ({
    cause,
    target: mirror.destination.id,
    handle: observedHandles.get(mirror.destination.id.value) ?? mirror.destination.deleteHandle,
    uid: mirror.uid,
    time: mirror.time,
    precondition: mirror.precondition,
  });
  const outside = [...input.linked, ...input.unlinked].filter((mirror) =>
    outsideTheMirrorWindow(mirror, input.policy),
  );
  const abandoned = input.unlinked.filter(
    (mirror) =>
      !outsideTheMirrorWindow(mirror, input.policy) &&
      !input.presentSourceIds.has(mirror.sourceId.value),
  );
  return [
    ...outside.map((mirror) => retirementOf(mirror, "outsideMirrorWindow")),
    ...abandoned.map((mirror) => retirementOf(mirror, "sourceNoLongerMapped")),
  ];
};

const unclaimedCopies = (input: DestinationRetirementInput): readonly DestinationRetirement[] => {
  const { policy, unclaimedCopyCoverage } = input;
  if (!unclaimedCopyCoverage || policy.destinationCoverage?.kind !== "wholeWindow") {
    return [];
  }
  const mirrors = [...input.linked, ...input.unlinked];
  const claimedIds = new Set(mirrors.map((mirror) => mirror.destination.id.value));
  const claimedUids = new Set(mirrors.map((mirror) => mirror.uid.value));
  const behindCoverage: TimeWindow = {
    start: policy.mirrorWindow.start,
    end: unclaimedCopyCoverage.start,
  };
  return input.destinationEvents.flatMap((event): readonly DestinationRetirement[] => {
    if (claimedIds.has(event.id.value) || !isRetirable(event, policy.installation)) {
      return [];
    }
    if (event.content.recurrence) {
      return [];
    }
    const { time } = event.content;
    const strandedBehindCoverage =
      !claimedUids.has(event.uid.value) && policy.withinWindow(behindCoverage, time);
    if (!policy.withinWindow(unclaimedCopyCoverage, time) && !strandedBehindCoverage) {
      return [];
    }
    return [
      {
        cause: "unclaimedCopy",
        target: event.id,
        handle: event.deleteHandle,
        uid: event.uid,
        time,
        precondition: observedPreconditionOf(event, policy.capabilities.precondition),
      },
    ];
  });
};

const oncePerTarget = (
  retirements: readonly DestinationRetirement[],
): readonly DestinationRetirement[] => {
  const byTarget = Map.groupBy(retirements, (retirement) => retirement.target.value);
  return [...byTarget.values()].flatMap((group) => group.slice(0, 1));
};

const planDestinationRetirement = (
  input: DestinationRetirementInput,
): readonly DestinationRetirement[] =>
  oncePerTarget([...retiredMirrors(input), ...unclaimedCopies(input)])
    .filter((retirement) => !input.alreadyPlannedMirrorIds.has(retirement.target.value))
    .toSorted((left, right) => compareText(left.target.value, right.target.value));

export { destinationRetirementCauses, planDestinationRetirement };
export type {
  DestinationRetirement,
  DestinationRetirementCause,
  DestinationRetirementInput,
  RetirableMirror,
};
