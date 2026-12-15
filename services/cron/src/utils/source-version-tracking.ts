import type {
  IngestionFetchEventsResult as FetchEventsResult,
  IngestWideEventFields,
  SourceVersionStore,
} from "@keeper.sh/calendar";

const COMMITTED_INGEST_OUTCOMES = new Set(["in-sync", "success"]);

interface SourceVersionTracking {
  observeFetch: (result: FetchEventsResult) => FetchEventsResult;
  observeIngestEvent: (event: IngestWideEventFields) => void;
  recordCommittedVersion: () => Promise<void>;
}

/*
 * A version is only worth recording once the content it names is in the database:
 * recording it for a fetch that was superseded or rolled back would let the next
 * fetch skip content Keeper never stored.
 */
const createSourceVersionTracking = (store: SourceVersionStore): SourceVersionTracking => {
  let fetchedVersion: string | null = null;
  let ingestOutcome: unknown = null;
  return {
    observeFetch: (result) => {
      fetchedVersion = result.sourceVersion ?? null;
      return result;
    },
    observeIngestEvent: (event) => {
      ingestOutcome = event["outcome"];
    },
    recordCommittedVersion: async () => {
      if (fetchedVersion === null || typeof ingestOutcome !== "string") {
        return;
      }
      if (!COMMITTED_INGEST_OUTCOMES.has(ingestOutcome)) {
        return;
      }
      await store.write(fetchedVersion);
    },
  };
};

export { createSourceVersionTracking };
export type { SourceVersionTracking };
