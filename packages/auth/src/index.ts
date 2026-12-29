import { type } from "arktype";
import { betterAuth } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { signJWT } from "better-auth/crypto";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { jwt as jwtPlugin } from "better-auth/plugins";
import { oauthProvider } from "@better-auth/oauth-provider";
import { oauthProviderResourceClient } from "@better-auth/oauth-provider/resource-client";
import { passkey as passkeyPlugin } from "@better-auth/passkey";
import { checkout, polar, portal } from "@polar-sh/better-auth";
import type { Polar } from "@polar-sh/sdk";
import { Resend } from "resend";
import { usernameOnly } from "./plugins/username-only";
import { deletePolarCustomerByExternalId } from "./polar-customer-delete";
import { createPolarClient } from "./polar-client";
import { writeAuthStderr } from "./runtime-environment";
import { resolveAuthCapabilities } from "./capabilities";
import { buildVerificationEmail } from "./verification-email";
import {
  LOCAL_ACCOUNT_EMAIL_SUFFIX,
  isLocalAccountEmail,
  isLocalAuthPath,
  resolveOidcPlugin,
} from "./oidc";
import { readMcpTokenVersion } from "./mcp-token-version";
import { createAuthObservation } from "./auth-observer";
import { readSignUpAttribution } from "./sign-up-attribution";
import { keepSignedInAccount } from "./passkey-session-owner";
import type { AuthLogEntry, AuthObserver, AuthRequestOutcome } from "./auth-observer";
import {
  REGISTRATION_EMAIL_DOMAIN_MESSAGE,
  REGISTRATION_USERNAME_MESSAGE,
  isRegistrationEmailAllowed,
} from "./registration-email-domains";
import {
  EMAIL_SIGN_UP_PATH,
  USERNAME_SIGN_UP_PATH,
  createSignUpDisabledError,
  isSignUpPath,
} from "./sign-up-availability";
import { discardSignInTokens } from "./sign-in-tokens";
import type { McpTokenVersion } from "./mcp-token-version";
import {
  resolveMcpAuthOptions,
  resolveMcpJwksUrl,
} from "./mcp-config";
import {
  account as accountTable,
  jwks as jwksTable,
  oauthAccessToken as oauthAccessTokenTable,
  oauthClient as oauthClientTable,
  oauthClientAssertion as oauthClientAssertionTable,
  oauthClientResource as oauthClientResourceTable,
  oauthConsent as oauthConsentTable,
  oauthRefreshToken as oauthRefreshTokenTable,
  oauthResource as oauthResourceTable,
  passkey as passkeyTable,
  session as sessionTable,
  user as userTable,
  verification as verificationTable,
} from "@keeper.sh/database/auth-schema";
import type { BunSQLDatabase } from "drizzle-orm/bun-sql";
import type { BetterAuthPlugin } from "better-auth";

interface EmailUser {
  email: string;
  name: string;
}

interface SendEmailParams {
  user: EmailUser;
  url: string;
}

interface AuthConfig {
  database: BunSQLDatabase;
  secret: string;
  baseUrl: string;
  commercialMode?: boolean;
  polarAccessToken?: string;
  polarMode?: "sandbox" | "production";
  googleClientId?: string;
  googleClientSecret?: string;
  microsoftClientId?: string;
  microsoftClientSecret?: string;
  oidcIssuerUrl?: string;
  oidcClientId?: string;
  oidcClientSecret?: string;
  oidcProviderName?: string;
  oidcScopes?: string[] | null;
  oidcTrustEmailVerified?: boolean;
  disableLocalAuth?: boolean;
  disableSignUp?: boolean;
  resendApiKey?: string;
  passkeyRpId?: string;
  passkeyRpName?: string;
  passkeyOrigin?: string;
  trustedOrigins?: string[];
  registrationEmailDomains?: string[];
  mcpResourceUrl?: string;
  mcpApiBaseUrl?: string;
  observer?: AuthObserver;
}

interface KeeperMcpAuthSession {
  scopes: string;
  tokenVersion: McpTokenVersion;
  userId: string | null;
}

interface KeeperMcpAuthApi {
  getMcpSession: (input: { headers: Headers }) => Promise<KeeperMcpAuthSession | null>;
  getMCPProtectedResource: () => Promise<unknown>;
  getMcpOAuthConfig: () => Promise<unknown>;
}

/**
 * Better Auth's oauthProvider plugin adds API methods at runtime.
 * This type predicate verifies the methods exist so we can call them
 * without type assertions.
 */
interface OAuthProviderAuthApi {
  getOAuthServerConfig: (input: { headers: Headers }) => Promise<unknown>;
  getOpenIdConfig: (input: { headers: Headers }) => Promise<unknown>;
}

const hasOAuthProviderApi = (
  api: object,
): api is OAuthProviderAuthApi => {
  if (!("getOAuthServerConfig" in api)) {
    return false;
  }
  if (!("getOpenIdConfig" in api)) {
    return false;
  }
  if (typeof api.getOAuthServerConfig !== "function") {
    return false;
  }
  if (typeof api.getOpenIdConfig !== "function") {
    return false;
  }
  return true;
};

const mcpJwtClaimsSchema = type({
  "keeper_token_version?": "number",
  scope: "string",
  sub: "string",
  "+": "delete",
});

const MICROSOFT_CONSUMER_TENANT_ID = "9188040d-6c67-4c5b-b112-36a304b66dad";

interface MicrosoftEmailOwnershipClaims {
  email_verified?: boolean;
  tid?: string;
  xms_edov?: boolean;
}

const isMicrosoftEmailOwnershipEstablished = (
  profile: MicrosoftEmailOwnershipClaims,
): boolean => {
  if (typeof profile.email_verified === "boolean") {
    return false;
  }
  if (profile.xms_edov === true) {
    return true;
  }
  return profile.tid === MICROSOFT_CONSUMER_TENANT_ID;
};

const readSignUpEmail = (body: unknown): string | null => {
  if (typeof body !== "object" || body === null) {
    return null;
  }
  if (!("email" in body) || typeof body.email !== "string") {
    return null;
  }
  return body.email;
};

const createRegistrationEmailDomainError = (
  message: string = REGISTRATION_EMAIL_DOMAIN_MESSAGE,
): APIError =>
  new APIError("FORBIDDEN", { code: "REGISTRATION_EMAIL_DOMAIN_NOT_ALLOWED", message });

const AUTH_BASE_PATH = "/api/auth";
const EMAIL_VERIFICATION_EXPIRES_IN_SECONDS = 3600;

const createAuth = (config: AuthConfig) => {
  const {
    database,
    secret,
    baseUrl,
    commercialMode = false,
    polarAccessToken,
    polarMode,
    googleClientId,
    googleClientSecret,
    microsoftClientId,
    microsoftClientSecret,
    oidcIssuerUrl,
    oidcClientId,
    oidcClientSecret,
    oidcProviderName,
    oidcScopes,
    oidcTrustEmailVerified = false,
    disableLocalAuth,
    disableSignUp = false,
    resendApiKey,
    passkeyRpId,
    passkeyRpName,
    passkeyOrigin,
    trustedOrigins,
    registrationEmailDomains = [],
    mcpResourceUrl,
    mcpApiBaseUrl,
    observer,
  } = config;

  const observation = createAuthObservation(observer);

  const buildResendClient = (): Resend | null => {
    if (resendApiKey) {
      return new Resend(resendApiKey);
    }
    return null;
  };

  const resend = buildResendClient();
  const capabilities = resolveAuthCapabilities({
    commercialMode,
    googleClientId,
    googleClientSecret,
    microsoftClientId,
    microsoftClientSecret,
    oidcIssuerUrl,
    oidcClientId,
    oidcClientSecret,
    oidcProviderName,
    disableLocalAuth,
    disableSignUp,
    passkeyOrigin,
    passkeyRpId,
  });

  const plugins: BetterAuthPlugin[] = [];

  if (!commercialMode) {
    plugins.push(usernameOnly());
  }

  const buildPolarClient = (): Polar | null => {
    if (polarAccessToken && polarMode) {
      return createPolarClient({
        accessToken: polarAccessToken,
        server: polarMode,
      });
    }
    return null;
  };

  const polarClient = buildPolarClient();

  if (polarClient) {
    const buildCheckoutSuccessUrl = (): string => {
      if (!baseUrl) {
        return "/dashboard/billing?success=true";
      }
      return new URL("/dashboard/billing?success=true", baseUrl).toString();
    };

    const checkoutSuccessUrl = buildCheckoutSuccessUrl();

    plugins.push(
      polar({
        client: polarClient,
        createCustomerOnSignUp: true,
        use: [
          checkout({
            successUrl: checkoutSuccessUrl,
          }),
          portal(),
        ],
      }),
    );
  }

  if (commercialMode && passkeyRpId && passkeyOrigin) {
    plugins.push(
      passkeyPlugin({
        authentication: { afterVerification: keepSignedInAccount },
        origin: passkeyOrigin,
        rpID: passkeyRpId,
        rpName: passkeyRpName,
      }),
    );
  }

  const mcpOptions = resolveMcpAuthOptions({
    resourceBaseUrl: mcpResourceUrl,
    webBaseUrl: baseUrl,
  });

  if (mcpOptions) {
    plugins.push(jwtPlugin());
    plugins.push(oauthProvider(mcpOptions.oauthProvider));
  }

  const socialProviders: Parameters<typeof betterAuth>[0]["socialProviders"] = {};

  if (googleClientId && googleClientSecret) {
    socialProviders.google = {
      clientId: googleClientId,
      clientSecret: googleClientSecret,
      disableSignUp,
      prompt: "select_account",
    };
  }

  if (microsoftClientId && microsoftClientSecret) {
    socialProviders.microsoft = {
      clientId: microsoftClientId,
      clientSecret: microsoftClientSecret,
      disableSignUp,
      mapProfileToUser: (profile) => {
        if (isMicrosoftEmailOwnershipEstablished(profile)) {
          return { emailVerified: true };
        }
        return {};
      },
      prompt: "select_account",
    };
  }

  const sendVerificationEmail = async ({ user, url }: SendEmailParams) => {
    if (!resend) {
      return;
    }
    await resend.emails.send(buildVerificationEmail({ url, user }));
  };

  const resendVerificationEmail = async (user: EmailUser) => {
    const token = await signJWT(
      { email: user.email.toLowerCase() },
      secret,
      EMAIL_VERIFICATION_EXPIRES_IN_SECONDS,
    );
    const callbackURL = encodeURIComponent("/");

    await sendVerificationEmail({
      url: `${baseUrl}${AUTH_BASE_PATH}/verify-email?token=${token}&callbackURL=${callbackURL}`,
      user,
    });
  };

  const oidcEnabled = capabilities.socialProviders.oidc === true;

  const oidcPlugin = resolveOidcPlugin({
    baseUrl,
    clientId: oidcClientId,
    clientSecret: oidcClientSecret,
    disableSignUp,
    enabled: oidcEnabled,
    issuerUrl: oidcIssuerUrl,
    scopes: oidcScopes,
    trustEmailVerified: oidcTrustEmailVerified,
  });

  if (oidcPlugin) {
    plugins.push(oidcPlugin);
  }

  const localAuthDisabled = capabilities.disableLocalAuth === true;

  const auth = betterAuth({
    account: {
      accountLinking: {
        allowDifferentEmails: true,
        requireLocalEmailVerified: true,
      },
    },
    basePath: AUTH_BASE_PATH,
    baseURL: baseUrl,
    database: drizzleAdapter(database, {
      provider: "pg",
      schema: {
        account: accountTable,
        jwks: jwksTable,
        oauthAccessToken: oauthAccessTokenTable,
        oauthClient: oauthClientTable,
        oauthClientAssertion: oauthClientAssertionTable,
        oauthClientResource: oauthClientResourceTable,
        oauthConsent: oauthConsentTable,
        oauthRefreshToken: oauthRefreshTokenTable,
        oauthResource: oauthResourceTable,
        passkey: passkeyTable,
        session: sessionTable,
        user: userTable,
        verification: verificationTable,
      },
    }),
    emailAndPassword: {
      enabled: commercialMode,
      onExistingUserSignUp: async ({ user }) => {
        if (user.emailVerified) {
          return;
        }

        await resendVerificationEmail(user);
      },
      requireEmailVerification: commercialMode,
      sendResetPassword: async ({ user, url }: SendEmailParams) => {
        if (!resend) {
          return;
        }
        await resend.emails.send({
          template: {
            id: "password-reset",
            variables: { name: user.name, url },
          },
          to: user.email,
        });
      },
    },
    emailVerification: {
      autoSignInAfterVerification: true,
      sendVerificationEmail,
    },
    databaseHooks: {
      account: {
        create: { before: discardSignInTokens },
        update: { before: discardSignInTokens },
      },
      user: {
        create: {
          before: (user) => {
            if (disableSignUp) {
              return Promise.reject(createSignUpDisabledError());
            }
            if (oidcEnabled && isLocalAccountEmail(user.email)) {
              return Promise.resolve(false);
            }
            if (!isRegistrationEmailAllowed(user.email, registrationEmailDomains)) {
              return Promise.reject(createRegistrationEmailDomainError());
            }
            return Promise.resolve();
          },
          after: async (user, context) => {
            observation.userCreated(user.id, await readSignUpAttribution(context));
          },
        },
      },
    },
    logger: observation.logger,
    hooks: {
      ...observation.hooks,
      before: createAuthMiddleware((context) => {
        if (localAuthDisabled && isLocalAuthPath(context.path)) {
          throw new APIError("FORBIDDEN", {
            message: "Local authentication is disabled",
          });
        }
        if (disableSignUp && isSignUpPath(context.path)) {
          throw createSignUpDisabledError();
        }
        if (
          context.path === USERNAME_SIGN_UP_PATH
          && !isRegistrationEmailAllowed(LOCAL_ACCOUNT_EMAIL_SUFFIX, registrationEmailDomains)
        ) {
          throw createRegistrationEmailDomainError(REGISTRATION_USERNAME_MESSAGE);
        }
        if (context.path === EMAIL_SIGN_UP_PATH) {
          const email = readSignUpEmail(context.body);
          if (email && !isRegistrationEmailAllowed(email, registrationEmailDomains)) {
            throw createRegistrationEmailDomainError();
          }
        }
        return Promise.resolve();
      }),
    },
    onAPIError: {
      onError(error: unknown) {
        if (typeof error !== "object" || error === null) {
          return;
        }
        if (!("body" in error) || typeof error.body !== "object" || error.body === null) {
          return;
        }
        if (!("message" in error.body) || typeof error.body.message !== "string") {
          return;
        }

        if (error.body.message.toLowerCase().includes("invalid origin")) {
          writeAuthStderr(
            "A request has failed due to an origin mismatch. If this was meant to be a valid request, please set the `TRUSTED_ORIGINS` environment variable to include the origin you intend on accessing Keeper from.\n\nThis should be a comma-delimited array of values, for more information please refer to the documentation on GitHub. https://github.com/ridafkih/keeper.sh#accessing-keeper-from-non-localhost-urls",
          );
        }
      },
    },
    plugins,
    secret,
    socialProviders,
    trustedOrigins,
    user: {
      deleteUser: {
        afterDelete: async (user) => {
          observation.userDeleted(user.id);

          if (!polarClient) {
            return;
          }

          await deletePolarCustomerByExternalId(polarClient, user.id);
        },
        enabled: true,
      },
    },
  });

  if (mcpOptions) {
    const resourceClient = oauthProviderResourceClient();
    const resourceActions = resourceClient.getActions();
    const jwksUrl = resolveMcpJwksUrl(baseUrl, mcpApiBaseUrl);

    if (!hasOAuthProviderApi(auth.api)) {
      throw new Error("OAuth provider plugin did not register expected API methods");
    }

    const oauthApi = auth.api;

    Object.assign(auth.api, {
      getMCPProtectedResource: () =>
        resourceActions.getProtectedResourceMetadata(
          mcpOptions.protectedResourceMetadata,
        ),
      getMcpOAuthConfig: () =>
        oauthApi.getOAuthServerConfig({
          headers: new Headers(),
        }),
      getMcpSession: async ({ headers }: { headers: Headers }) => {
        const authorization = headers.get("authorization");

        if (!authorization?.startsWith("Bearer ")) {
          return null;
        }

        const accessToken = authorization.slice("Bearer ".length).trim();

        if (accessToken.length === 0) {
          return null;
        }

        const jwt = await resourceActions.verifyBearerToken(accessToken, {
          jwksUrl,
          verifyOptions: {
            audience: mcpOptions.oauthProvider.resources,
            issuer: `${baseUrl}/api/auth`,
          },
        });

        const claims = mcpJwtClaimsSchema(jwt);

        if (claims instanceof type.errors) {
          throw new TypeError(`Invalid JWT claims: ${claims.summary}`);
        }

        return {
          scopes: claims.scope,
          tokenVersion: readMcpTokenVersion(claims.keeper_token_version),
          userId: claims.sub,
        };
      },
    } satisfies KeeperMcpAuthApi);
  }

  return { auth, capabilities, polarClient: polarClient ?? null };
};

type KeeperMcpEnabledAuth<TAuth = ReturnType<typeof betterAuth>> = TAuth & {
  api: KeeperMcpAuthApi;
};

const isKeeperMcpEnabledAuth = <TAuth extends { api: object }>(
  auth: TAuth,
): auth is TAuth & { api: KeeperMcpAuthApi } => {
  if (!("getMcpSession" in auth.api)) {
    return false;
  }
  if (!("getMCPProtectedResource" in auth.api)) {
    return false;
  }
  if (!("getMcpOAuthConfig" in auth.api)) {
    return false;
  }
  return true;
};

type AuthResult = ReturnType<typeof createAuth>;

export {
  createAuth,
  hasOAuthProviderApi,
  isKeeperMcpEnabledAuth,
};
export { resolveAuthCapabilities } from "./capabilities";
export { POLAR_API_VERSION, POLAR_VERSION_HEADER, createPolarClient } from "./polar-client";
export { routeOidcCallbackRequest } from "./oidc";
export { parseRegistrationEmailDomains } from "./registration-email-domains";
export {
  KEEPER_API_DEFAULT_SCOPE,
  KEEPER_API_DESTINATION_SCOPE,
  KEEPER_API_EVENT_SCOPE,
  KEEPER_API_MAPPING_SCOPE,
  KEEPER_API_READ_SCOPE,
  KEEPER_API_RESOURCE_SCOPES,
  KEEPER_API_SCOPES,
  KEEPER_API_SOURCE_SCOPE,
  KEEPER_API_SYNC_SCOPE,
  KEEPER_API_WRITE_SCOPE,
} from "./mcp-config";
export {
  CURRENT_MCP_TOKEN_VERSION,
  LEGACY_MCP_TOKEN_VERSION,
  resolveMissingMcpScope,
} from "./mcp-token-version";
export type {
  AuthConfig,
  AuthLogEntry,
  AuthObserver,
  AuthRequestOutcome,
  AuthResult,
  KeeperMcpAuthApi,
  KeeperMcpAuthSession,
  KeeperMcpEnabledAuth,
  McpTokenVersion,
};
