// A subscription URL can grant access through its path or query alone.
const feedOrigin = (value: string | null): string | null => {
  if (!value || !URL.canParse(value)) {
    return null;
  }

  const url = new URL(value);
  if (!url.host || !["http:", "https:", "webcal:"].includes(url.protocol)) {
    return null;
  }
  return `${url.protocol}//${url.host}`;
};

const redactCalendarUrl = (value: string, isCalDav: boolean): string | null => {
  if (!isCalDav) {
    return feedOrigin(value);
  }

  if (!URL.canParse(value)) {
    return null;
  }

  const url = new URL(value);
  if (!url.username && !url.password) {
    return value;
  }

  url.username = "";
  url.password = "";
  return url.toString();
};

const redactSourceUrls = <TSource extends object>(source: TSource & { syncToken?: unknown }) => {
  const { syncToken: _syncToken, ...fields } = source;
  const isCalDav = "calendarType" in source && source.calendarType === "caldav";
  return {
    ...fields,
    ...("url" in source && typeof source.url === "string" && { url: feedOrigin(source.url) }),
    ...("calendarUrl" in source && typeof source.calendarUrl === "string" && {
      calendarUrl: redactCalendarUrl(source.calendarUrl, isCalDav),
    }),
  };
};

interface AccountDisplayInput {
  accountIdentifier: string | null;
  displayName: string | null;
  email: string | null;
  provider: string;
}

// Older feeds stored the URL as displayName. Migration 0040 also copied it to accountId.
const redactFeedAccount = <TAccount extends AccountDisplayInput>(account: TAccount) => {
  if (account.provider !== "ics") {
    return account;
  }

  const displayName = feedOrigin(account.displayName);
  return {
    ...account,
    accountIdentifier: feedOrigin(account.accountIdentifier) ?? displayName ?? "ICS Feed",
    displayName,
    email: null,
  };
};

export { feedOrigin, redactFeedAccount, redactSourceUrls };
export type { AccountDisplayInput };
