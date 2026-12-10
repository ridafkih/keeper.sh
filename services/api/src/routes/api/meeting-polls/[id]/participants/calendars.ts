import { meetingPollCalendarJoinSchema } from "@keeper.sh/data-schemas";
import { type } from "arktype";
import { database } from "@/context";
import { collectBusyIntervals } from "@/queries/find-free-time";
import { getSourcesForUser } from "@/queries/get-events-in-range";
import { withAuth, withWideEvent } from "@/utils/middleware";
import { ErrorResponse } from "@/utils/responses";
import { joinMeetingPoll } from "@/utils/meeting-polls/service";
import {
  pollNotFoundResponse,
  readJsonBody,
  toMeetingPollErrorResponse,
} from "@/utils/meeting-polls/responses";

const UNKNOWN_CALENDARS_MESSAGE = "Pick calendars from your own Keeper.sh account.";

const POST = withWideEvent(
  withAuth(async ({ params, request, userId }) => {
    const input = meetingPollCalendarJoinSchema(await readJsonBody(request));
    if (input instanceof type.errors) {
      return ErrorResponse.badRequest(input.summary).toResponse();
    }

    const requestedCalendarIds = [...new Set(input.calendarIds)];
    const { calendarIds } = await getSourcesForUser(database, userId, {
      calendarId: requestedCalendarIds,
    });
    if (calendarIds.length !== requestedCalendarIds.length) {
      return ErrorResponse.badRequest(UNKNOWN_CALENDARS_MESSAGE).toResponse();
    }

    try {
      const poll = await joinMeetingPoll(
        database,
        params.id ?? "",
        input.name,
        (range, timeZone) => collectBusyIntervals(
          database,
          userId,
          range,
          timeZone,
          { ignoreAllDayEvents: false },
          { calendarId: calendarIds },
        ),
        new Date(),
      );
      if (!poll) {
        return pollNotFoundResponse();
      }
      return Response.json(poll);
    } catch (error) {
      return toMeetingPollErrorResponse(error);
    }
  }),
);

export { POST };
