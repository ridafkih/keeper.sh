import type { ComponentChildren } from "preact";
import type { CallToolResult } from "./host-bridge";
import { readResultText } from "./tool-result";
import type { ToolResultState } from "./use-host";
import { ViewMessage } from "./view-message";

interface ToolResultGateProps {
  toolResult: ToolResultState;
  waitingLabel: string;
  children: (result: CallToolResult) => ComponentChildren;
}

const ToolResultGate = ({ toolResult, waitingLabel, children }: ToolResultGateProps) => {
  if (toolResult.status === "waiting") {
    return <ViewMessage>{waitingLabel}</ViewMessage>;
  }
  if (toolResult.status === "cancelled") {
    return <ViewMessage>{toolResult.reason || "Cancelled."}</ViewMessage>;
  }
  if (toolResult.result.isError) {
    return <ViewMessage tone="danger">{readResultText(toolResult.result)}</ViewMessage>;
  }
  return <>{children(toolResult.result)}</>;
};

export { ToolResultGate };
