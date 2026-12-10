import type {
  MeetingPollCalendarJoin,
  MeetingPollCreate,
  MeetingPollIcsJoin,
  MeetingPollView,
} from "@keeper.sh/data-schemas";
import { apiFetch } from "@/lib/fetcher";

const meetingPollPath = (pollId: string): string => `/api/meeting-polls/${pollId}`;

const postJson = async (url: string, body: unknown): Promise<MeetingPollView> => {
  const response = await apiFetch(url, {
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
    method: "POST",
  });
  return response.json();
};

const createMeetingPoll = (input: MeetingPollCreate): Promise<MeetingPollView> =>
  postJson("/api/meeting-polls", input);

const joinMeetingPollWithIcs = (pollId: string, input: MeetingPollIcsJoin): Promise<MeetingPollView> =>
  postJson(`${meetingPollPath(pollId)}/participants`, input);

const joinMeetingPollWithCalendars = (
  pollId: string,
  input: MeetingPollCalendarJoin,
): Promise<MeetingPollView> =>
  postJson(`${meetingPollPath(pollId)}/participants/calendars`, input);

export {
  createMeetingPoll,
  joinMeetingPollWithCalendars,
  joinMeetingPollWithIcs,
  meetingPollPath,
};
