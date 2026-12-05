const DIGEST_PERMUTATIONS = 64;
const DIGEST_VERSION = "mh64";
const UINT32_BYTES = 4;
const UINT32_RANGE = 2 ** 32;
const HASH_HALF_LENGTH = 8;
const UID_HASH_SAMPLE_SIZE = 50;

const parseHashHalves = (hashedIdentifier: string): [number, number] => {
  const first = Number.parseInt(hashedIdentifier.slice(0, HASH_HALF_LENGTH), 16);
  const second = Number.parseInt(hashedIdentifier.slice(HASH_HALF_LENGTH, HASH_HALF_LENGTH * 2), 16);
  return [first, second - (second % 2) + 1];
};

/*
 * MinHash over identifiers that are already keyed hashes, so each slot can use the
 * h1 + i * h2 family instead of hashing again: the inputs are uniform already.
 * Two digests of one user's sets agree in a share of slots that estimates the
 * Jaccard similarity of the sets, with a standard error near 1 / sqrt(64).
 */
const createUidSetDigest = (hashedIdentifiers: Iterable<string>): string => {
  const minimums: number[] = Array.from({ length: DIGEST_PERMUTATIONS }, () => UINT32_RANGE - 1);
  for (const hashedIdentifier of hashedIdentifiers) {
    const [first, second] = parseHashHalves(hashedIdentifier);
    for (let slot = 0; slot < DIGEST_PERMUTATIONS; slot++) {
      const value = (first + slot * second) % UINT32_RANGE;
      minimums[slot] = Math.min(minimums[slot] ?? value, value);
    }
  }
  const bytes = Buffer.alloc(DIGEST_PERMUTATIONS * UINT32_BYTES);
  for (const [slot, minimum] of minimums.entries()) {
    bytes.writeUInt32BE(minimum, slot * UINT32_BYTES);
  }
  return `${DIGEST_VERSION}:${bytes.toString("base64url")}`;
};

const decodeUidSetDigest = (digest: string): number[] => {
  const [version, encoded] = digest.split(":");
  if (version !== DIGEST_VERSION || !encoded) {
    throw new Error(`Unsupported uid set digest: ${version ?? ""}`);
  }
  const bytes = Buffer.from(encoded, "base64url");
  if (bytes.length !== DIGEST_PERMUTATIONS * UINT32_BYTES) {
    throw new Error("Truncated uid set digest");
  }
  return Array.from(
    { length: DIGEST_PERMUTATIONS },
    (_value, slot) => bytes.readUInt32BE(slot * UINT32_BYTES),
  );
};

const estimateUidSetSimilarity = (firstDigest: string, secondDigest: string): number => {
  const first = decodeUidSetDigest(firstDigest);
  const second = decodeUidSetDigest(secondDigest);
  const matchingSlots = first.filter((minimum, slot) => minimum === second[slot]).length;
  return matchingSlots / DIGEST_PERMUTATIONS;
};

const sampleUidHashes = (hashedIdentifiers: Iterable<string>): string[] =>
  [...new Set(hashedIdentifiers)].toSorted().slice(0, UID_HASH_SAMPLE_SIZE);

export {
  DIGEST_PERMUTATIONS,
  UID_HASH_SAMPLE_SIZE,
  createUidSetDigest,
  estimateUidSetSimilarity,
  sampleUidHashes,
};
