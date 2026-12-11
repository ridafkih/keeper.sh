import { findMeetingProviderName, readWrittenUrls } from "@keeper.sh/data-schemas/meeting-links";

const parseUrl = (value: string): URL | null => {
  try {
    return new URL(value);
  } catch {
    return null;
  }
};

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
