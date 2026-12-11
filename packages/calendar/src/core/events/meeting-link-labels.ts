import { findMeetingProviderName } from "@keeper.sh/data-schemas/meeting-links";

const UNKNOWN_PROVIDER_LABEL = "Join video meeting";

const resolveMeetingLinkLabel = (link: string): string => {
  const provider = findMeetingProviderName(new URL(link));
  if (!provider) {
    return UNKNOWN_PROVIDER_LABEL;
  }
  return `Join ${provider}`;
};

export { resolveMeetingLinkLabel, UNKNOWN_PROVIDER_LABEL };
