import type { RemoteEvent } from "@keeper.sh/calendar";
import type { RemoteEvent as KitEvent } from "@keeper.sh/sync-protocol";
import type { DryRunWork, RowSeed, SetAsideReason } from "../contract";
import { unclaimedCopyFingerprintOf } from "./copy-state";
import { copyFactsOf } from "./facts";
import { unclaimedCopyOf } from "./kit-rows";
import { visitPaced } from "./pacing";
import type { ReadRun } from "./read-run";
import type { RunScope } from "./run-scope";
import { isCanonicalSpan } from "./times";

interface MappedUnclaimedCopies {
  readonly rows: readonly RowSeed[];
  readonly copies: readonly KitEvent[];
  readonly foreignRemoteCount: number;
}

const remoteIdentityOf = (remote: RemoteEvent): string =>
  JSON.stringify([remote.uid, remote.deleteId]);

const mapUnclaimedCopies = function* mapUnclaimedCopies(
  scope: RunScope,
  run: ReadRun,
  comparedUids: ReadonlySet<string>,
): DryRunWork<MappedUnclaimedCopies> {
  const rows: RowSeed[] = [];
  const copies: KitEvent[] = [];
  const claimedCopies = new Set(run.remoteByMappingId.values());
  const seenIdentities = new Set([...claimedCopies].map((remote) => remoteIdentityOf(remote)));
  const claimedUids = new Set(
    scope.decision.existingMappings.map((mapping) => mapping.destinationEventUid),
  );
  let foreignRemoteCount = 0;

  const setAsideReasonOf = (remote: RemoteEvent): SetAsideReason | null => {
    if (seenIdentities.has(remoteIdentityOf(remote))) {
      return "duplicateDeleteId";
    }
    if (!isCanonicalSpan(remote)) {
      return "invalidTime";
    }
    if (claimedUids.has(remote.uid) && !comparedUids.has(remote.uid)) {
      return "ambiguousCopy";
    }
    return null;
  };

  const observedStateOf = (remote: RemoteEvent): string | null => {
    if (!isCanonicalSpan(remote)) {
      return null;
    }
    return unclaimedCopyFingerprintOf(remote);
  };

  yield* visitPaced(scope.decision.remoteEvents, (remote, index) => {
    if (claimedCopies.has(remote)) {
      return;
    }
    if (!remote.isKeeperEvent) {
      foreignRemoteCount += 1;
      return;
    }
    const id = `copy:${index}` as const;
    const setAside = setAsideReasonOf(remote);
    seenIdentities.add(remoteIdentityOf(remote));
    rows.push({
      key: id,
      mapping: null,
      event: null,
      eventBeyondWindow: null,
      remote,
      facts: copyFactsOf(scope, remote, claimedUids.has(remote.uid)),
      sourceBaseline: null,
      sourceObserved: null,
      copyExpected: null,
      copyObserved: observedStateOf(remote),
      drifted: [],
      setAside,
      leftOutBy: null,
    });
    if (!setAside) {
      copies.push(unclaimedCopyOf(scope, id, remote));
    }
  });

  return { rows, copies, foreignRemoteCount };
};

export { mapUnclaimedCopies };
export type { MappedUnclaimedCopies };
