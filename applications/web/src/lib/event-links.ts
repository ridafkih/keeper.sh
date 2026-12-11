import {
  WRITTEN_URL_PATTERN,
  decodeLinkEntities,
  findMeetingProviderName,
  readWrittenUrl,
  trimSurroundingProse,
} from "@keeper.sh/data-schemas/meeting-links";

export interface EventLink {
  url: string;
  label: string;
  isMeeting: boolean;
}

interface LinkSource {
  location: string | null;
  description: string | null;
}

export const URL_PATTERN = WRITTEN_URL_PATTERN;
export const trimUrl = trimSurroundingProse;
export const decodeEntities = decodeLinkEntities;

const LEADING_WWW = /^www\./;

const toEventLink = (raw: string): EventLink | null => {
  const url = readWrittenUrl(raw);
  if (!url) return null;

  const provider = findMeetingProviderName(url);
  return {
    url: url.href,
    label: provider ?? url.hostname.toLowerCase().replace(LEADING_WWW, ""),
    isMeeting: provider !== undefined,
  };
};

export const findEventLinks = ({ location, description }: LinkSource): EventLink[] => {
  const links: EventLink[] = [];
  const seen = new Set<string>();
  for (const text of [location, description]) {
    if (!text) continue;
    for (const match of text.matchAll(URL_PATTERN)) {
      const link = toEventLink(match[0]);
      if (!link || seen.has(link.url)) continue;
      seen.add(link.url);
      links.push(link);
    }
  }
  return links;
};

export const findPrimaryEventLink = (source: LinkSource): EventLink | null => {
  const links = findEventLinks(source);
  const meeting = links.find((link) => link.isMeeting);
  if (meeting) return meeting;

  const location = source.location?.trim();
  if (!location || !/^https?:\/\/\S+$/.test(location)) return null;
  return toEventLink(location);
};
