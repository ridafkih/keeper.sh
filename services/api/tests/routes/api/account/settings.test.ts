import { beforeAll, describe, expect, it, vi } from "vitest";
import type {
  AccountSettings,
  AccountSettingsStore,
  handleGetAccountSettings as handleGetFn,
  handlePatchAccountSettings as handlePatchFn,
} from "../../../../src/routes/api/account/settings";

vi.mock("../../../../src/utils/middleware", () => ({
  withAuth: (handler: unknown) => handler,
  withWideEvent: (handler: unknown) => handler,
}));
vi.mock("../../../../src/utils/logging", () => ({
  widelog: { set: vi.fn() },
}));
vi.mock("../../../../src/context", () => ({ database: {} }));

let handleGet: typeof handleGetFn = () => Promise.reject(new Error("Module not loaded"));
let handlePatch: typeof handlePatchFn = () => Promise.reject(new Error("Module not loaded"));

beforeAll(async () => {
  ({
    handleGetAccountSettings: handleGet,
    handlePatchAccountSettings: handlePatch,
  } = await import("../../../../src/routes/api/account/settings"));
});

const createStore = (initial: Record<string, AccountSettings>) => {
  const settings = new Map(Object.entries(initial));
  const writes: [string, Partial<AccountSettings>][] = [];
  const store: AccountSettingsStore = {
    read: (userId) => Promise.resolve(settings.get(userId) ?? null),
    write: (userId, update) => {
      writes.push([userId, update]);
      const existing = settings.get(userId);
      if (!existing) {
        return Promise.resolve(null);
      }
      const next = { ...existing, ...update };
      settings.set(userId, next);
      return Promise.resolve(next);
    },
  };
  return { store, writes };
};

describe("account settings", () => {
  it("reports account settings for the user", async () => {
    const { store } = createStore({ "user-1": { agentFeedbackEnabled: true, weekStartsOn: 0 } });

    const response = await handleGet("user-1", store);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ agentFeedbackEnabled: true, weekStartsOn: 0 });
  });

  it("lets the user opt out of agent feedback", async () => {
    const { store, writes } = createStore({ "user-1": { agentFeedbackEnabled: true, weekStartsOn: 0 } });

    const response = await handlePatch("user-1", { agentFeedbackEnabled: false }, store);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ agentFeedbackEnabled: false, weekStartsOn: 0 });
    expect(writes).toEqual([["user-1", { agentFeedbackEnabled: false }]]);
  });

  it("lets the user opt back in", async () => {
    const { store } = createStore({ "user-1": { agentFeedbackEnabled: false, weekStartsOn: 0 } });

    const response = await handlePatch("user-1", { agentFeedbackEnabled: true }, store);

    expect(await response.json()).toEqual({ agentFeedbackEnabled: true, weekStartsOn: 0 });
  });

  it.each([
    ["a non-boolean value", { agentFeedbackEnabled: "no" }],
    ["an unknown field", { agentFeedbackEnabled: false, email: "person@example.com" }],
    ["an invalid week start", { weekStartsOn: 7 }],
    ["an empty body", {}],
    ["no body", null],
  ])("rejects %s without writing", async (_label, body) => {
    const { store, writes } = createStore({ "user-1": { agentFeedbackEnabled: true, weekStartsOn: 0 } });

    const response = await handlePatch("user-1", body, store);

    expect(response.status).toBe(400);
    expect(writes).toHaveLength(0);
  });

  it("updates week start without changing other settings", async () => {
    const { store, writes } = createStore({ "user-1": { agentFeedbackEnabled: true, weekStartsOn: 0 } });

    const response = await handlePatch("user-1", { weekStartsOn: 1 }, store);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ agentFeedbackEnabled: true, weekStartsOn: 1 });
    expect(writes).toEqual([["user-1", { weekStartsOn: 1 }]]);
  });

  it("answers not found for a user that no longer exists", async () => {
    const { store } = createStore({});

    const readResponse = await handleGet("gone", store);
    const writeResponse = await handlePatch("gone", { agentFeedbackEnabled: false }, store);

    expect(readResponse.status).toBe(404);
    expect(writeResponse.status).toBe(404);
  });
});
