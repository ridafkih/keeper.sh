import { isKeeperEvent } from "@keeper.sh/calendar";
import type { ResolvedEventCredentials } from "./resolve-credentials";

const resolveSyncedEventWriteError = (
  resolved: Pick<ResolvedEventCredentials, "sourceEventUid">,
): string | null => {
  if (!resolved.sourceEventUid) {
    return "Event cannot be modified (no source UID).";
  }

  if (isKeeperEvent(resolved.sourceEventUid)) {
    return "This event is a copy kept in sync by Keeper.sh. Modify the original event instead.";
  }

  return null;
};

export { resolveSyncedEventWriteError };
