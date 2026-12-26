import type { EventLeftOutBy, Fingerprinter, RowKind, RowSeed } from "../contract";
import type { RowIndex } from "./row-index";
import type { RowVerdict } from "./row-verdict";
import { epochSeconds, reasonToken, recordId } from "./safe-values";

const kindCodes: Readonly<Record<RowKind, string>> = { copy: "c", event: "e", mapping: "m" };

interface RecordedSpan {
  readonly startTime: Date;
  readonly endTime: Date;
}

interface MovedSpan {
  readonly start: number | null;
  readonly end: number | null;
}

const kindOf = ({ event, mapping }: RowSeed): RowKind => {
  if (mapping) {
    return "mapping";
  }
  if (event) {
    return "event";
  }
  return "copy";
};

const isWorthEncoding = (value: unknown): boolean => {
  if (Array.isArray(value)) {
    return value.length > 0;
  }
  return (value ?? false) !== false;
};

const plannedTimeOf = (
  { kitPlannedSpan, kitPlansAnotherTime }: RowVerdict,
): readonly [start: number, end: number] | "unreadable" | null => {
  if (!kitPlannedSpan || !kitPlansAnotherTime) {
    return null;
  }
  if (kitPlannedSpan === "unreadable") {
    return kitPlannedSpan;
  }
  return [kitPlannedSpan.start, kitPlannedSpan.end];
};

const movedSpanOf = (recorded: RecordedSpan | null, current: RecordedSpan | null): MovedSpan => {
  const start = epochSeconds(current?.startTime);
  const end = epochSeconds(current?.endTime);
  if (start === epochSeconds(recorded?.startTime) && end === epochSeconds(recorded?.endTime)) {
    return { end: null, start: null };
  }
  return { end, start };
};

const encodePresent = (value: string | null, encode: (present: string) => string): string | null => {
  if (value === null) {
    return null;
  }
  return encode(value);
};

const differingFrom = (value: string | null, reference: string | null): string | null => {
  if (value === reference) {
    return null;
  }
  return value;
};

const leftOutReasonOf = (
  { seed }: RowVerdict,
  livePairedAnotherEvent: string | null,
): EventLeftOutBy | null => {
  if (livePairedAnotherEvent !== null) {
    return null;
  }
  return seed.leftOutBy;
};

type EncodedField = readonly [name: string, value: unknown];

interface RowIdentifiers {
  readonly mappingId: string | null;
  readonly eventId: string | null;
  readonly eventStateId: string | null;
  readonly sourceCalendarId: string | null;
  readonly remoteUid: string | null;
  readonly remoteDeleteId: string | null;
}

const identifiersOf = ({ event, mapping, remote }: RowSeed): RowIdentifiers => {
  if (mapping) {
    return {
      eventId: mapping.syncEventId,
      eventStateId: mapping.eventStateId,
      mappingId: mapping.id,
      remoteDeleteId: remote?.deleteId ?? mapping.deleteIdentifier,
      remoteUid: remote?.uid ?? mapping.destinationEventUid,
      sourceCalendarId: mapping.sourceCalendarId,
    };
  }
  return {
    eventId: event?.id ?? null,
    eventStateId: event?.eventStateId ?? null,
    mappingId: null,
    remoteDeleteId: remote?.deleteId ?? null,
    remoteUid: remote?.uid ?? null,
    sourceCalendarId: event?.calendarId ?? null,
  };
};

const encodeRow = (
  verdict: RowVerdict,
  index: RowIndex,
  fingerprinter: Fingerprinter,
): string => {
  const { livePairedEventId, seed } = verdict;
  const identifiers = identifiersOf(seed);
  const identified = (value: string | null): string | null =>
    encodePresent(value, (present) => recordId(present, fingerprinter));
  const hashed = (
    domain: "content" | "delete_id" | "uid",
    value: string | null,
  ): string | null => encodePresent(value, (present) => fingerprinter.of(domain, present));

  const livePairedAnotherEvent = differingFrom(livePairedEventId, identifiers.eventId);
  const pairedRow = index.eventRow(livePairedAnotherEvent ?? "");
  const recorded = seed.mapping ?? seed.event ?? seed.remote;
  const moved = movedSpanOf(
    recorded,
    pairedRow?.event ?? seed.event ?? seed.eventBeyondWindow ?? recorded,
  );
  const fields: readonly EncodedField[] = [
    ["k", kindCodes[kindOf(seed)]],
    ["m", identified(identifiers.mappingId)],
    ["ev", identified(identifiers.eventId)],
    ["le", identified(livePairedAnotherEvent)],
    ["es", identified(identifiers.eventStateId)],
    ["sc", identified(identifiers.sourceCalendarId)],
    ["s", epochSeconds(recorded?.startTime)],
    ["e", epochSeconds(recorded?.endTime)],
    ["ns", moved.start],
    ["ne", moved.end],
    ["f", [...seed.facts]],
    ["lo", leftOutReasonOf(verdict, livePairedAnotherEvent)],
    ["lp", verdict.liveAction],
    ["lr", verdict.liveReasons],
    ["ls", verdict.live.steps],
    ["lx", verdict.live.omittedSteps || null],
    ["lf", verdict.live.endState],
    ["kp", verdict.kitAction],
    ["kr", encodePresent(verdict.kitCause, reasonToken)],
    [
      "ke",
      identified(differingFrom(verdict.kitPairedEventId ?? livePairedEventId, livePairedEventId)),
    ],
    ["kt", plannedTimeOf(verdict)],
    ["dr", seed.drifted],
    ["df", verdict.liveContentFields],
    ["sb", hashed("content", seed.sourceBaseline)],
    ["so", hashed("content", verdict.sourceObserved)],
    ["ce", hashed("content", seed.copyExpected)],
    ["co", hashed("content", seed.copyObserved)],
    ["u", hashed("uid", identifiers.remoteUid)],
    ["d", hashed("delete_id", identifiers.remoteDeleteId)],
    ["cl", verdict.liveChecks],
    ["ck", verdict.kitChecks],
    ["x", verdict.label],
  ];
  return JSON.stringify(
    Object.fromEntries(fields.filter(([, value]) => isWorthEncoding(value))),
  );
};

export { encodeRow };
