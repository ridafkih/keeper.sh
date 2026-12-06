import { beforeAll, describe, expect, it, vi } from "vitest";

type RouteHandler = (context: { params: Record<string, string>; request: Request }) => Promise<Response>;

const { insertedPolls } = vi.hoisted(() => ({ insertedPolls: [] as Record<string, unknown>[] }));

vi.mock("../../../../src/utils/middleware", () => ({
  withWideEvent: (handler: unknown) => handler,
}));
vi.mock("../../../../src/utils/logging", () => ({
  widelog: { errorFields: () => null, set: () => null },
}));
vi.mock("../../../../src/context", () => ({
  database: {
    insert: () => ({
      values: (row: Record<string, unknown>) => ({
        returning: () => {
          insertedPolls.push(row);
          return Promise.resolve([{ ...row, id: "11111111-1111-4111-8111-111111111111" }]);
        },
      }),
    }),
  },
}));

let postPoll: RouteHandler = () => Promise.reject(new Error("Module not loaded"));

beforeAll(async () => {
  vi.useFakeTimers({ now: new Date("2026-12-05T18:00:00Z"), toFake: ["Date"] });
  const route = await import("../../../../src/routes/api/meeting-polls/index");
  postPoll = route.POST as unknown as RouteHandler;
});

const create = (body: unknown): Promise<Response> =>
  postPoll({
    params: {},
    request: new Request("http://localhost/api/meeting-polls", { body: JSON.stringify(body), method: "POST" }),
  });

const validPoll = {
  dayEnd: "17:00",
  dayStart: "09:00",
  durationMinutes: 30,
  firstDate: "2026-12-07",
  lastDate: "2026-12-11",
  timeZone: "America/Toronto",
  title: "Team lunch",
};

describe("POST /api/meeting-polls", () => {
  it("creates a poll that is deleted after 30 days", async () => {
    const response = await create(validPoll);

    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({
      dayEnd: "17:00",
      dayStart: "09:00",
      expiresAt: "2027-01-04T18:00:00.000Z",
      id: "11111111-1111-4111-8111-111111111111",
      participants: [],
      slots: [],
      title: "Team lunch",
    });
    expect(insertedPolls.at(-1)).toMatchObject({ dayEndMinute: 1020, dayStartMinute: 540 });
  });

  it("explains a date range it cannot use", async () => {
    const response = await create({ ...validPoll, firstDate: "2026-12-11", lastDate: "2026-12-07" });

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "The last day is before the first day" });
  });

  it("rejects fields it does not know", async () => {
    const response = await create({ ...validPoll, admin: true });

    expect(response.status).toBe(400);
  });
});
