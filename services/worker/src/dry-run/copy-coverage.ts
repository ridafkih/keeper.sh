import type { EventMapping, RemoteEvent, SyncWindow } from "@keeper.sh/calendar";
import { overlapsTimeWindow } from "@keeper.sh/calendar";

interface CopyReadScope {
  readonly mappingIdsReadById: ReadonlySet<string> | null;
  readonly requestedWindow: SyncWindow;
}

const recordedCopySpanOf = (mapping: EventMapping): { startTime: Date; endTime: Date } => ({
  startTime: mapping.remoteStartTime ?? mapping.startTime,
  endTime: mapping.remoteEndTime ?? mapping.endTime,
});

const copyWasLookedFor = (
  { mappingIdsReadById, requestedWindow }: CopyReadScope,
  mapping: EventMapping,
  remote: RemoteEvent | null,
): boolean =>
  mappingIdsReadById?.has(mapping.id)
    ?? (remote !== null || overlapsTimeWindow(
      recordedCopySpanOf(mapping),
      requestedWindow.timeMin,
      requestedWindow.timeMax,
    ));

export { copyWasLookedFor, recordedCopySpanOf };
export type { CopyReadScope };
