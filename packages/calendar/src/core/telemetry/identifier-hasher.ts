import { createHmac, hkdfSync } from "node:crypto";

const KEY_DERIVATION_SALT = "keeper.sh/telemetry-identifiers/v1";
const DERIVED_KEY_BYTES = 32;
const HASHED_IDENTIFIER_LENGTH = 16;

type IdentifierHasher = (identifier: string) => string;

interface TelemetryIdentifiers {
  forUser: (userId: string) => IdentifierHasher;
}

const deriveUserKey = (secret: string, userId: string): Buffer =>
  Buffer.from(hkdfSync("sha256", secret, KEY_DERIVATION_SALT, userId, DERIVED_KEY_BYTES));

const createTelemetryIdentifiers = (secret: string): TelemetryIdentifiers => {
  if (secret.length === 0) {
    throw new Error("A telemetry hash secret is required");
  }
  return {
    forUser: (userId) => {
      const key = deriveUserKey(secret, userId);
      return (identifier) =>
        createHmac("sha256", key).update(identifier).digest("hex").slice(0, HASHED_IDENTIFIER_LENGTH);
    },
  };
};

export { HASHED_IDENTIFIER_LENGTH, createTelemetryIdentifiers };
export type { IdentifierHasher, TelemetryIdentifiers };
