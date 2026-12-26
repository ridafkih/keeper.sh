import type { SetAsideReason } from "../contract";
import type { TimeSpan } from "./times";

interface SeriesMember {
  readonly sourceCalendarId: string;
  readonly uid: string;
  readonly span: TimeSpan;
  readonly hasUsableTimes: boolean;
}

const seriesKeyOf = (sourceCalendarId: string, uid: string): string =>
  JSON.stringify([sourceCalendarId, uid]);

const slotKeyOf = (member: SeriesMember): string =>
  JSON.stringify([
    member.sourceCalendarId,
    member.uid,
    member.span.startTime.getTime(),
    member.span.endTime.getTime(),
  ]);

interface SeriesLedger {
  readonly claim: (side: "mapping" | "event", member: SeriesMember) => void;
  readonly hasDuplicateMappings: () => boolean;
  readonly reasonFor: (sourceCalendarId: string, uid: string) => SetAsideReason | null;
}

const createSeriesLedger = (): SeriesLedger => {
  const reasons = new Map<string, SetAsideReason>();
  let duplicateMappingsSeen = false;
  const claimed = { event: new Set<string>(), mapping: new Set<string>() };
  return {
    claim: (side, member) => {
      const series = seriesKeyOf(member.sourceCalendarId, member.uid);
      if (!member.hasUsableTimes) {
        reasons.set(series, "invalidTime");
        return;
      }
      const slot = slotKeyOf(member);
      if (claimed[side].has(slot)) {
        duplicateMappingsSeen ||= side === "mapping";
        if (!reasons.has(series)) {
          reasons.set(series, "duplicateIdentity");
        }
      }
      claimed[side].add(slot);
    },
    hasDuplicateMappings: () => duplicateMappingsSeen,
    reasonFor: (sourceCalendarId, uid) => reasons.get(seriesKeyOf(sourceCalendarId, uid)) ?? null,
  };
};

export { createSeriesLedger };
export type { SeriesLedger };
