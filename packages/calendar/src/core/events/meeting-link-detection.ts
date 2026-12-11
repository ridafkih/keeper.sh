import { findMeetingProviderName } from "./meeting-providers";

const URL_PATTERN = /https?:\/\/[^\s<>"'`]+/g;
const TRAILING_PUNCTUATION = /[.,;:!?*]+$/;
const ENCODED_AMPERSAND = /&amp;/g;
const SAFE_LINKS_DOMAIN = ".safelinks.protection.outlook.com";
const BRACKET_PAIRS = [["(", ")"], ["[", "]"], ["{", "}"]] as const;

const countOccurrences = (value: string, character: string): number =>
  value.split(character).length - 1;

const closesUnopenedBracket = (url: string): boolean =>
  BRACKET_PAIRS.some(([open, close]) =>
    url.endsWith(close) && countOccurrences(url, open) < countOccurrences(url, close));

/** Sentence punctuation and a bracket the link never opened belong to the prose around it. */
const trimSurroundingProse = (raw: string): string => {
  let url = raw.replace(TRAILING_PUNCTUATION, "");
  while (closesUnopenedBracket(url)) {
    url = url.slice(0, -1).replace(TRAILING_PUNCTUATION, "");
  }
  return url;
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
