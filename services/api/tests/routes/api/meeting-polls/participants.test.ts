import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { CalendarFetchError } from "@keeper.sh/calendar/ics";

type RouteHandler = (context: {
  params: Record<string, string>;
  request: Request;
}) => Promise<Response>;

const ICS = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "PRODID:-//test//test//EN",
  "BEGIN:VEVENT",
  "UID:dentist",
  "DTSTAMP:20261201T000000Z",
  "DTSTART:20261207T150000Z",
  "DTEND:20261207T160000Z",
  "SUMMARY:Dentist",
  "END:VEVENT",
  "END:VCALENDAR",
].join("\r\n");

const { joinMeetingPoll, pullRemoteCalendar } = vi.hoisted(() => ({
  joinMeetingPoll: vi.fn(),
  pullRemoteCalendar: vi.fn(),
}));

vi.mock("../../../../src/utils/middleware", () => ({
  withAuth: (handler: unknown) => handler,
  withWideEvent: (handler: unknown) => handler,
}));
vi.mock("../../../../src/utils/logging", () => ({
  widelog: { errorFields: () => null, set: () => null },
}));
vi.mock("../../../../src/context", () => ({ database: {} }));
vi.mock("../../../../src/utils/safe-fetch-options", () => ({ safeFetchOptions: {} }));
vi.mock("../../../../src/utils/meeting-polls/service", () => ({ joinMeetingPoll }));
vi.mock("@keeper.sh/calendar/ics", async (importOriginal) => {
  const original: object = await importOriginal();
  return { ...original, pullRemoteCalendar };
});

let postParticipant: RouteHandler = () => Promise.reject(new Error("Module not loaded"));

beforeAll(async () => {
  const route = await import("../../../../src/routes/api/meeting-polls/[id]/participants");
  postParticipant = route.POST as unknown as RouteHandler;
});

beforeEach(() => {
  joinMeetingPoll.mockReset();
  pullRemoteCalendar.mockReset();
});

const RANGE = { end: new Date("2026-12-08T05:00:00Z"), start: new Date("2026-12-07T05:00:00Z") };

const join = (body: unknown): Promise<Response> =>
  postParticipant({
    params: { id: "poll-1" },
    request: new Request("http://localhost/api/meeting-polls/poll-1/participants", {
      body: JSON.stringify(body),
      method: "POST",
    }),
  });

const runBusyReader = () => {
  joinMeetingPoll.mockImplementation(async (_database, _pollId, _name, readBusyTime) => {
    const busy = await readBusyTime(RANGE, "America/Toronto");
    return { busy };
  });
};

describe("POST /api/meeting-polls/:id/participants", () => {
  it("reads busy times from an uploaded file", async () => {
    runBusyReader();

    const response = await join({ ics: ICS, name: "Ana" });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      busy: [{ end: "2026-12-07T16:00:00.000Z", start: "2026-12-07T15:00:00.000Z" }],
    });
    expect(joinMeetingPoll.mock.calls[0]?.[2]).toBe("Ana");
  });

  it("fetches a calendar link and reads it the same way", async () => {
    runBusyReader();
    pullRemoteCalendar.mockResolvedValue({ ical: ICS });

    const response = await join({ icsUrl: "https://calendar.example.com/private.ics", name: "Ben" });

    expect(response.status).toBe(200);
    expect(pullRemoteCalendar).toHaveBeenCalledWith("ical", "https://calendar.example.com/private.ics", {});
  });

  it("says why a calendar link could not be read", async () => {
    runBusyReader();
    pullRemoteCalendar.mockRejectedValue(new CalendarFetchError("Not found", { reason: "not_found" }));

    const response = await join({ icsUrl: "https://calendar.example.com/missing.ics", name: "Ben" });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ reason: "not-found" });
  });

  it("turns down a file that is not a calendar", async () => {
    runBusyReader();

    const response = await join({ ics: "<html></html>", name: "Ana" });

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "This isn't a calendar file we can read." });
  });

  it("asks for a name and exactly one calendar", async () => {
    const unnamed = await join({ ics: ICS });
    const doubled = await join({ ics: ICS, icsUrl: "https://example.com/a.ics", name: "Ana" });

    expect(unnamed.status).toBe(400);
    expect(doubled.status).toBe(400);
    expect(joinMeetingPoll).not.toHaveBeenCalled();
  });

  it("answers not found for a poll that is gone", async () => {
    joinMeetingPoll.mockResolvedValue(null);

    const response = await join({ ics: ICS, name: "Ana" });

    expect(response.status).toBe(404);
  });
});
