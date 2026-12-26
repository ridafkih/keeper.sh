import type { LogFields } from "../contract";
import type { DryRunClock } from "./clock";
import { rest } from "./clock";
import type { DryRunLimits } from "./limits";
import { DryRunStoppedError } from "./slices";

const MS_PER_MINUTE = 60_000;

interface LineWriterOptions {
  readonly clock: DryRunClock;
  readonly limits: DryRunLimits;
  readonly write: (fields: LogFields) => void;
}

interface LineWriter {
  readonly writePaced: (fields: LogFields, isStopped: () => boolean) => Promise<void>;
}

interface WrittenLine {
  readonly at: number;
  readonly bytes: number;
}

const createLineWriter = (options: LineWriterOptions): LineWriter => {
  const { clock, limits, write } = options;
  let recentLines: WrittenLine[] = [];

  const delayBefore = (bytes: number): number => {
    const now = clock.elapsedMs();
    recentLines = recentLines.filter((line) => now - line.at < MS_PER_MINUTE);
    const [oldest] = recentLines;
    const newest = recentLines.at(-1);
    if (!oldest || !newest) {
      return 0;
    }
    const recentBytes = recentLines.reduce((total, line) => total + line.bytes, 0);
    if (recentBytes + bytes > limits.loggedBytesPerMinute) {
      return Math.max(1, oldest.at + MS_PER_MINUTE - now);
    }
    return Math.max(0, newest.at + limits.lineIntervalMs - now);
  };

  return {
    writePaced: async (fields, isStopped) => {
      const bytes = Buffer.byteLength(JSON.stringify(fields));
      let delayMs = delayBefore(bytes);
      while (delayMs > 0 && !isStopped()) {
        await rest(clock, delayMs);
        delayMs = delayBefore(bytes);
      }
      if (isStopped()) {
        throw new DryRunStoppedError();
      }
      recentLines.push({ at: clock.elapsedMs(), bytes });
      write(fields);
    },
  };
};

export { createLineWriter };
export type { LineWriter, LineWriterOptions };
