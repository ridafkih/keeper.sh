import { describe, expect, it, vi } from "vitest";
import { withAccountDisplay as sourceDisplay } from "@/provider-display";
import { withAccountDisplay as accountDisplay } from "@/utils/provider-display";

const FEED = "https://alice:s3cret@calendar.example.com/private-key/basic.ics?token=secret";
const ORIGIN = "https://calendar.example.com";
const source = {
  calendarType: "ical",
  calendarUrl: FEED,
  id: "calendar-1",
  provider: "ics",
  url: FEED,
};

vi.mock("@/context", () => ({
  database: {
    select: () => ({
      from: () => ({
        innerJoin: () => ({
          leftJoin: () => ({
            where: () => ({ limit: () => Promise.resolve([source]) }),
          }),
        }),
      }),
    }),
  },
}));

vi.mock("@/utils/middleware", () => ({
  withAuth: (handler: unknown) => handler,
  withWideEvent: (handler: unknown) => handler,
}));

vi.mock("@/utils/source-destination-mappings", () => ({
  getDestinationsForSource: () => Promise.resolve(["destination-1"]),
  getSourcesForDestination: () => Promise.resolve([]),
}));

const { getSourceCalendar } = await import("@/routes/api/sources/[id]");

it("returns only the feed origin in calendar settings and preserves the stored URL", async () => {
  const response = await getSourceCalendar({
    params: { id: source.id },
    request: new Request("https://keeper.test.invalid/api/sources/calendar-1"),
    userId: "user-1",
  });

  expect(await response.json()).toMatchObject({
    calendarUrl: ORIGIN,
    destinationIds: ["destination-1"],
    id: source.id,
    sourceIds: [],
    url: ORIGIN,
  });
  expect(source.url).toBe(FEED);
});

describe.each([accountDisplay, sourceDisplay])("account and source lists", (display) => {
  it.each([null, FEED])("protects both new and migrated ICS accounts", (accountIdentifier) => {
    const account = { accountIdentifier, displayName: FEED, email: null, provider: "ics" };
    const result = display(account);
    expect(result).toMatchObject({
      accountIdentifier: ORIGIN,
      accountLabel: ORIGIN,
      displayName: ORIGIN,
    });
    expect(account.displayName).toBe(FEED);
  });

  it("does not fall back to malformed feed URLs", () => {
    const result = display({ accountIdentifier: null, displayName: "bad feed", email: null, provider: "ics" });
    expect(result.accountLabel).toBe("ICS Feed");
    expect(result.displayName).toBeNull();
  });

  it("preserves other providers' labels", () => {
    const account = { accountIdentifier: "id", displayName: "Work", email: "a@example.com", provider: "google" };
    expect(display(account)).toMatchObject({ ...account, accountIdentifier: account.email, accountLabel: account.email });
  });
});
