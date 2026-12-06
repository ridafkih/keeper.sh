import { HTTP_STATUS } from "@keeper.sh/constants";
import { FreeTimeValidationError } from "@/utils/free-time";
import { InvalidSourceUrlError } from "@/utils/source-lifecycle";
import { ErrorResponse } from "@/utils/responses";
import { widelog } from "@/utils/logging";
import { MeetingPollFullError } from "./store";

const POLL_NOT_FOUND_MESSAGE = "This poll doesn't exist or has been deleted.";
const UNREADABLE_CALENDAR_MESSAGE = "This isn't a calendar file we can read.";

class UnreadableCalendarError extends Error {
  constructor(cause: unknown) {
    super(UNREADABLE_CALENDAR_MESSAGE, { cause });
    this.name = "UnreadableCalendarError";
  }
}

const readJsonBody = (request: Request): Promise<unknown> => request.json().catch(() => null);

const pollNotFoundResponse = (): Response =>
  ErrorResponse.notFound(POLL_NOT_FOUND_MESSAGE).toResponse();

const toMeetingPollErrorResponse = (error: unknown): Response => {
  if (error instanceof FreeTimeValidationError) {
    return ErrorResponse.badRequest(error.message).toResponse();
  }
  if (error instanceof MeetingPollFullError) {
    return ErrorResponse.conflict(error.message).toResponse();
  }
  if (error instanceof InvalidSourceUrlError) {
    widelog.set("meeting_poll.calendar_failure", error.reason);
    return Response.json(
      { error: error.message, reason: error.feedFailureReason },
      { status: HTTP_STATUS.BAD_REQUEST },
    );
  }
  if (error instanceof UnreadableCalendarError) {
    widelog.errorFields(error, { slug: "meeting-poll-unreadable-calendar" });
    return ErrorResponse.badRequest(error.message).toResponse();
  }
  throw error;
};

export {
  pollNotFoundResponse,
  readJsonBody,
  toMeetingPollErrorResponse,
  UnreadableCalendarError,
};
