import type { EventMapping, MaterializedSyncableEvent, RemoteEvent } from "@keeper.sh/calendar";
import { createEditableEventContentHash } from "@keeper.sh/calendar";
import type { DriftedField } from "../contract";
import { expectedAvailabilityOf } from "./availability";
import type { TimeSpan } from "./times";
import { wholeSecondOf } from "./times";

const unknownPart = "unknown";

interface CopyState {
  readonly content: string | null;
  readonly availability: string | null;
  readonly startSecond: number;
  readonly endSecond: number;
}

interface CopyComparison {
  readonly expected: string;
  readonly observed: string | null;
  readonly drifted: readonly DriftedField[];
}

const copyFingerprintOf = (state: CopyState): string =>
  [
    state.content ?? unknownPart,
    state.availability ?? unknownPart,
    state.startSecond,
    state.endSecond,
  ].join("|");

const secondsOf = (span: TimeSpan): Pick<CopyState, "startSecond" | "endSecond"> => ({
  startSecond: wholeSecondOf(span.startTime),
  endSecond: wholeSecondOf(span.endTime),
});

const expectedContentOf = (
  mapping: EventMapping,
  writtenEvent: MaterializedSyncableEvent | null,
): string | null => {
  if (typeof mapping.remoteContentHash === "string") {
    return mapping.remoteContentHash;
  }
  if (!writtenEvent) {
    return null;
  }
  return createEditableEventContentHash(writtenEvent);
};

const recordedCopySpanOf = (mapping: EventMapping): TimeSpan => ({
  startTime: mapping.remoteStartTime ?? mapping.startTime,
  endTime: mapping.remoteEndTime ?? mapping.endTime,
});

const reportedStateOf = (remote: RemoteEvent): CopyState => ({
  content: remote.editableContentHash ?? null,
  availability: remote.editableAvailability ?? null,
  ...secondsOf(remote),
});

const settledPart = (wanted: string | null, other: string | null): string | null => wanted ?? other;

const driftBetween = (expected: CopyState, observed: CopyState): readonly DriftedField[] => {
  const drifted: DriftedField[] = [];
  if (observed.content !== expected.content) {
    drifted.push("content");
  }
  if (observed.availability !== expected.availability) {
    drifted.push("availability");
  }
  if (observed.startSecond !== expected.startSecond || observed.endSecond !== expected.endSecond) {
    drifted.push("time");
  }
  return drifted;
};

const compareCopy = (
  mapping: EventMapping,
  writtenEvent: MaterializedSyncableEvent | null,
  remote: RemoteEvent | null,
): CopyComparison => {
  const recorded: CopyState = {
    content: expectedContentOf(mapping, writtenEvent),
    availability: expectedAvailabilityOf(mapping, writtenEvent, remote),
    ...secondsOf(recordedCopySpanOf(mapping)),
  };
  if (!remote) {
    return { expected: copyFingerprintOf(recorded), observed: null, drifted: [] };
  }
  const reported = reportedStateOf(remote);
  const expected: CopyState = {
    ...recorded,
    content: settledPart(recorded.content, reported.content),
    availability: settledPart(recorded.availability, reported.availability),
  };
  const observed: CopyState = {
    ...reported,
    content: settledPart(reported.content, expected.content),
    availability: settledPart(reported.availability, expected.availability),
  };
  return {
    expected: copyFingerprintOf(expected),
    observed: copyFingerprintOf(observed),
    drifted: driftBetween(expected, observed),
  };
};

const unclaimedCopyFingerprintOf = (remote: RemoteEvent): string =>
  copyFingerprintOf(reportedStateOf(remote));

export { compareCopy, recordedCopySpanOf, unclaimedCopyFingerprintOf };
export type { CopyComparison };
