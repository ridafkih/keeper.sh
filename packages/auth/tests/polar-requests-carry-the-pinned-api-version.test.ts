import { describe, expect, it } from "vitest";
import { POLAR_API_VERSION, createPolarClient } from "../src/polar-client";

describe("createPolarClient", () => {
  it("sends the pinned Polar-Version header on every request", async () => {
    const seen: string[] = [];
    const fetcher = (request: Request): Promise<Response> => {
      seen.push(request.headers.get("Polar-Version") ?? "");
      return Promise.resolve(
        Response.json({ items: [], pagination: { total_count: 0, max_page: 0 } }),
      );
    };
    const client = createPolarClient({ accessToken: "token", fetcher, server: "sandbox" });

    await client.customers.list({});
    await client.subscriptions.list({});

    expect(POLAR_API_VERSION).toBe("2026-10");
    expect(seen).toEqual(["2026-10", "2026-10"]);
  });
});
