import { PGlite } from "@electric-sql/pglite";
import { createAuth } from "@keeper.sh/auth";
import { createOAuthProviders } from "@keeper.sh/calendar";
import type { BunSQLDatabase } from "drizzle-orm/bun-sql";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AUTH_DDL } from "../../../../fixtures/auth-schema";

const BASE_URL = "https://keeper.test.invalid";
const client = new PGlite();
const database = drizzle(client) as unknown as BunSQLDatabase;
const { auth } = createAuth({
  baseUrl: BASE_URL,
  commercialMode: false,
  database,
  secret: "test-secret-for-calendar-session-binding",
});

const credentials = { clientId: "client", clientSecret: "secret" };
const states = new Map<string, string>();
const oauthProviders = createOAuthProviders({ google: credentials, microsoft: credentials }, {
  consume: (key) => {
    const state = states.get(key);
    states.delete(key);
    return Promise.resolve(state ?? null);
  },
  set: (key, value) => {
    states.set(key, value);
    return Promise.resolve();
  },
});

const exchange = vi.fn(() => Promise.resolve({
  access_token: "access", expires_in: 3600, refresh_token: "refresh", scope: "calendar",
}));
const storeCredential = vi.fn((_userId: string) => Promise.resolve("credential-1"));

vi.mock("@/context", () => ({
  auth, baseUrl: BASE_URL, database, oauthProviders,
  premiumService: { getUserPlan: () => Promise.resolve("free") },
}));
vi.mock("@/env", () => ({ default: {} }));
vi.mock("@/utils/oauth-source-credentials", () => ({ createOAuthSourceCredential: storeCredential }));
vi.mock("@/utils/oauth-sources", () => ({
  importOAuthAccountCalendars: () => Promise.resolve("account-1"),
}));
vi.mock("@/utils/user-milestones", () => ({ noteUserMilestone: () => Promise.resolve() }));

const { GET: authorize } = await import("@/routes/api/sources/authorize");
const { GET: callback } = await import("@/routes/api/sources/callback/[provider]");

const signUp = async (username: string) => {
  const response = await auth.handler(new Request(`${BASE_URL}/api/auth/username-only/sign-up`, {
    body: JSON.stringify({ password: "a-long-enough-password", username }),
    headers: { "content-type": "application/json", origin: BASE_URL },
    method: "POST",
  }));
  const cookie = response.headers.getSetCookie().map((part) => part.split(";")[0]).join("; ");
  const session = await auth.api.getSession({ headers: new Headers({ cookie }) });
  if (!session) {
    throw new Error("Missing test session");
  }
  return { cookie, userId: session.user.id };
};

await client.exec(AUTH_DDL);
const owner = await signUp("calendar-owner");
const other = await signUp("other-user");

afterAll(async () => {
  await client.close();
});

const startConnect = async (provider: string): Promise<URL> => {
  const response = await authorize(new Request(`${BASE_URL}/api/sources/authorize?provider=${provider}`, {
    headers: { cookie: owner.cookie },
  }), {});
  const consent = new URL(response.headers.get("location") ?? "");
  const url = new URL(consent.searchParams.get("redirect_uri") ?? "");
  expect(url.href).toBe(`${BASE_URL}/api/sources/callback/${provider}`);
  url.searchParams.set("state", consent.searchParams.get("state") ?? "");
  url.searchParams.set("code", "code-1");
  return url;
};

const completeConnect = async (url: URL, provider: string, cookie: string): Promise<URL> => {
  const response = await callback(new Request(url.href, { headers: { cookie } }), { provider });
  return new URL(response.headers.get("location") ?? "");
};

describe.each(["google", "outlook"])("%s calendar connection", (provider) => {
  beforeEach(() => {
    vi.clearAllMocks();
    const service = oauthProviders.getProvider(provider);
    if (!service) {
      throw new Error("Missing test provider");
    }
    service.exchangeCodeForTokens = exchange;
    service.fetchUserInfo = () => Promise.resolve({ email: "person@test.invalid", id: "provider-account" });
  });

  it.each([
    ["no session", ""],
    ["another user's session", other.cookie],
  ] as const)("rejects %s before exchanging the code", async (_label, cookie) => {
    const url = await startConnect(provider);
    const location = await completeConnect(url, provider, cookie);
    expect(location.searchParams.get("source")).toBe("error");
    expect(location.searchParams.get("reason")).toBe("expired");
    expect(exchange).not.toHaveBeenCalled();
    expect(storeCredential).not.toHaveBeenCalled();
  });

  it("connects once for the signed-in owner", async () => {
    const url = await startConnect(provider);
    const location = await completeConnect(url, provider, owner.cookie);
    expect(location.pathname).toBe("/dashboard/accounts/account-1/setup");
    expect(storeCredential.mock.calls[0]?.[0]).toBe(owner.userId);

    const repeated = await completeConnect(url, provider, owner.cookie);
    expect(repeated.searchParams.get("reason")).toBe("expired");
    expect(exchange).toHaveBeenCalledTimes(1);
    expect(storeCredential).toHaveBeenCalledTimes(1);
  });
});
