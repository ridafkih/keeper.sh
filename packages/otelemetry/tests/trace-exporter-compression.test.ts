import { afterEach, describe, expect, it, vi } from "vitest";
import { ExportResultCode } from "@opentelemetry/core";
import type { ExportResult } from "@opentelemetry/core";
import {
  AlwaysOnSampler,
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
} from "@opentelemetry/sdk-trace";
import type { ReadableSpan } from "@opentelemetry/sdk-trace";
import { createTraceExporter } from "../src/tracing/trace-exporter";

const captureSpan = async (): Promise<ReadableSpan> => {
  const memory = new InMemorySpanExporter();
  const provider = new TracerProvider({
    sampler: new AlwaysOnSampler(),
    spanProcessors: [new SimpleSpanProcessor({ exporter: memory })],
  });
  provider.getTracer("test").startSpan("compressed span").end();
  await provider.forceFlush();
  const [span] = memory.getFinishedSpans();
  if (!span) {
    throw new Error("no span captured");
  }
  return span;
};

describe("trace exporter", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("gzips every export to the collector", async () => {
    const requests: { contentEncoding: string | null; body: string }[] = [];
    const server = Bun.serve({
      port: 0,
      fetch: async (request) => {
        requests.push({
          contentEncoding: request.headers.get("content-encoding"),
          body: new TextDecoder().decode(Bun.gunzipSync(await request.bytes())),
        });
        return new Response("{}");
      },
    });
    vi.stubEnv("OTEL_EXPORTER_OTLP_ENDPOINT", `http://127.0.0.1:${server.port}`);
    const exporter = createTraceExporter(5000);
    const span = await captureSpan();

    const result = await new Promise<ExportResult>((resolve) => {
      exporter.export([span], resolve);
    });
    await exporter.shutdown();
    await server.stop(true);

    expect(result.code).toBe(ExportResultCode.SUCCESS);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.contentEncoding).toBe("gzip");
    expect(requests[0]?.body).toContain("compressed span");
  });
});
