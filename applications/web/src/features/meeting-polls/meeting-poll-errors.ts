import { icsFeedFailureReasonSchema, readApiErrorMessage } from "@keeper.sh/data-schemas";
import type { IcsFeedFailureReason } from "@keeper.sh/data-schemas";
import { HttpError } from "@/lib/fetcher";

const FALLBACK_MESSAGE = "Something went wrong. Try again.";

const CALENDAR_LINK_FAILURES: Record<IcsFeedFailureReason, string> = {
  "auth-required": "This link needs a login. Use the calendar's private or secret link, or upload an .ics file.",
  "not-calendar": "This link opens a web page, not a calendar. Look for a link that ends in .ics or starts with webcal://",
  "not-found": "Nothing was found at this link. Check that it's the full link.",
  "too-large": "This calendar is too large to read. Export a shorter date range as an .ics file and upload that.",
  unreachable: "This link couldn't be reached. Check it and try again.",
};

const readFailureReason = (body: unknown): IcsFeedFailureReason | null => {
  if (typeof body !== "object" || body === null || !("reason" in body)) {
    return null;
  }
  if (!icsFeedFailureReasonSchema.allows(body.reason)) {
    return null;
  }
  return body.reason;
};

const describeMeetingPollError = (error: unknown): string => {
  if (!(error instanceof HttpError)) {
    return FALLBACK_MESSAGE;
  }
  const reason = readFailureReason(error.body);
  if (reason) {
    return CALENDAR_LINK_FAILURES[reason];
  }
  return readApiErrorMessage(error.body) ?? FALLBACK_MESSAGE;
};

export { describeMeetingPollError };
