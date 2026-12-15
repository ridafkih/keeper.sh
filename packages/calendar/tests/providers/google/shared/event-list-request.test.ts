import { afterEach, describe, expect, it, vi } from "vitest";
import { createGoogleSyncProvider } from "../../../../src/providers/google/destination/provider";
import { fetchCalendarEvents } from "../../../../src/providers/google/source/utils/fetch-events";

interface CapturedRequest {
  headers: Headers;
  url: URL;
}

const captureRequests = (body: unknown): CapturedRequest[] => {
  const requests: CapturedRequest[] = [];
  vi.stubGlobal("fetch", vi.fn((input: Request | URL | string, init?: RequestInit) => {
    requests.push({ headers: new Headers(init?.headers), url: new URL(String(input)) });
    return Promise.resolve(Response.json(body, { status: 200 }));
  }));
  return requests;
};

const readFieldMask = (request: CapturedRequest | undefined): string[] => {
  const fields = request?.url.searchParams.get("fields") ?? "";
  const itemFields = /items\(([^)]*)\)/u.exec(fields)?.[1] ?? "";
  return itemFields.split(",");
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Google event list requests", () => {
  it("ask a source listing for compressed, partial responses that keep the sync token", async () => {
    const requests = captureRequests({ items: [], nextSyncToken: "token-1" });

    const result = await fetchCalendarEvents({
      accessToken: "token",
      calendarId: "primary",
      timeMax: new Date("2027-01-01T00:00:00.000Z"),
      timeMin: new Date("2026-01-01T00:00:00.000Z"),
    });

    expect(result.nextSyncToken).toBe("token-1");
    const [request] = requests;
    expect(request?.headers.get("user-agent")).toContain("gzip");
    expect(request?.url.searchParams.get("fields")).toContain("nextSyncToken");
    expect(request?.url.searchParams.get("fields")).toContain("nextPageToken");
    expect(readFieldMask(request)).toEqual(expect.arrayContaining([
      "id",
      "iCalUID",
      "status",
      "start",
      "end",
      "updated",
      "eventType",
      "transparency",
      "conferenceData",
      "hangoutLink",
    ]));
  });

  it("ask a destination listing for compressed, partial responses", async () => {
    const requests = captureRequests({ items: [] });
    const provider = createGoogleSyncProvider({
      accessToken: "test-token",
      accessTokenExpiresAt: new Date(Date.now() + 3_600_000),
      calendarId: "cal-1",
      externalCalendarId: "primary",
      refreshToken: "test-refresh",
      userId: "user-1",
    });

    await provider.listRemoteEvents({
      timeMax: new Date("2027-01-01T00:00:00.000Z"),
      timeMin: new Date("2026-01-01T00:00:00.000Z"),
    });

    const [request] = requests;
    expect(request?.headers.get("user-agent")).toContain("gzip");
    expect(request?.url.searchParams.get("fields")).toContain("nextPageToken");
    expect(readFieldMask(request)).toEqual(expect.arrayContaining([
      "id",
      "iCalUID",
      "summary",
      "description",
      "location",
      "start",
      "end",
      "transparency",
    ]));
  });
});
