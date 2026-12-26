import type { EventMapping, MaterializedSyncableEvent, RemoteEvent } from "@keeper.sh/calendar";
import type { Availability } from "@keeper.sh/sync-protocol";
import type { ProviderFamily } from "./capabilities";

const storableAvailabilities: Readonly<Record<ProviderFamily, readonly Availability[]>> = {
  caldav: ["busy", "free"],
  google: ["busy", "free"],
  microsoft: ["busy", "free", "oof", "workingElsewhere"],
};

const heldAvailabilityOf = (
  event: MaterializedSyncableEvent,
  storable: readonly Availability[],
): Availability => {
  const wanted = event.availability ?? "busy";
  if (storable.includes(wanted)) {
    return wanted;
  }
  return "busy";
};

const availabilityHeldBy = (
  event: MaterializedSyncableEvent,
  family: ProviderFamily,
): Availability => heldAvailabilityOf(event, storableAvailabilities[family]);

const isFoldedBy = (event: MaterializedSyncableEvent, family: ProviderFamily): boolean =>
  availabilityHeldBy(event, family) !== (event.availability ?? "busy");

const expectedAvailabilityOf = (
  mapping: EventMapping,
  writtenEvent: MaterializedSyncableEvent | null,
  remote: RemoteEvent | null,
): Availability | null => {
  if (mapping.remoteAvailability) {
    return mapping.remoteAvailability;
  }
  if (!writtenEvent || !remote) {
    return null;
  }
  return heldAvailabilityOf(writtenEvent, remote.supportedAvailabilities ?? []);
};

export { availabilityHeldBy, expectedAvailabilityOf, isFoldedBy, storableAvailabilities };
