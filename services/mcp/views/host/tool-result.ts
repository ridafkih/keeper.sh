import type { CallToolResult } from "./host-bridge";

const isTextBlock = (block: unknown): block is { type: "text"; text: string } =>
  typeof block === "object" &&
  block !== null &&
  "type" in block &&
  block.type === "text" &&
  "text" in block &&
  typeof block.text === "string";

const readResultText = (result: CallToolResult): string =>
  (result.content ?? [])
    .filter((block) => isTextBlock(block))
    .map((block) => block.text)
    .join("\n");

const parseJsonText = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

const readResultPayload = (result: CallToolResult): unknown => {
  if (result.structuredContent) {
    return result.structuredContent;
  }
  return parseJsonText(readResultText(result));
};

const describeError = (error: unknown): string => {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
};

const toErrorResult = (error: unknown): CallToolResult => ({
  content: [{ text: describeError(error), type: "text" }],
  isError: true,
});

export { readResultPayload, readResultText, toErrorResult };
