import type { SourceReadTelemetry } from "../sync-engine/ingest";
import type { TelemetryIdentifiers } from "./identifier-hasher";

type SourceKind = "feed" | "read_only" | "writable";

interface SourceIdentity {
  provider: string;
  userId: string;
}

const resolveSourceKind = (calendarType: string, capabilities: string[]): SourceKind => {
  if (calendarType === "ical") {
    return "feed";
  }
  if (capabilities.includes("push")) {
    return "writable";
  }
  return "read_only";
};

const createSourceReadTelemetry = (
  identifiers: TelemetryIdentifiers,
  source: SourceIdentity,
): SourceReadTelemetry => ({
  attributes: {
    "keeper.user.id": source.userId,
    "keeper.source.provider": source.provider,
  },
  hashIdentifier: identifiers.forUser(source.userId),
});

export { createSourceReadTelemetry, resolveSourceKind };
export type { SourceIdentity, SourceKind };
