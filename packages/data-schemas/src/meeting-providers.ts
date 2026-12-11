type HostRule = (host: string) => boolean;

interface MeetingProvider {
  name: string;
  host: HostRule;
  /** The shape of a join link's path. A marketing, download, sign-in or enter-your-code page lacks it. */
  path: RegExp;
  /** A query parameter the link must carry, for providers that put the meeting there. */
  query?: string;
  /** Pages of the provider's own that share a join link's shape. */
  except?: RegExp;
}

const exactly = (...hosts: string[]): HostRule => (host) => hosts.includes(host);

const subdomainOf = (...domains: string[]): HostRule => (host) =>
  domains.some((domain) => host.endsWith(`.${domain}`));

const within = (...domains: string[]): HostRule => (host) =>
  exactly(...domains)(host) || subdomainOf(...domains)(host);

const ONE_SEGMENT = /^\/[^/]+\/?$/;

const TEAMS_HOSTS = exactly(
  "teams.microsoft.com",
  "teams.cloud.microsoft",
  "teams.live.com",
  "gov.teams.microsoft.us",
  "dod.teams.microsoft.us",
  "teams.microsoftonline.cn",
);

const MEETING_PROVIDERS: readonly MeetingProvider[] = [
  {
    host: exactly("meet.google.com"),
    name: "Google Meet",
    path: /^\/(?:[a-z]+-[a-z]+-[a-z]+|lookup\/[^/]+)\/?$/i,
  },
  { host: exactly("g.co"), name: "Google Meet", path: /^\/meet\/[^/]+\/?$/ },
  {
    host: within("zoom.us", "zoom.com", "zoomgov.com", "zoom.com.cn", "zoom-x.de"),
    name: "Zoom",
    path: /^\/(?:j\/\d+|my\/[^/]+|w\/\d+|wc\/join\/\d+|wc\/\d+\/join)\/?$/,
  },
  { host: TEAMS_HOSTS, name: "Microsoft Teams", path: /^\/(?:l\/meetup-join\/.+|meet\/\d+\/?$)/ },
  {
    host: exactly("events.teams.microsoft.com"),
    name: "Microsoft Teams",
    path: /^\/event\/[^/]+\/?$/,
  },
  {
    host: subdomainOf("webex.com"),
    name: "Webex",
    path: /^\/(?:meet\/[^/]+\/?$|join\/[^/]+\/?$|[^/]+\/j\.php$|wbxmjs\/joinservice\/.+)/,
  },
  { host: exactly("join.skype.com"), name: "Skype", path: /^\/(?:invite\/)?[A-Za-z0-9]+\/?$/ },
  { host: within("gotomeeting.com"), name: "GoTo Meeting", path: /^\/join\/\d+\/?$/ },
  { host: exactly("meet.goto.com", "gotomeet.me"), name: "GoTo Meeting", path: ONE_SEGMENT },
  { host: exactly("app.goto.com"), name: "GoTo Meeting", path: /^\/meeting\/\d+\/?$/ },
  { host: exactly("global.gotowebinar.com"), name: "GoTo Webinar", path: /^\/join\/\d+\/\d+\/?$/ },
  { host: subdomainOf("whereby.com"), name: "Whereby", path: ONE_SEGMENT },
  {
    except: /^\/(?:information|blog|pricing|business|product|user|org|signup|login|create-room)\b/,
    host: exactly("whereby.com"),
    name: "Whereby",
    path: ONE_SEGMENT,
  },
  {
    except: /^\/(?:static|external_api\.js)\b/,
    host: exactly("meet.jit.si"),
    name: "Jitsi",
    path: ONE_SEGMENT,
  },
  { host: exactly("8x8.vc"), name: "8x8 Meet", path: /^\/[^/]+\/[^/]+\/?$/ },
  {
    except: /^\/dialinnumbers\b/,
    host: exactly("chime.aws"),
    name: "Amazon Chime",
    path: ONE_SEGMENT,
  },
  { host: exactly("app.chime.aws"), name: "Amazon Chime", path: /^\/meetings\/[^/]+\/?$/ },
  { host: exactly("v.ringcentral.com"), name: "RingCentral Video", path: /^\/join\/\d+\/?$/ },
  {
    host: exactly("meeting.zoho.com", "meeting.zoho.eu", "meeting.zoho.in", "meeting.zoho.com.au"),
    name: "Zoho Meeting",
    path: /^\/(?:meeting\/)?join\/?$/,
    query: "key",
  },
  {
    except: /^\/(?:login|pricing|download)\b/,
    host: exactly("meetings.dialpad.com", "uberconference.com"),
    name: "Dialpad Meetings",
    path: /^\/(?:room\/)?[^/]+\/?$/,
  },
  { host: exactly("discord.com"), name: "Discord", path: /^\/events\/\d+\/\d+\/?$/ },
  { host: exactly("discord.gg"), name: "Discord", path: ONE_SEGMENT, query: "event" },
  {
    host: exactly("app.slack.com"),
    name: "Slack huddle",
    path: /^\/huddle\/T[A-Z0-9]+\/[CDG][A-Z0-9]+\/?$/,
  },
  {
    host: (host) => /^vc(?:-[a-z0-9]+)?\.larksuite\.com$/.test(host),
    name: "Lark",
    path: /^\/j\/\d+\/?$/,
  },
  { host: exactly("vc.feishu.cn"), name: "Feishu", path: /^\/j\/\d+\/?$/ },
  {
    except: /^\/dm\/join-by-code\b/,
    host: exactly("meeting.tencent.com"),
    name: "Tencent Meeting",
    path: /^\/(?:dm\/[A-Za-z0-9]+|p\/\d+)\/?$/,
  },
  {
    except: /^\/dm\/join-by-code\b/,
    host: exactly("voovmeeting.com"),
    name: "VooV Meeting",
    path: /^\/(?:dm\/[A-Za-z0-9]+|p\/\d+)\/?$/,
  },
  { host: exactly("facetime.apple.com"), name: "FaceTime", path: /^\/join\/?$/ },
  { host: exactly("call.whatsapp.com"), name: "WhatsApp", path: /^\/(?:video|voice)\/[^/]+\/?$/ },
  { host: exactly("signal.link"), name: "Signal", path: /^\/call\/?$/ },
  {
    except: /^\/video\/no-meeting-found\b/,
    host: exactly("app.cal.com"),
    name: "Cal Video",
    path: /^\/video\/[^/]+\/?$/,
  },
  { host: exactly("huddle01.app"), name: "Huddle01", path: /^\/room\/[^/]+\/?$/ },
  { host: exactly("call.element.io"), name: "Element Call", path: /^\/(?:room\/)?[^/]+\/?$/ },
];

const LEADING_WWW = /^www\./;

const isJoinLink = (provider: MeetingProvider, host: string, url: URL): boolean =>
  provider.host(host)
  && provider.path.test(url.pathname)
  && !(provider.except?.test(url.pathname) ?? false)
  && (provider.query === globalThis.undefined || url.searchParams.has(provider.query));

/** The provider a link joins a meeting on, or nothing for any other page, the provider's own included. */
const findMeetingProviderName = (url: URL): string | undefined => {
  const host = url.hostname.toLowerCase().replace(LEADING_WWW, "");
  return MEETING_PROVIDERS.find((provider) => isJoinLink(provider, host, url))?.name;
};

export { findMeetingProviderName };
