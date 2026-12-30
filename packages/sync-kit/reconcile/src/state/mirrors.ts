import type {
  ChangeListing,
  EventTime,
  RemoteEvent,
  RemoteEventId,
  TimeWindow,
  WindowMembership,
} from "@keeper.sh/sync-protocol";
import { assertNever } from "@keeper.sh/sync-protocol";
import type { DestinationCoverage } from "../coverage";
import type { ObservedState } from "./observed";

interface MirrorIndex {
  readonly listed: boolean;
  readonly fullyListedWindow: TimeWindow | null;
  readonly byId: ReadonlyMap<string, RemoteEvent>;
  readonly withheldIds: ReadonlySet<string>;
  readonly withheldWithoutAnId: boolean;
}

interface RecordedCopy {
  readonly id: RemoteEventId;
  readonly placement: { readonly time: EventTime; readonly recurring: boolean } | null;
}

const fullyListedWindowOf = (listing: ChangeListing): TimeWindow | null => {
  if (listing.kind !== "snapshot") {
    return null;
  }
  return listing.coverage.covered;
};

const indexMirrors = (observed: ObservedState): MirrorIndex => {
  if (observed.kind === "sourceOnly") {
    return {
      listed: false,
      fullyListedWindow: null,
      byId: new Map(),
      withheldIds: new Set(),
      withheldWithoutAnId: false,
    };
  }
  const { destination } = observed;
  const events = destination.events ?? [];
  const withheld = destination.withheld ?? [];
  return {
    listed: destination.kind !== "cursorLost",
    fullyListedWindow: fullyListedWindowOf(destination),
    byId: new Map(events.map((event) => [event.id.value, event])),
    withheldIds: new Set(withheld.flatMap((event) => event.id?.value ?? [])),
    withheldWithoutAnId: withheld.some((event) => !event.id),
  };
};

const mightBeWithheld = (id: RemoteEventId, mirrors: MirrorIndex): boolean =>
  mirrors.withheldWithoutAnId || mirrors.withheldIds.has(id.value);

const placedInside = (
  window: TimeWindow | null,
  copy: RecordedCopy,
  withinWindow: WindowMembership,
): boolean => {
  if (!window || !copy.placement) {
    return false;
  }
  return copy.placement.recurring || withinWindow(window, copy.placement.time);
};

const lookedFor = (
  copy: RecordedCopy,
  mirrors: MirrorIndex,
  coverage: DestinationCoverage,
  withinWindow: WindowMembership,
): boolean => {
  switch (coverage.kind) {
    case "unverified": {
      return false;
    }
    case "wholeWindow": {
      return placedInside(mirrors.fullyListedWindow, copy, withinWindow);
    }
    case "namedMirrors": {
      return coverage.ids.has(copy.id.value);
    }
    default: {
      return assertNever(coverage);
    }
  }
};

const copyProvenMissing = (
  copy: RecordedCopy,
  mirrors: MirrorIndex,
  coverage: DestinationCoverage,
  withinWindow: WindowMembership,
): boolean => {
  if (!mirrors.listed || mirrors.byId.has(copy.id.value)) {
    return false;
  }
  return lookedFor(copy, mirrors, coverage, withinWindow) && !mightBeWithheld(copy.id, mirrors);
};

export { copyProvenMissing, indexMirrors };
export type { MirrorIndex, RecordedCopy };
