const APPS_PROTOCOL_VERSION = "2026-01-26";
const METHOD_NOT_FOUND = -32_601;

interface MessageChannelPort {
  send: (message: unknown) => void;
  listen: (handler: (message: unknown) => void) => () => void;
}

interface TextContentBlock {
  type: "text";
  text: string;
}

interface CallToolResult {
  content?: unknown[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

interface HostContext {
  theme?: "light" | "dark";
  styles?: {
    variables?: Record<string, string | undefined>;
    css?: { fonts?: string };
  };
}

interface AppInfo {
  name: string;
  version: string;
}

interface JsonRpcResponse {
  id: number | string;
  result?: unknown;
  error?: { code: number; message: string };
}

interface JsonRpcIncoming {
  id?: number | string;
  method?: string;
  params?: unknown;
}

interface HostBridgeListeners {
  onToolInput: (handler: (toolArguments: Record<string, unknown>) => void) => () => void;
  onToolResult: (handler: (result: CallToolResult) => void) => () => void;
  onToolCancelled: (handler: (reason: string) => void) => () => void;
  onHostContextChanged: (handler: (context: HostContext) => void) => () => void;
}

interface HostBridge extends HostBridgeListeners {
  connect: () => Promise<HostContext>;
  callTool: (name: string, toolArguments: Record<string, unknown>) => Promise<CallToolResult>;
  updateModelContext: (text: string) => Promise<void>;
  reportSize: (width: number, height: number) => void;
  disconnect: () => void;
}

class HostRequestError extends Error {
  override name = "HostRequestError";
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isResponse = (message: Record<string, unknown>): message is Record<string, unknown> & JsonRpcResponse =>
  ("result" in message || "error" in message) && (typeof message.id === "number" || typeof message.id === "string");

const readRecord = (value: unknown): Record<string, unknown> => {
  if (isRecord(value)) {
    return value;
  }
  return {};
};

const readString = (value: unknown): string => {
  if (typeof value === "string") {
    return value;
  }
  return "";
};

const createSubscribers = <TPayload>() => {
  const handlers = new Set<(payload: TPayload) => void>();
  return {
    add: (handler: (payload: TPayload) => void) => {
      handlers.add(handler);
      return () => {
        handlers.delete(handler);
      };
    },
    emit: (payload: TPayload) => {
      for (const handler of handlers) {
        handler(payload);
      }
    },
  };
};

const createHostBridge = (port: MessageChannelPort, appInfo: AppInfo): HostBridge => {
  let nextRequestId = 1;
  const pendingRequests = new Map<number | string, { resolve: (result: unknown) => void; reject: (error: Error) => void }>();
  const toolInputSubscribers = createSubscribers<Record<string, unknown>>();
  const toolResultSubscribers = createSubscribers<CallToolResult>();
  const toolCancelledSubscribers = createSubscribers<string>();
  const hostContextSubscribers = createSubscribers<HostContext>();

  const request = (method: string, params: Record<string, unknown>): Promise<unknown> => {
    const id = nextRequestId;
    nextRequestId += 1;
    const response = new Promise<unknown>((resolve, reject) => {
      pendingRequests.set(id, { reject, resolve });
    });
    port.send({ id, jsonrpc: "2.0", method, params });
    return response;
  };

  const notify = (method: string, params: Record<string, unknown>): void => {
    port.send({ jsonrpc: "2.0", method, params });
  };

  const respond = (id: number | string, result: Record<string, unknown>): void => {
    port.send({ id, jsonrpc: "2.0", result });
  };

  const handleNotification = (method: string, params: unknown): void => {
    if (method === "ui/notifications/tool-input") {
      toolInputSubscribers.emit(readRecord(readRecord(params).arguments));
      return;
    }
    if (method === "ui/notifications/tool-result") {
      toolResultSubscribers.emit(readRecord(params));
      return;
    }
    if (method === "ui/notifications/tool-cancelled") {
      toolCancelledSubscribers.emit(readString(readRecord(params).reason));
      return;
    }
    if (method === "ui/notifications/host-context-changed") {
      hostContextSubscribers.emit(readRecord(params));
    }
  };

  const handleHostRequest = (id: number | string, method: string): void => {
    if (method === "ping" || method === "ui/resource-teardown") {
      respond(id, {});
      return;
    }
    port.send({ error: { code: METHOD_NOT_FOUND, message: `Unsupported method: ${method}` }, id, jsonrpc: "2.0" });
  };

  const handleMessage = (message: unknown): void => {
    if (!isRecord(message) || message.jsonrpc !== "2.0") {
      return;
    }
    if (isResponse(message)) {
      const pending = pendingRequests.get(message.id);
      if (!pending) {
        return;
      }
      pendingRequests.delete(message.id);
      if (message.error) {
        pending.reject(new HostRequestError(message.error.message));
        return;
      }
      pending.resolve(message.result);
      return;
    }
    const { id, method, params }: JsonRpcIncoming = message;
    if (typeof method !== "string") {
      return;
    }
    if (typeof id === "number" || typeof id === "string") {
      handleHostRequest(id, method);
      return;
    }
    handleNotification(method, params);
  };

  const stopListening = port.listen(handleMessage);

  return {
    callTool: async (name, toolArguments) => {
      const result = await request("tools/call", { arguments: toolArguments, name });
      return readRecord(result);
    },
    connect: async () => {
      const result = readRecord(
        await request("ui/initialize", {
          appCapabilities: {},
          appInfo,
          protocolVersion: APPS_PROTOCOL_VERSION,
        }),
      );
      notify("ui/notifications/initialized", {});
      return readRecord(result.hostContext);
    },
    disconnect: () => {
      stopListening();
      for (const pending of pendingRequests.values()) {
        pending.reject(new HostRequestError("Disconnected from host"));
      }
      pendingRequests.clear();
    },
    onHostContextChanged: hostContextSubscribers.add,
    onToolCancelled: toolCancelledSubscribers.add,
    onToolInput: toolInputSubscribers.add,
    onToolResult: toolResultSubscribers.add,
    reportSize: (width, height) => {
      notify("ui/notifications/size-changed", { height, width });
    },
    updateModelContext: async (text) => {
      const content: TextContentBlock[] = [{ text, type: "text" }];
      await request("ui/update-model-context", { content });
    },
  };
};

export { APPS_PROTOCOL_VERSION, HostRequestError, createHostBridge };
export type { CallToolResult, HostBridge, HostContext, MessageChannelPort };
