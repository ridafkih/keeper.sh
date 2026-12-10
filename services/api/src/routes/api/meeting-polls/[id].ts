import { database } from "@/context";
import { withWideEvent } from "@/utils/middleware";
import { readMeetingPoll } from "@/utils/meeting-polls/service";
import { pollNotFoundResponse } from "@/utils/meeting-polls/responses";

const GET = withWideEvent(async ({ params }) => {
  const poll = await readMeetingPoll(database, params.id ?? "", new Date());
  if (!poll) {
    return pollNotFoundResponse();
  }
  return Response.json(poll, { headers: { "Cache-Control": "no-store" } });
});

export { GET };
