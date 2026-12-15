/*
 * The version a source reported for the content Keeper last ingested in full: a CalDAV
 * collection tag, an ICS feed's validators. A fetcher that sees the same version again
 * can skip the download, so the version is only ever recorded after an ingest of that
 * content committed. The scope carries caller settings that change how the same
 * content is interpreted, so changing one forces the next fetch to read in full.
 */
const SOURCE_VERSION_TTL_SECONDS = 24 * 60 * 60;

interface SourceVersionStore {
  read: () => Promise<string | null>;
  write: (version: string) => Promise<void>;
}

interface SourceVersionRedis {
  get: (key: string) => Promise<string | null>;
  setex: (key: string, seconds: number, value: string) => Promise<unknown>;
}

interface StoredSourceVersion {
  scope: string;
  version: string;
}

const isStoredSourceVersion = (value: unknown): value is StoredSourceVersion =>
  typeof value === "object"
  && value !== null
  && "scope" in value
  && "version" in value
  && typeof value.scope === "string"
  && typeof value.version === "string";

const parseStoredVersion = (payload: string | null, scope: string): string | null => {
  if (payload === null) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(payload);
    if (!isStoredSourceVersion(parsed) || parsed.scope !== scope) {
      return null;
    }
    return parsed.version;
  } catch {
    return null;
  }
};

const buildSourceVersionKey = (calendarId: string): string => `source-version:${calendarId}`;

const createSourceVersionStore = (
  redis: SourceVersionRedis,
  calendarId: string,
  scope = "",
): SourceVersionStore => {
  const key = buildSourceVersionKey(calendarId);
  /* An unreachable store costs a full fetch, which is what every fetch cost before it. */
  return {
    read: async () => {
      try {
        return parseStoredVersion(await redis.get(key), scope);
      } catch {
        return null;
      }
    },
    write: async (version) => {
      try {
        await redis.setex(key, SOURCE_VERSION_TTL_SECONDS, JSON.stringify({ scope, version }));
      } catch {
        return;
      }
    },
  };
};

const hashSourceVersion = (parts: Record<string, string | null | undefined>): string =>
  new Bun.CryptoHasher("sha256").update(JSON.stringify(parts)).digest("hex");

export { createSourceVersionStore, hashSourceVersion, SOURCE_VERSION_TTL_SECONDS };
export type { SourceVersionRedis, SourceVersionStore };
