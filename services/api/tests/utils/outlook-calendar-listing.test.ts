import { describe, expect, it } from "vitest";
import { toOutlookCalendarListing } from "../../src/utils/outlook-calendar-listing";

const calendars = [
  { id: "cal-family", name: "Your Family", owner: { address: "YourFamily_1234@groups.outlook.com", name: "Your Family" } },
  { id: "cal-default", isDefaultCalendar: true, name: "Calendar", owner: { address: "outlook_00037FFE12345678@outlook.com" } },
  { id: "cal-shared", name: "Team", owner: { address: "colleague@example.com", name: "Colleague" } },
  { id: "cal-own", name: "Work", owner: { address: "me@example.com" } },
];

describe("toOutlookCalendarListing", () => {
  it("returns every calendar with owned ones first and shared ones marked", () => {
    const listing = toOutlookCalendarListing(calendars, {
      email: "me@example.com",
      providerAccountId: "00037ffe12345678",
    });

    expect(listing).toEqual([
      { id: "cal-default", isOwned: true, primary: true, summary: "Calendar" },
      { id: "cal-own", isOwned: true, primary: false, summary: "Work" },
      { id: "cal-family", isOwned: false, ownerName: "Your Family", primary: false, summary: "Your Family" },
      { id: "cal-shared", isOwned: false, ownerName: "Colleague", primary: false, summary: "Team" },
    ]);
  });

  it("treats every calendar as owned when the account has no stored email", () => {
    const listing = toOutlookCalendarListing(calendars, { email: null, providerAccountId: null });

    expect(listing.every((calendar) => calendar.isOwned)).toBe(true);
    expect(listing.map((calendar) => calendar.id)).toEqual(["cal-family", "cal-default", "cal-shared", "cal-own"]);
  });
});
