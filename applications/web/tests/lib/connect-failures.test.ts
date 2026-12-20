import { describe, expect, it } from "vitest";
import { HttpError } from "../../src/lib/fetcher";
import {
  describeCalendarImportFailure,
  describeIcsFeedFailure,
  describeOAuthConnectFailure,
  isAccountLimitFailure,
  isAdminApprovalFailure,
} from "../../src/lib/connect-failures";

const icsRejection = (body: unknown, status = 400) => new HttpError(status, "/api/ics", body);

describe("describeOAuthConnectFailure", () => {
  it("explains that a work account needs admin approval", () => {
    expect(describeOAuthConnectFailure("admin-approval-required")).toBe(
      "Your organization needs an admin to approve Keeper.sh before this account can connect.",
    );
  });

  it("says a Microsoft account without a mailbox has nothing to sync", () => {
    expect(describeOAuthConnectFailure("no-mailbox")).toBe(
      "This Microsoft account has no Outlook mailbox to sync. Connect an account with Outlook or Exchange Online.",
    );
  });

  it("says the free plan's account limit was reached", () => {
    expect(describeOAuthConnectFailure("account-limit")).toBe(
      "The free plan includes 2 calendar accounts. Upgrade to Pro to connect more.",
    );
  });

  it("falls back to a plain retry for an unrecognised reason", () => {
    expect(describeOAuthConnectFailure("something-else")).toBe(
      "Your calendar couldn't be connected. Try again.",
    );
  });
});

describe("isAdminApprovalFailure", () => {
  it("recognises a work account waiting on its admin", () => {
    expect(isAdminApprovalFailure("admin-approval-required")).toBe(true);
  });

  it("leaves every other failure to the plain message", () => {
    expect(isAdminApprovalFailure("access-declined")).toBe(false);
    expect(isAdminApprovalFailure(undefined)).toBe(false);
  });
});

describe("isAccountLimitFailure", () => {
  it("recognises the free plan's account limit", () => {
    expect(isAccountLimitFailure("account-limit")).toBe(true);
  });

  it("leaves every other failure to the plain message", () => {
    expect(isAccountLimitFailure("unknown")).toBe(false);
    expect(isAccountLimitFailure(undefined)).toBe(false);
  });
});

describe("describeIcsFeedFailure", () => {
  it("asks for a login when the feed needs one", () => {
    expect(describeIcsFeedFailure(icsRejection({ error: "x", reason: "auth-required" }))).toEqual({
      hint: "Turn on Requires authentication and add the username and password.",
      message: "This feed needs a login.",
    });
  });

  it("says a web page is not a calendar and what link to look for", () => {
    expect(describeIcsFeedFailure(icsRejection({ error: "x", reason: "not-calendar" }))).toEqual({
      hint: "Look for a link that ends in .ics or starts with webcal://",
      message: "This link opens a web page, not a calendar.",
    });
  });

  it("says a feed is too large and how to make it smaller", () => {
    expect(describeIcsFeedFailure(icsRejection({ error: "x", reason: "too-large" }))).toEqual({
      hint: "Use a feed that covers fewer calendars or a shorter date range.",
      message: "This feed is too large to sync.",
    });
  });

  it("keeps the plan message when the account limit is reached", () => {
    expect(describeIcsFeedFailure(icsRejection({ error: "Account limit reached." }, 402))).toEqual({
      hint: null,
      message: "Account limit reached.",
    });
  });

  it("falls back to checking the link when the cause is unknown", () => {
    expect(describeIcsFeedFailure(new Error("offline"))).toEqual({
      hint: "Check the link and try again.",
      message: "This feed couldn't be reached.",
    });
  });
});

describe("describeCalendarImportFailure", () => {
  it("says the calendars are already connected on a conflict", () => {
    expect(describeCalendarImportFailure(new HttpError(409, "/api/sources/caldav"))).toBe(
      "These calendars are already connected.",
    );
  });

  it("keeps the plan message when the account limit is reached", () => {
    expect(
      describeCalendarImportFailure(
        new HttpError(402, "/api/sources/caldav", { error: "Account limit reached." }),
      ),
    ).toBe("Account limit reached.");
  });

  it("falls back to a plain retry otherwise", () => {
    expect(describeCalendarImportFailure(new Error("network"))).toBe(
      "Your calendars couldn't be imported. Try again.",
    );
  });
});
