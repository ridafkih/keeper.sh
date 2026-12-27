import { useEffect, useState } from "preact/hooks";
import { createHostBridge } from "./host-bridge";
import type { CallToolResult, HostBridge } from "./host-bridge";
import { applyHostContext } from "./apply-host-context";
import { createWindowPort } from "./window-port";

type ToolResultState =
  | { status: "waiting" }
  | { status: "cancelled"; reason: string }
  | { status: "received"; result: CallToolResult };

const APP_VERSION = "1.0.0";

const observeContentSize = (bridge: HostBridge): (() => void) => {
  const observer = new ResizeObserver(() => {
    const { width, height } = document.body.getBoundingClientRect();
    bridge.reportSize(Math.ceil(width), Math.ceil(height));
  });
  observer.observe(document.body);
  return () => {
    observer.disconnect();
  };
};

const useHost = (appName: string) => {
  const [bridge] = useState(() => createHostBridge(createWindowPort(), { name: appName, version: APP_VERSION }));
  const [toolResult, setToolResult] = useState<ToolResultState>({ status: "waiting" });

  useEffect(() => {
    const unsubscribers = [
      bridge.onToolResult((result) => {
        setToolResult({ result, status: "received" });
      }),
      bridge.onToolCancelled((reason) => {
        setToolResult({ reason, status: "cancelled" });
      }),
      bridge.onHostContextChanged(applyHostContext),
      observeContentSize(bridge),
    ];
    bridge.connect().then(applyHostContext).catch(() => {
      setToolResult({ reason: "Could not connect to the host.", status: "cancelled" });
    });
    return () => {
      for (const unsubscribe of unsubscribers) {
        unsubscribe();
      }
      bridge.disconnect();
    };
  }, [bridge]);

  return { bridge, toolResult };
};

export { useHost };
export type { ToolResultState };
