import type { StaleReasonsBySource } from "../sync/operations";
import type { PushEchoComparison, SyncOperation } from "../types";

type DestinationWriteOperation = "create" | "update" | "delete";

type EchoDiffField = "all_day" | "description" | "end" | "location" | "start" | "summary";

interface DestinationWrite {
  destinationUid: string;
  echoDiffFields: EchoDiffField[];
  mirrorOf: string | null;
  operation: DestinationWriteOperation;
  sourceCalendarId: string | null;
}

interface DestinationRunRecord {
  staleReasonsBySource: StaleReasonsBySource;
  touchedMappingIds: ReadonlySet<string>;
  writes: DestinationWrite[];
}

const createEmptyDestinationRun = (): DestinationRunRecord => ({
  staleReasonsBySource: new Map(),
  touchedMappingIds: new Set(),
  writes: [],
});

const collectTouchedMappingIds = (
  operations: SyncOperation[],
  staleMappingIds: string[],
): Set<string> => {
  const touched = new Set(staleMappingIds);
  for (const operation of operations) {
    if (operation.type === "remove" && operation.mappingId) {
      touched.add(operation.mappingId);
    }
    if (operation.type !== "remove" && operation.staleMappingId) {
      touched.add(operation.staleMappingId);
    }
  }
  return touched;
};

const resolveEchoDiffFields = (echo: PushEchoComparison | undefined): EchoDiffField[] => {
  if (!echo?.comparable) {
    return [];
  }
  const { divergence } = echo;
  const flags: [EchoDiffField, boolean][] = [
    ["all_day", divergence.allDay],
    ["description", divergence.description],
    ["end", divergence.end],
    ["location", divergence.location],
    ["start", divergence.start],
    ["summary", divergence.summary],
  ];
  return flags.filter(([, diverged]) => diverged).map(([field]) => field);
};

export { collectTouchedMappingIds, createEmptyDestinationRun, resolveEchoDiffFields };
export type { DestinationRunRecord, DestinationWrite, DestinationWriteOperation, EchoDiffField };
