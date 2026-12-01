import { InMemorySpanExporter } from "@opentelemetry/sdk-trace";
import type { ReadableSpan } from "@opentelemetry/sdk-trace";
import { createDroppedSpansReporter } from "../tracing/dropped-spans";
import type { DroppedSpansReport } from "../tracing/dropped-spans";
import { createTracingPipeline, registerGlobalTracing } from "../tracing/tracing-pipeline";

type EmittedAttribute = [key: string, value: unknown];

const emittedAttributes = (spans: ReadableSpan[]): EmittedAttribute[] =>
  spans.flatMap((span) => [
    ...Object.entries(span.attributes),
    ...span.events.flatMap((event) => Object.entries(event.attributes ?? {})),
  ]);

interface ForbiddenAttributeRules {
  forbiddenKeyFragments: readonly string[];
  forbiddenValues: readonly string[];
}

const findForbiddenAttributes = (
  attributes: EmittedAttribute[],
  rules: ForbiddenAttributeRules,
): string[] =>
  attributes.flatMap(([key, value]) => {
    const keyFragments = key.toLowerCase().split(/[._]/);
    const serialized = JSON.stringify(value);
    return [
      ...rules.forbiddenKeyFragments
        .filter((fragment) => keyFragments.includes(fragment))
        .map((fragment) => `${key} is named for ${fragment}`),
      ...rules.forbiddenValues
        .filter((forbidden) => serialized.includes(forbidden))
        .map((forbidden) => `${key} carries ${forbidden}`),
    ];
  });

interface SpanCapture {
  finishedSpans: () => Promise<ReadableSpan[]>;
  stop: () => Promise<void>;
}

const startSpanCapture = (): SpanCapture => {
  const exporter = new InMemorySpanExporter();
  const dropReports: DroppedSpansReport[] = [];
  const droppedSpans = createDroppedSpansReporter(60_000, (report) => {
    dropReports.push(report);
  });
  const provider = createTracingPipeline({
    exporter,
    exportSettings: {
      maxQueueSize: 10_000,
      maxExportBatchSize: 1000,
      scheduledDelayMillis: 5,
      exportTimeoutMillis: 1000,
      shutdownFlushTimeoutMillis: 50,
    },
    droppedSpans,
    sampleRatio: 1,
    slowThresholdMillis: 60_000,
    maxBufferedSpans: 10_000,
  });
  const unregister = registerGlobalTracing(provider);

  const finishedSpans = async (): Promise<ReadableSpan[]> => {
    await provider.forceFlush();
    return exporter.getFinishedSpans();
  };

  const stop = async (): Promise<void> => {
    unregister();
    droppedSpans.stop();
    await provider.shutdown();
  };

  return { finishedSpans, stop };
};

const captureSpans = async (run: () => Promise<unknown>): Promise<ReadableSpan[]> => {
  const capture = startSpanCapture();
  try {
    await run();
    return await capture.finishedSpans();
  } finally {
    await capture.stop();
  }
};

export { captureSpans, emittedAttributes, findForbiddenAttributes, startSpanCapture };
export type { EmittedAttribute, ForbiddenAttributeRules, ReadableSpan, SpanCapture };
