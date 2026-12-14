import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { FREE_TIME_PICKER_URI, SYNC_STATUS_URI } from "../src/apps/app-view-uris";
import { createKeeperMcpHandler } from "../src/mcp-handler";
import { createKeeperMcpToolset } from "../src/toolset";
import { testFeedbackOptions } from "./helpers/feedback-options";

const APP_VIEW_MIME_TYPE = "text/html;profile=mcp-app";
const SOURCE_ID = "019c0000-0000-7000-8000-000000000001";
const DESTINATION_ID = "019c0000-0000-7000-8000-000000000002";

const handler = createKeeperMcpHandler({
  auth: {
    api: {
      getMcpSession: () => Promise.resolve({ scopes: "keeper.read keeper.write", userId: "user-123" }),
    },
  },
  mcpPublicUrl: "https://mcp.keeper.sh",
  apiBaseUrl: "https://keeper.sh",
  toolset: createKeeperMcpToolset({ feedback: testFeedbackOptions }),
  isAgentFeedbackEnabled: () => Promise.resolve(false),
});

const sendRpc = async (method: string, params?: Record<string, unknown>): Promise<unknown> => {
  const response = await handler(
    new Request("https://mcp.keeper.sh/mcp", {
      body: JSON.stringify({ id: "1", jsonrpc: "2.0", method, params }),
      headers: {
        "Accept": "application/json, text/event-stream",
        "Authorization": "Bearer test-token",
        "Content-Type": "application/json",
      },
      method: "POST",
    }),
  );
  return response.json();
};

const listedToolsSchema = z.object({
  result: z.object({
    tools: z.array(
      z.object({
        name: z.string(),
        _meta: z.object({ ui: z.object({ resourceUri: z.string() }) }).passthrough().optional(),
      }),
    ),
  }),
});

const listedResourcesSchema = z.object({
  result: z.object({
    resources: z.array(z.object({ uri: z.string(), mimeType: z.string() })),
  }),
});

const readResourceSchema = z.object({
  result: z.object({
    contents: z.array(
      z.object({
        uri: z.string(),
        mimeType: z.string(),
        text: z.string(),
        _meta: z.object({ ui: z.object({ prefersBorder: z.boolean() }) }),
      }),
    ),
  }),
});

const callToolSchema = z.object({
  result: z.object({
    content: z.array(z.object({ type: z.literal("text"), text: z.string() })),
    structuredContent: z.record(z.string(), z.unknown()).optional(),
  }),
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("MCP Apps views", () => {
  it("links find_free_time and list_syncs to their views and leaves other tools plain", async () => {
    const { result } = listedToolsSchema.parse(await sendRpc("tools/list"));
    const resourceUriByTool = new Map(result.tools.map((tool) => [tool.name, tool._meta?.ui.resourceUri]));

    expect(resourceUriByTool.get("find_free_time")).toBe(FREE_TIME_PICKER_URI);
    expect(resourceUriByTool.get("list_syncs")).toBe(SYNC_STATUS_URI);
    expect(resourceUriByTool.get("create_event")).toBeUndefined();
    expect(resourceUriByTool.get("get_events")).toBeUndefined();
  });

  it("keeps the deprecated flat resource URI key for older hosts", async () => {
    const { result } = listedToolsSchema.parse(await sendRpc("tools/list"));
    const findFreeTime = result.tools.find((tool) => tool.name === "find_free_time");

    expect(findFreeTime?._meta).toMatchObject({ "ui/resourceUri": FREE_TIME_PICKER_URI });
  });

  it("lists both views as MCP App resources", async () => {
    const { result } = listedResourcesSchema.parse(await sendRpc("resources/list"));

    expect(result.resources).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ mimeType: APP_VIEW_MIME_TYPE, uri: FREE_TIME_PICKER_URI }),
        expect.objectContaining({ mimeType: APP_VIEW_MIME_TYPE, uri: SYNC_STATUS_URI }),
      ]),
    );
  });

  it.each([FREE_TIME_PICKER_URI, SYNC_STATUS_URI])("serves %s as a self-contained HTML document", async (uri) => {
    const { result } = readResourceSchema.parse(await sendRpc("resources/read", { uri }));
    const [view] = result.contents;

    expect(view?.uri).toBe(uri);
    expect(view?.mimeType).toBe(APP_VIEW_MIME_TYPE);
    expect(view?.text).toMatch(/^<!doctype html>/i);
    expect(view?.text).not.toMatch(/<script[^>]+src=/i);
    expect(view?.text).not.toMatch(/<link[^>]+href=/i);
    expect(view?._meta.ui.prefersBorder).toBe(true);
  });

  it("returns free time as both text and structured content", async () => {
    const freeTime = {
      durationMinutes: 30,
      from: "2026-12-07T00:00:00.000Z",
      slots: [{ durationMinutes: 60, end: "2026-12-07T15:00:00.000Z", start: "2026-12-07T14:00:00.000Z" }],
      timezone: "America/New_York",
      to: "2026-12-08T00:00:00.000Z",
    };
    vi.stubGlobal("fetch", () => Promise.resolve(Response.json(freeTime)));

    const { result } = callToolSchema.parse(
      await sendRpc("tools/call", {
        arguments: {
          durationMinutes: 30,
          from: freeTime.from,
          timezone: freeTime.timezone,
          to: freeTime.to,
        },
        name: "find_free_time",
      }),
    );
    const localizedSlots = [
      { durationMinutes: 60, end: "2026-12-07T10:00:00-05:00", start: "2026-12-07T09:00:00-05:00" },
    ];

    expect(JSON.parse(result.content[0]?.text ?? "")).toMatchObject({ slots: localizedSlots });
    expect(result.structuredContent).toMatchObject({ slots: localizedSlots, timezone: "America/New_York" });
  });

  it("wraps syncs in an object for structured content and keeps the text list", async () => {
    const mappings = [{ destinationCalendarId: DESTINATION_ID, sourceCalendarId: SOURCE_ID }];
    vi.stubGlobal("fetch", () => Promise.resolve(Response.json({ mappings })));

    const { result } = callToolSchema.parse(await sendRpc("tools/call", { arguments: {}, name: "list_syncs" }));

    expect(JSON.parse(result.content[0]?.text ?? "")).toEqual(mappings);
    expect(result.structuredContent).toEqual({ syncs: mappings });
  });

  it("returns no structured content from tools without a view", async () => {
    vi.stubGlobal("fetch", () => Promise.resolve(Response.json([])));

    const { result } = callToolSchema.parse(await sendRpc("tools/call", { arguments: {}, name: "list_calendars" }));

    expect(result.structuredContent).toBeUndefined();
  });
});
