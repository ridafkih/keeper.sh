interface MeetingProvider {
  name: string;
  matches: (host: string, path: string) => boolean;
}

const isHostOrSubdomain = (host: string, domain: string): boolean =>
  host === domain || host.endsWith(`.${domain}`);

const hasPath = (path: string): boolean => path.length > 1;

const ZOOM_JOIN_PATH = /^\/(?:j|my|w|s|wc)\//;
const TEAMS_JOIN_PATH = /^\/(?:l\/meetup-join|meet)\//;
const TEAMS_HOSTS = new Set([
  "teams.microsoft.com",
  "teams.live.com",
  "teams.cloud.microsoft",
  "gov.teams.microsoft.us",
  "dod.teams.microsoft.us",
]);

const MEETING_PROVIDERS: readonly MeetingProvider[] = [
  {
    matches: (host, path) => host === "meet.google.com" && hasPath(path),
    name: "Google Meet",
  },
  {
    matches: (host, path) =>
      (isHostOrSubdomain(host, "zoom.us") || isHostOrSubdomain(host, "zoomgov.com"))
      && ZOOM_JOIN_PATH.test(path),
    name: "Zoom",
  },
  {
    matches: (host, path) => TEAMS_HOSTS.has(host) && TEAMS_JOIN_PATH.test(path),
    name: "Microsoft Teams",
  },
  {
    matches: (host, path) => isHostOrSubdomain(host, "webex.com") && hasPath(path),
    name: "Webex",
  },
  { matches: (host) => host === "facetime.apple.com", name: "FaceTime" },
  { matches: (host, path) => host === "whereby.com" && hasPath(path), name: "Whereby" },
  { matches: (host, path) => host === "meet.jit.si" && hasPath(path), name: "Jitsi" },
  {
    matches: (host, path) =>
      (isHostOrSubdomain(host, "gotomeeting.com") || host === "meet.goto.com") && hasPath(path),
    name: "GoTo Meeting",
  },
  { matches: (host, path) => host === "chime.aws" && hasPath(path), name: "Chime" },
];

const LEADING_WWW = /^www\./;

const findMeetingProviderName = (url: URL): string | undefined => {
  const host = url.hostname.toLowerCase().replace(LEADING_WWW, "");
  return MEETING_PROVIDERS.find((provider) => provider.matches(host, url.pathname))?.name;
};

export { findMeetingProviderName };
