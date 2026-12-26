import type { DryRunWork, Fingerprinter } from "../contract";
import { visitPaced } from "./pace";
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

const digestPlans = function* digestPlans(
  verdicts: readonly RowVerdict[],
  fingerprinter: Fingerprinter,
): DryRunWork<PlanDigests> {
  const live: string[] = [];
  const kit: string[] = [];
  yield* visitPaced(verdicts, (verdict) => {
    if (verdict.seed.setAside !== null) {
      return;
    }
    const { key } = verdict.seed;
    const liveAction = comparableActions[verdict.liveAction];
    if (liveAction) {
      live.push(JSON.stringify([key, liveAction, verdict.livePairedEventId]));
    }
    const kitAction = comparableActions[verdict.kitAction];
    if (kitAction) {
      kit.push(JSON.stringify([
        key,
        kitAction,
        verdict.kitPairedEventId ?? verdict.seed.mapping?.syncEventId ?? null,
      ]));
    }
  });
  const digestOf = (entries: string[]): string =>
    fingerprinter.of("id", entries.toSorted().join("\n"));
  return { kit: digestOf(kit), live: digestOf(live) };
};

export { digestPlans };
export type { PlanDigests };
