import { PGlite } from "@electric-sql/pglite";
import { user as userTable } from "@keeper.sh/database/auth-schema";
import { handleOAuthUserInfo } from "better-auth/oauth2";
import type { BunSQLDatabase } from "drizzle-orm/bun-sql";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createAuth } from "../src/index";

const BASE_URL = "http://localhost:3000";
const PASSWORD = "a-long-enough-password";

const AUTH_DDL = `
create table "user" (
  "id" text primary key,
  "agentFeedbackEnabled" boolean not null default true,
  "createdAt" timestamptz not null default now(),
  "email" text not null unique,
  "emailVerified" boolean not null default false,
  "image" text,
  "name" text not null,
  "updatedAt" timestamptz not null default now(),
  "username" text unique
);
create table "session" (
  "id" text primary key,
  "createdAt" timestamptz not null default now(),
  "expiresAt" timestamptz not null,
  "ipAddress" text,
  "token" text not null unique,
  "updatedAt" timestamptz not null default now(),
  "userAgent" text,
  "userId" text not null references "user"("id") on delete cascade
);
create table "account" (
  "id" text primary key,
  "accessToken" text,
  "accessTokenExpiresAt" timestamptz,
  "accountId" text not null,
  "createdAt" timestamptz not null default now(),
  "idToken" text,
  "password" text,
  "providerId" text not null,
  "refreshToken" text,
  "refreshTokenExpiresAt" timestamptz,
  "scope" text,
  "updatedAt" timestamptz not null default now(),
  "userId" text not null references "user"("id") on delete cascade
);
create table "verification" (
  "id" text primary key,
  "createdAt" timestamptz not null default now(),
  "expiresAt" timestamptz not null,
  "identifier" text not null,
  "updatedAt" timestamptz not null default now(),
  "value" text not null
);
`;

interface InstanceOptions {
  commercialMode: boolean;
  disableSignUp?: boolean;
}

const createTestDatabase = async () => {
  const client = new PGlite();
  await client.exec(AUTH_DDL);
  return drizzle(client);
};

type TestDatabase = Awaited<ReturnType<typeof createTestDatabase>>;

const createInstance = (database: TestDatabase, options: InstanceOptions) =>
  createAuth({
    baseUrl: BASE_URL,
    database: database as unknown as BunSQLDatabase,
    googleClientId: "google-client-id",
    googleClientSecret: "google-client-secret",
    microsoftClientId: "microsoft-client-id",
    microsoftClientSecret: "microsoft-client-secret",
    oidcClientId: "oidc-client-id",
    oidcClientSecret: "oidc-client-secret",
    oidcIssuerUrl: "https://id.example.com",
    secret: "test-secret-for-disabled-sign-ups",
    ...options,
  }).auth;

type TestAuth = ReturnType<typeof createInstance>;

const postJson = (auth: TestAuth, path: string, body: object) =>
  auth.handler(
    new Request(`${BASE_URL}/api/auth${path}`, {
      body: JSON.stringify(body),
      headers: { "content-type": "application/json", origin: BASE_URL },
      method: "POST",
    }),
  );

const countUsers = async (database: TestDatabase) => {
  const users = await database.select({ id: userTable.id }).from(userTable);
  return users.length;
};

const signInWithProvider = async (auth: TestAuth, providerId: string, subject: string) => {
  const context = await auth.$context;
  const provider = context.socialProviders.find(({ id }) => id === providerId);
  if (!provider) {
    throw new Error(`${providerId} is not configured`);
  }

  return handleOAuthUserInfo({ context } as never, {
    account: { accountId: subject, providerId },
    disableSignUp: provider.options?.disableSignUp,
    userInfo: {
      email: `${subject}@example.com`,
      emailVerified: true,
      id: subject,
      name: "Person",
    },
  } as never);
};

const PROVIDERS = ["google", "microsoft", "oidc"];

beforeAll(() => {
  vi.stubGlobal("fetch", () =>
    Promise.resolve(
      Response.json({
        authorization_endpoint: "https://id.example.com/authorize",
        issuer: "https://id.example.com",
        jwks_uri: "https://id.example.com/jwks",
        token_endpoint: "https://id.example.com/token",
        userinfo_endpoint: "https://id.example.com/userinfo",
      }),
    ));
});

afterAll(() => {
  vi.unstubAllGlobals();
});

describe("an instance with sign-ups disabled", () => {
  it.each([
    {
      body: { password: PASSWORD, username: "newcomer" },
      commercialMode: false,
      path: "/username-only/sign-up",
    },
    {
      body: { email: "newcomer@example.com", name: "Newcomer", password: PASSWORD },
      commercialMode: true,
      path: "/sign-up/email",
    },
  ])("refuses $path and creates no account", async ({ body, commercialMode, path }) => {
    const database = await createTestDatabase();
    const auth = createInstance(database, { commercialMode, disableSignUp: true });

    const response = await postJson(auth, path, body);

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      code: "SIGN_UP_DISABLED",
      message: "Sign-ups are disabled on this instance",
    });
    expect(await countUsers(database)).toBe(0);
  });

  it.each(PROVIDERS)("refuses a first-time %s sign-in", async (providerId) => {
    const database = await createTestDatabase();
    const auth = createInstance(database, { commercialMode: false, disableSignUp: true });

    const result = await signInWithProvider(auth, providerId, "newcomer");

    expect(result.error).toBe("signup disabled");
    expect(await countUsers(database)).toBe(0);
  });

  it("refuses any other path that creates a user through the auth library", async () => {
    const database = await createTestDatabase();
    const auth = createInstance(database, { commercialMode: false, disableSignUp: true });
    const { internalAdapter } = await auth.$context;

    await expect(
      internalAdapter.createUser(
        { email: "newcomer@example.com", emailVerified: true, name: "Newcomer" },
        { method: "test" } as never,
      ),
    ).rejects.toThrow("Sign-ups are disabled on this instance");
    expect(await countUsers(database)).toBe(0);
  });

  it("keeps signing in an existing username account", async () => {
    const database = await createTestDatabase();
    const credentials = { password: PASSWORD, username: "regular" };
    await postJson(
      createInstance(database, { commercialMode: false }),
      "/username-only/sign-up",
      credentials,
    );

    const response = await postJson(
      createInstance(database, { commercialMode: false, disableSignUp: true }),
      "/username-only/sign-in",
      credentials,
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("set-cookie")).toContain("session_token");
  });

  it.each(PROVIDERS)("keeps signing in an existing %s account", async (providerId) => {
    const database = await createTestDatabase();
    const open = createInstance(database, { commercialMode: false });
    const first = await signInWithProvider(open, providerId, "regular");
    const closed = createInstance(database, { commercialMode: false, disableSignUp: true });

    const second = await signInWithProvider(closed, providerId, "regular");

    expect(first.error).toBeNull();
    expect(second.error).toBeNull();
    expect(second.data?.user.id).toBe(first.data?.user.id);
    expect(await countUsers(database)).toBe(1);
  });
});
