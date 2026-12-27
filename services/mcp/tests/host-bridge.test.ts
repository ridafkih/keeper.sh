import { describe, expect, it } from "vitest";
import { APPS_PROTOCOL_VERSION, createHostBridge } from "../views/host/host-bridge";
import type { MessageChannelPort } from "../views/host/host-bridge";

const ignoreMessage = (): null => null;

const createFakeHost = () => {
  const sentMessages: Record<string, unknown>[] = [];
  let deliver: (message: unknown) => void = ignoreMessage;
  const port: MessageChannelPort = {
    listen: (handler) => {
      deliver = handler;
      return () => {
        deliver = ignoreMessage;
      };
    },
    send: (message) => {
      sentMessages.push(structuredClone(message as Record<string, unknown>));
    },
  };
  return {
    deliver: (message: unknown) => deliver(message),
    port,
    sentMessages,
  };
};

const appInfo = { name: "test-view", version: "1.0.0" };

describe("host bridge", () => {
  it("initializes with the apps protocol, then confirms with an initialized notification", async () => {
    const host = createFakeHost();
    const bridge = createHostBridge(host.port, appInfo);

    const connection = bridge.connect();
    expect(host.sentMessages[0]).toEqual({
      id: 1,
      jsonrpc: "2.0",
      method: "ui/initialize",
      params: { appCapabilities: {}, appInfo, protocolVersion: APPS_PROTOCOL_VERSION },
    });
    host.deliver({ id: 1, jsonrpc: "2.0", result: { hostContext: { theme: "dark" } } });

    await expect(connection).resolves.toEqual({ theme: "dark" });
    expect(host.sentMessages[1]).toEqual({ jsonrpc: "2.0", method: "ui/notifications/initialized", params: {} });
  });

  it("delivers tool results to subscribers", () => {
    const host = createFakeHost();
    const bridge = createHostBridge(host.port, appInfo);
    const received: unknown[] = [];
    bridge.onToolResult((result) => received.push(result));

    host.deliver({
      jsonrpc: "2.0",
      method: "ui/notifications/tool-result",
      params: { content: [{ text: "[]", type: "text" }], structuredContent: { syncs: [] } },
    });

    expect(received).toEqual([{ content: [{ text: "[]", type: "text" }], structuredContent: { syncs: [] } }]);
  });

  it("calls server tools through the host and resolves with the result", async () => {
    const host = createFakeHost();
    const bridge = createHostBridge(host.port, appInfo);

    const call = bridge.callTool("trigger_sync", {});
    expect(host.sentMessages[0]).toEqual({
      id: 1,
      jsonrpc: "2.0",
      method: "tools/call",
      params: { arguments: {}, name: "trigger_sync" },
    });
    host.deliver({ id: 1, jsonrpc: "2.0", result: { structuredContent: { triggered: true } } });

    await expect(call).resolves.toEqual({ structuredContent: { triggered: true } });
  });

  it("rejects a call the host refuses", async () => {
    const host = createFakeHost();
    const bridge = createHostBridge(host.port, appInfo);

    const call = bridge.callTool("create_event", {});
    host.deliver({ error: { code: -32_000, message: "Denied by user" }, id: 1, jsonrpc: "2.0" });

    await expect(call).rejects.toThrow("Denied by user");
  });

  it("answers teardown and ping, and refuses unknown host requests", () => {
    const host = createFakeHost();
    createHostBridge(host.port, appInfo);

    host.deliver({ id: 7, jsonrpc: "2.0", method: "ui/resource-teardown", params: { reason: "closed" } });
    host.deliver({ id: 8, jsonrpc: "2.0", method: "ping" });
    host.deliver({ id: 9, jsonrpc: "2.0", method: "ui/unknown" });

    expect(host.sentMessages).toEqual([
      { id: 7, jsonrpc: "2.0", result: {} },
      { id: 8, jsonrpc: "2.0", result: {} },
      { error: { code: -32_601, message: "Unsupported method: ui/unknown" }, id: 9, jsonrpc: "2.0" },
    ]);
  });

  it("ignores messages that are not JSON-RPC 2.0", () => {
    const host = createFakeHost();
    const bridge = createHostBridge(host.port, appInfo);
    const received: unknown[] = [];
    bridge.onToolResult((result) => received.push(result));

    host.deliver({ method: "ui/notifications/tool-result", params: {} });
    host.deliver("not an object");

    expect(received).toEqual([]);
  });

  it("sends model context updates as text content", async () => {
    const host = createFakeHost();
    const bridge = createHostBridge(host.port, appInfo);

    const update = bridge.updateModelContext("The user added an event.");
    host.deliver({ id: 1, jsonrpc: "2.0", result: {} });

    await expect(update).resolves.toBeUndefined();
    expect(host.sentMessages[0]).toMatchObject({
      method: "ui/update-model-context",
      params: { content: [{ text: "The user added an event.", type: "text" }] },
    });
  });
});
