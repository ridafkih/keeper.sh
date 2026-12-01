import { describe, expect, it } from "vitest";
import {
  addActiveSpanEvents,
  isActiveSpanRecording,
  recordCompletedSpan,
  setActiveSpanAttributes,
  withSpan,
} from "../src/tracing/spans";
import { captureSpans } from "../src/testing";

describe("completed span helpers", () => {
  it("records a finished child span with its events under the active span", async () => {
    const startTime = Date.now() - 1000;
    const spans = await captureSpans(() => withSpan("parent", {}, () => {
      expect(isActiveSpanRecording()).toBe(true);
      setActiveSpanAttributes({ "keeper.run.outcome": "ok" });
      addActiveSpanEvents([{ attributes: { "keeper.write.op": "delete" }, name: "destination write" }]);
      recordCompletedSpan({
        attributes: { "keeper.run.created": 2 },
        events: [{ attributes: { "keeper.write.op": "create" }, name: "destination write" }],
        failed: true,
        name: "child",
        startTime,
      });
      return Promise.resolve();
    }));

    const parent = spans.find((span) => span.name === "parent");
    const child = spans.find((span) => span.name === "child");

    expect(parent?.attributes["keeper.run.outcome"]).toBe("ok");
    expect(parent?.events.map((event) => event.attributes)).toEqual([{ "keeper.write.op": "delete" }]);
    expect(child?.attributes["keeper.run.created"]).toBe(2);
    expect(child?.events.map((event) => event.attributes)).toEqual([{ "keeper.write.op": "create" }]);
    expect(child?.status.code).toBe(2);
    expect(child?.parentSpanContext?.spanId).toBe(parent?.spanContext().spanId);
    expect(child?.startTime[0]).toBe(Math.floor(startTime / 1000));
  });

  it("reports nothing recording outside a span", () => {
    expect(isActiveSpanRecording()).toBe(false);
  });
});
