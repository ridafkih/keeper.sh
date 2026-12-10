import { pullRemoteCalendar } from "@keeper.sh/calendar/ics";
import { meetingPollIcsJoinSchema } from "@keeper.sh/data-schemas";
import type { MeetingPollIcsJoin } from "@keeper.sh/data-schemas";
import { type } from "arktype";
import { database } from "@/context";
import { withWideEvent } from "@/utils/middleware";
import { ErrorResponse } from "@/utils/responses";
import { safeFetchOptions } from "@/utils/safe-fetch-options";
import { InvalidSourceUrlError } from "@/utils/source-lifecycle";
import { readIcsBusyIntervals } from "@/utils/meeting-polls/ics-busy";
import { joinMeetingPoll } from "@/utils/meeting-polls/service";
import type { BusyTimeReader } from "@/utils/meeting-polls/service";
import {
  pollNotFoundResponse,
  readJsonBody,
  toMeetingPollErrorResponse,
  UnreadableCalendarError,
} from "@/utils/meeting-polls/responses";

const fetchCalendarText = async (url: string): Promise<string> => {
  try {
    const { ical } = await pullRemoteCalendar("ical", url, safeFetchOptions);
    return ical;
  } catch (error) {
    throw new InvalidSourceUrlError(error);
  }
};

const readCalendarText = (input: MeetingPollIcsJoin): Promise<string> => {
  if ("icsUrl" in input) {
    return fetchCalendarText(input.icsUrl);
  }
  return Promise.resolve(input.ics);
};

const readBusyTimeFrom = (input: MeetingPollIcsJoin): BusyTimeReader => async (range, timeZone) => {
  const ical = await readCalendarText(input);
  try {
    return readIcsBusyIntervals(ical, range, timeZone);
  } catch (error) {
    throw new UnreadableCalendarError(error);
  }
};

const POST = withWideEvent(async ({ params, request }) => {
  const input = meetingPollIcsJoinSchema(await readJsonBody(request));
  if (input instanceof type.errors) {
    return ErrorResponse.badRequest(input.summary).toResponse();
  }

  try {
    const poll = await joinMeetingPoll(
      database,
      params.id ?? "",
      input.name,
      readBusyTimeFrom(input),
      new Date(),
    );
    if (!poll) {
      return pollNotFoundResponse();
    }
    return Response.json(poll);
  } catch (error) {
    return toMeetingPollErrorResponse(error);
  }
});

export { POST };
