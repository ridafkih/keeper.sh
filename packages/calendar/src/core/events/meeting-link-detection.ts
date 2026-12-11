import { findMeetingProviderName } from "./meeting-providers";

const URL_PATTERN = /https?:\/\/[^\s<>"'`]+/g;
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

const parseUrl = (value: string): URL | null => {
  try {
    return new URL(value);
  } catch {
    return null;
  }
};

/** Defender for Office rewrites every link in a body into a redirect that carries the original. */
const unwrapSafeLink = (url: URL): URL => {
  if (!url.hostname.toLowerCase().endsWith(SAFE_LINKS_DOMAIN)) {
    return url;
  }
  return parseUrl(url.searchParams.get("url") ?? "") ?? url;
};

const readWrittenUrls = (text: string): URL[] =>
  [...text.matchAll(URL_PATTERN)].flatMap(([raw]) => {
    const url = parseUrl(trimSurroundingProse(raw).replaceAll(ENCODED_AMPERSAND, "&"));
    if (!url) {
      return [];
    }
    return [unwrapSafeLink(url)];
  });

const isMeetingLink = (value: string): boolean => {
  const url = parseUrl(value);
  return url !== null && findMeetingProviderName(url) !== globalThis.undefined;
};

/** The first link to a known meeting provider, reading the texts in the order given. */
const detectMeetingLink = (...texts: (string | null | undefined)[]): string | undefined =>
  texts
    .flatMap((text) => readWrittenUrls(text ?? ""))
    .find((url) => findMeetingProviderName(url))
    ?.href;

/** Markup and redirects spell one link many ways, so a written link is matched by where it leads. */
const mentionsLink = (text: string | null | undefined, link: string): boolean => {
  if (!text) {
    return false;
  }
  if (text.includes(link)) {
    return true;
  }
  const target = parseUrl(link)?.href;
  return readWrittenUrls(text).some((url) => url.href === target);
};

export { detectMeetingLink, isMeetingLink, mentionsLink };
