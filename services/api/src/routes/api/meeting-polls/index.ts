import { HTTP_STATUS } from "@keeper.sh/constants";
import { meetingPollCreateSchema } from "@keeper.sh/data-schemas";
import { type } from "arktype";
import { database } from "@/context";
import { withWideEvent } from "@/utils/middleware";
import { ErrorResponse } from "@/utils/responses";
import { createMeetingPoll } from "@/utils/meeting-polls/service";
import { readJsonBody, toMeetingPollErrorResponse } from "@/utils/meeting-polls/responses";

const POST = withWideEvent(async ({ request }) => {
  const input = meetingPollCreateSchema(await readJsonBody(request));
  if (input instanceof type.errors) {
    return ErrorResponse.badRequest(input.summary).toResponse();
  }

  try {
    const poll = await createMeetingPoll(database, input, new Date());
    return Response.json(poll, { status: HTTP_STATUS.CREATED });
  } catch (error) {
    return toMeetingPollErrorResponse(error);
  }
});

export { POST };
