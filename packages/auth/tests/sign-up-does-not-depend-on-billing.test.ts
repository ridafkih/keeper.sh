import { PGlite } from "@electric-sql/pglite";
import { user as userTable } from "@keeper.sh/database/auth-schema";
import type { BunSQLDatabase } from "drizzle-orm/bun-sql";
import { drizzle } from "drizzle-orm/pglite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAuth } from "../src/index";

const BASE_URL = "http://localhost:3000";
const SECRET = "test-secret-for-sign-up-while-billing-is-unavailable";
const POLAR_ORIGIN = "https://sandbox-api.polar.sh";
const EMAIL = "person@example.com";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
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

interface PolarRequest {
  body: unknown;
  method: string;
  path: string;
}

let polarAvailable = false;
let polarCustomers: Record<string, unknown>[] = [];
let polarRequests: PolarRequest[] = [];
let authLogs: string[] = [];

const buildPolarCustomer = (fields: Record<string, unknown>) => ({
  avatar_url: "https://example.com/avatar.png",
  billing_address: null,
  created_at: "2026-01-01T00:00:00Z",
  default_payment_method_id: null,
  deleted_at: null,
  email_verified: false,
  external_id: null,
  id: "customer-1",
  locale: null,
  metadata: {},
  modified_at: null,
  organization_id: "organization-1",
  tax_id: null,
  type: "individual",
  ...fields,
});

const encodeSegment = (value: object): string =>
  Buffer.from(JSON.stringify(value)).toString("base64url");

const respondAsGoogle = (): Response => {
  const claims = { email: EMAIL, email_verified: true, name: "Person", sub: "subject-1" };
  return Response.json({
    access_token: "google-token",
    id_token: `${encodeSegment({ alg: "none" })}.${encodeSegment(claims)}.signature`,
    token_type: "Bearer",
  });
};

const respondAsPolar = async (request: Request): Promise<Response> => {
  const { pathname } = new URL(request.url);
  const text = await request.text();
  const body: Record<string, unknown> = JSON.parse(text || "{}");
  polarRequests.push({ body, method: request.method, path: pathname });

  if (!polarAvailable) {
    return Response.json({ error: "invalid_token" }, { status: 401 });
  }
  if (request.method === "GET" && pathname === "/v1/customers/") {
    return Response.json({
      items: polarCustomers,
      pagination: { max_page: 1, total_count: polarCustomers.length },
    });
  }
  if (request.method === "POST" && pathname === "/v1/customers/") {
    const customer = buildPolarCustomer(body);
    polarCustomers.push(customer);
    return Response.json(customer, { status: 201 });
  }
  if (request.method === "PATCH" && pathname.startsWith("/v1/customers/")) {
    return Response.json(buildPolarCustomer({ ...polarCustomers[0], ...body }));
  }
  return Response.json({ error: "ResourceNotFound", detail: "Not found" }, { status: 404 });
};

beforeEach(() => {
  polarAvailable = false;
  polarCustomers = [];
  polarRequests = [];
  authLogs = [];
  const realFetch = globalThis.fetch;
  vi.stubGlobal("fetch", (input: string | Request, init?: RequestInit) => {
    const request = new Request(input as string, init);
    if (new URL(request.url).origin === POLAR_ORIGIN) {
      return respondAsPolar(request);
    }
    if (request.url === GOOGLE_TOKEN_URL) {
      return Promise.resolve(respondAsGoogle());
    }
    return realFetch(input, init);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const createBilledAuth = async () => {
  const client = new PGlite();
  await client.exec(AUTH_DDL);
  const database = drizzle(client);
  const { auth } = createAuth({
    baseUrl: BASE_URL,
    commercialMode: true,
    database: database as unknown as BunSQLDatabase,
    googleClientId: "google-client-id",
    googleClientSecret: "google-client-secret",
    observer: {
      onAuthLog: ({ message }) => authLogs.push(message),
      onRequestResolved: () => null,
      onUserCreated: () => null,
      onUserDeleted: () => null,
    },
    polarAccessToken: "polar-token",
    polarMode: "sandbox",
    secret: SECRET,
  });
  return { auth, database };
};

type BilledAuth = Awaited<ReturnType<typeof createBilledAuth>>;

const post = (auth: BilledAuth["auth"], path: string, body: object, cookie?: string) =>
  auth.handler(
    new Request(`${BASE_URL}/api/auth${path}`, {
      body: JSON.stringify(body),
      headers: {
        "content-type": "application/json",
        origin: BASE_URL,
        ...(cookie && { cookie }),
      },
      method: "POST",
    }),
  );

const signUp = (auth: BilledAuth["auth"]) =>
  post(auth, "/sign-up/email", { email: EMAIL, name: "Person", password: PASSWORD });

const readCookies = (response: Response): string =>
  response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0] ?? "")
    .join("; ");

const signIn = async ({ auth, database }: BilledAuth): Promise<string> => {
  await database.update(userTable).set({ emailVerified: true });
  const response = await post(auth, "/sign-in/email", { email: EMAIL, password: PASSWORD });
  expect(response.status).toBe(200);
  return readCookies(response);
};

const readOnlyUserId = async (database: BilledAuth["database"]): Promise<string> => {
  const users = await database.select().from(userTable);
  expect(users).toHaveLength(1);
  return users[0]?.id ?? "";
};

const listPolarWrites = (): PolarRequest[] =>
  polarRequests.filter(({ method }) => method !== "GET");

describe("signing up while the billing provider rejects requests", () => {
  it("creates an account for an email sign-up and logs the billing failure", async () => {
    const { auth, database } = await createBilledAuth();

    const response = await signUp(auth);

    expect(response.status).toBe(200);
    await readOnlyUserId(database);
    expect(authLogs).toContainEqual(expect.stringContaining("Polar customer creation failed"));
  });

  it("creates an account for a provider sign-in", async () => {
    const { auth, database } = await createBilledAuth();
    const start = await post(auth, "/sign-in/social", { callbackURL: "/dashboard", provider: "google" });
    const { url } = (await start.json()) as { url: string };
    const callback = new URL(`${BASE_URL}/api/auth/callback/google`);
    callback.searchParams.set("code", "google-code");
    callback.searchParams.set("state", new URL(url).searchParams.get("state") ?? "");

    const response = await auth.handler(
      new Request(callback.toString(), { headers: { cookie: readCookies(start) } }),
    );

    expect(response.headers.get("location")).toBe("/dashboard");
    await readOnlyUserId(database);
  });

  it("creates the missing customer before the user's first checkout", async () => {
    const billed = await createBilledAuth();
    await signUp(billed.auth);
    const cookie = await signIn(billed);
    const userId = await readOnlyUserId(billed.database);
    polarAvailable = true;
    polarRequests = [];

    await post(billed.auth, "/checkout", { products: ["product-1"] }, cookie);

    expect(listPolarWrites()).toEqual([
      {
        body: expect.objectContaining({ email: EMAIL, external_id: userId, name: "Person" }),
        method: "POST",
        path: "/v1/customers/",
      },
      {
        body: expect.objectContaining({ external_customer_id: userId }),
        method: "POST",
        path: "/v1/checkouts/",
      },
    ]);
  });
});

describe("signing up while the billing provider is available", () => {
  it("creates one customer that belongs to the user, and checkout reuses it", async () => {
    polarAvailable = true;
    const billed = await createBilledAuth();
    await signUp(billed.auth);
    const userId = await readOnlyUserId(billed.database);

    expect(polarCustomers).toEqual([
      expect.objectContaining({ email: EMAIL, external_id: userId }),
    ]);

    const cookie = await signIn(billed);
    await post(billed.auth, "/checkout", { products: ["product-1"] }, cookie);

    expect(polarCustomers).toHaveLength(1);
    expect(authLogs).not.toContainEqual(expect.stringContaining("Polar customer creation failed"));
  });

  it("links a customer that already has the email", async () => {
    polarAvailable = true;
    polarCustomers = [buildPolarCustomer({ email: EMAIL, name: "Person" })];
    const { auth, database } = await createBilledAuth();
    await signUp(auth);
    const userId = await readOnlyUserId(database);

    expect(listPolarWrites()).toEqual([
      { body: { external_id: userId }, method: "PATCH", path: "/v1/customers/customer-1" },
    ]);
  });
});
