import { createHmac } from "node:crypto";
import type { Fingerprinter } from "../contract";

const KEY_PURPOSE = "keeper.sync-dry-run.v1";
const FINGERPRINT_LENGTH = 32;

const createFingerprinter = (encryptionKey: string): Fingerprinter => {
  const key = createHmac("sha256", encryptionKey).update(KEY_PURPOSE).digest();
  return {
    of: (domain, value) =>
      createHmac("sha256", key)
        .update(`${domain}\u0000${value}`)
        .digest("hex")
        .slice(0, FINGERPRINT_LENGTH),
  };
};

export { createFingerprinter };
