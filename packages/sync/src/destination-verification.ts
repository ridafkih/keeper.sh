import type { EventMapping, MaterializedSyncableEvent, SyncWindow } from "@keeper.sh/calendar";
import type Redis from "ioredis";

/*
 * A destination whose local inputs have not moved since a reconcile found it fully in
 * sync is still in sync, unless someone edited the destination by hand. Re-listing its
 * whole window every minute to catch that edit is what made destination reads the
 * largest share of sync egress, so a verified state is trusted for this long before the
 * next authoritative read.
 */
const DESTINATION_VERIFICATION_TTL_SECONDS = 60 * 60;

interface DestinationVerificationStore {
  read: (calendarId: string) => Promise<string | null>;
  write: (calendarId: string, fingerprint: string) => Promise<void>;
}

interface DestinationFingerprintInput {
  authoritativeWindow: SyncWindow | null;
  existingMappings: EventMapping[];
  localEvents: MaterializedSyncableEvent[];
  requestedWindow: SyncWindow;
  sourceCalendarIds: string[];
}

const byId = <TItem extends { id: string }>(first: TItem, second: TItem): number =>
  first.id.localeCompare(second.id);

const fingerprintDestinationState = (input: DestinationFingerprintInput): string => {
  const serialized = JSON.stringify({
    authoritativeWindow: input.authoritativeWindow,
    existingMappings: input.existingMappings.toSorted(byId),
    localEvents: input.localEvents.toSorted(byId),
    requestedWindow: input.requestedWindow,
    sourceCalendarIds: input.sourceCalendarIds.toSorted(),
  });
  return new Bun.CryptoHasher("sha256").update(serialized).digest("hex");
};

const verificationKey = (calendarId: string): string =>
  `destination-verified:${calendarId}`;

const createRedisDestinationVerificationStore = (
  redis: Pick<Redis, "get" | "set">,
  ttlSeconds: number = DESTINATION_VERIFICATION_TTL_SECONDS,
): DestinationVerificationStore => ({
  read: async (calendarId) => redis.get(verificationKey(calendarId)),
  write: async (calendarId, fingerprint) => {
    await redis.set(verificationKey(calendarId), fingerprint, "EX", ttlSeconds);
  },
});

export {
  createRedisDestinationVerificationStore,
  DESTINATION_VERIFICATION_TTL_SECONDS,
  fingerprintDestinationState,
};
export type { DestinationFingerprintInput, DestinationVerificationStore };
