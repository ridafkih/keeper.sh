import type { DryRunWork, Fingerprinter } from "../contract";
import { visitPaced } from "./pace";
import type { PlannedSpan } from "./kit-plan";
import type { RowIndex } from "./row-index";
import type { RowVerdict } from "./row-verdict";
import type { KitAction, LiveAction } from "./vocabulary";

interface PlanDigests {
  readonly live: string;
  readonly kit: string;
}

const comparableActions: Readonly<Partial<Record<KitAction | LiveAction, string>>> = {
  create: "create",
  delete: "delete",
  recreate: "write",
  replace: "write",
  update: "write",
  write: "write",
};

const writtenSpanOf = (
  action: string,
  span: PlannedSpan | null,
): readonly [start: number, end: number] | "unreadable" | null => {
  if (!span || action === "delete") {
    return null;
  }
  if (span === "unreadable") {
    return span;
  }
  return [span.start, span.end];
};

const digestPlans = function* digestPlans(
  verdicts: readonly RowVerdict[],
  index: RowIndex,
  fingerprinter: Fingerprinter,
): DryRunWork<PlanDigests> {
  const live: string[] = [];
  const kit: string[] = [];
  yield* visitPaced(verdicts, (verdict) => {
    const { key, setAside } = verdict.seed;
    if (setAside !== null) {
      kit.push(JSON.stringify([key, "set_aside"]));
      return;
    }
    const liveAction = comparableActions[verdict.liveAction];
    if (liveAction) {
      live.push(JSON.stringify([
        key,
        liveAction,
        verdict.livePairedEventId,
        writtenSpanOf(liveAction, index.spanOfEvent(verdict.livePairedEventId)),
      ]));
    }
    const kitAction = comparableActions[verdict.kitAction];
    if (kitAction) {
      const pairedEventId = verdict.kitPairedEventId ?? verdict.seed.mapping?.syncEventId ?? null;
      const plannedSpan = verdict.kitPlannedSpan ?? index.spanOfEvent(pairedEventId);
      kit.push(JSON.stringify([
        key,
        kitAction,
        pairedEventId,
        writtenSpanOf(kitAction, plannedSpan),
      ]));
    }
  });
  const digestOf = (entries: string[]): string =>
    fingerprinter.of("id", entries.toSorted().join("\n"));
  return { kit: digestOf(kit), live: digestOf(live) };
};

export { digestPlans };
export type { PlanDigests };
