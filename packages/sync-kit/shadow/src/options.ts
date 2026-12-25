import type { Instant, WindowMembership } from "@keeper.sh/sync-protocol";
import type { PlanLimits } from "@keeper.sh/sync-reconcile";
import type { ShadowLimits } from "./catalog/limits";
import type { WithheldRule } from "./input/read-completeness";
import type { CoverageRule } from "./input/stored-coverage";
import type { PlanUnit } from "./plan-unit";

interface ShadowOptions {
  readonly asOf: Instant;
  readonly maxCoverageAgeSeconds: number;
  readonly withinWindow: WindowMembership;
  readonly limits: ShadowLimits;
  readonly planLimits: PlanLimits;
  readonly plan: PlanUnit;
  readonly coverageRule?: CoverageRule;
  readonly withheldRule?: WithheldRule;
  readonly explainWrites?: boolean;
}

export type { ShadowOptions };
