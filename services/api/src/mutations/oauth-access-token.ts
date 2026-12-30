import { createCoordinatedRefresher } from "@keeper.sh/calendar";
import type { RefreshLockStore } from "@keeper.sh/calendar";
import type { KeeperDatabase } from "@/types";

interface OAuthTokenRefresher {
  getProvider: (providerId: string) => { refreshAccessToken: (refreshToken: string) => Promise<{ access_token: string; expires_in: number }> } | undefined;
}

interface AccessTokenDependencies {
  database: KeeperDatabase;
  oauthTokenRefresher?: OAuthTokenRefresher;
  refreshLockStore?: RefreshLockStore | null;
}

const TOKEN_REFRESH_BUFFER_MS = 60_000;

const ensureValidAccessToken = async (
  provider: string,
  oauth: { credentialId: string; accessToken: string; refreshToken: string; expiresAt: Date },
  accountId: string,
  deps: AccessTokenDependencies,
): Promise<string> => {
  if (oauth.expiresAt.getTime() > Date.now() + TOKEN_REFRESH_BUFFER_MS) {
    return oauth.accessToken;
  }

  if (!deps.oauthTokenRefresher) {
    return oauth.accessToken;
  }

  const oauthProvider = deps.oauthTokenRefresher.getProvider(provider);
  if (!oauthProvider) {
    return oauth.accessToken;
  }

  const refresher = createCoordinatedRefresher({
    database: deps.database,
    oauthCredentialId: oauth.credentialId,
    calendarAccountId: accountId,
    refreshLockStore: deps.refreshLockStore ?? null,
    rawRefresh: (refreshToken) => oauthProvider.refreshAccessToken(refreshToken),
  });

  const result = await refresher(oauth.refreshToken);
  return result.access_token;
};

export { ensureValidAccessToken };
export type { AccessTokenDependencies, OAuthTokenRefresher };
