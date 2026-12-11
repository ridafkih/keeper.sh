const WRITTEN_URL_PATTERN = /https?:\/\/[^\s<>"'`]+/g;
const ENCODED_AMPERSAND = /&amp;/g;
const SAFE_LINKS_DOMAIN = ".safelinks.protection.outlook.com";
const TRAILING_PUNCTUATION = new Set(".,;:!?*");
const OPENING_BRACKETS = new Map([[")", "("], ["]", "["], ["}", "{"]]);

const countCharacters = (value: string): Map<string, number> => {
  const counts = new Map<string, number>();
  for (const character of value) {
    counts.set(character, (counts.get(character) ?? 0) + 1);
  }
  return counts;
};

/*
 * Sentence punctuation and a bracket the link never opened belong to the prose
 * around it. One pass from the end: a description is whatever an invitation's
 * sender wrote, so nothing here may grow faster than its length.
 */
const trimSurroundingProse = (raw: string): string => {
  const counts = countCharacters(raw);
  let end = raw.length;
  while (end > 0) {
    const last = raw.charAt(end - 1);
    const opening = OPENING_BRACKETS.get(last);
    const closesUnopened = opening !== globalThis.undefined
      && (counts.get(opening) ?? 0) < (counts.get(last) ?? 0);
    if (!TRAILING_PUNCTUATION.has(last) && !closesUnopened) {
      break;
    }
    counts.set(last, (counts.get(last) ?? 0) - 1);
    end -= 1;
  }
  return raw.slice(0, end);
};

const decodeLinkEntities = (raw: string): string => raw.replace(ENCODED_AMPERSAND, "&");

const parseWebUrl = (value: string): URL | null => {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") {
      return null;
    }
    return url;
  } catch {
    return null;
  }
};

/** Defender for Office rewrites every link in a body into a redirect that carries the original. */
const unwrapSafeLink = (url: URL): URL => {
  if (!url.hostname.toLowerCase().endsWith(SAFE_LINKS_DOMAIN)) {
    return url;
  }
  return parseWebUrl(url.searchParams.get("url") ?? "") ?? url;
};

const readWrittenUrl = (raw: string): URL | null => {
  const url = parseWebUrl(decodeLinkEntities(trimSurroundingProse(raw)));
  return url && unwrapSafeLink(url);
};

/** Every web link written into a text, in the order written, lifted out of its prose and markup. */
const readWrittenUrls = (text: string): URL[] =>
  [...text.matchAll(WRITTEN_URL_PATTERN)].flatMap(([raw]) => {
    const url = readWrittenUrl(raw);
    if (!url) {
      return [];
    }
    return [url];
  });

export {
  decodeLinkEntities,
  readWrittenUrl,
  readWrittenUrls,
  trimSurroundingProse,
  WRITTEN_URL_PATTERN,
};
