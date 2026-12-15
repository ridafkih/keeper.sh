import { describe, expect, it } from "vitest";
import { createSourceVersionStore } from "../../../src/core/source/source-version-store";

const createRedis = () => {
  const values = new Map<string, string>();
  return {
    get: (key: string) => Promise.resolve(values.get(key) ?? null),
    setex: (key: string, _seconds: number, value: string) => {
      values.set(key, value);
      return Promise.resolve("OK");
    },
    values,
  };
};

describe("createSourceVersionStore", () => {
  it("reads back the version it wrote under the same scope", async () => {
    const redis = createRedis();
    await createSourceVersionStore(redis, "calendar-1", "scope-a").write("v1");

    expect(await createSourceVersionStore(redis, "calendar-1", "scope-a").read()).toBe("v1");
  });

  it("ignores a version written under another scope", async () => {
    const redis = createRedis();
    await createSourceVersionStore(redis, "calendar-1", "scope-a").write("v1");

    expect(await createSourceVersionStore(redis, "calendar-1", "scope-b").read()).toBeNull();
  });

  it("keeps calendars apart", async () => {
    const redis = createRedis();
    await createSourceVersionStore(redis, "calendar-1").write("v1");

    expect(await createSourceVersionStore(redis, "calendar-2").read()).toBeNull();
  });

  it("reads nothing from an unreachable or corrupt store", async () => {
    const failing = {
      get: () => Promise.reject(new Error("down")),
      setex: () => Promise.reject(new Error("down")),
    };
    const corrupt = { get: () => Promise.resolve("{not json"), setex: () => Promise.resolve("OK") };

    expect(await createSourceVersionStore(failing, "calendar-1").read()).toBeNull();
    await expect(createSourceVersionStore(failing, "calendar-1").write("v1")).resolves.toBeUndefined();
    expect(await createSourceVersionStore(corrupt, "calendar-1").read()).toBeNull();
  });
});
