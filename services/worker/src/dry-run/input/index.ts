import type { DestinationReadContext } from "@keeper.sh/sync";
import {
  defaultPlanLimits,
  defaultWindowMembership,
} from "@keeper.sh/sync-reconcile";
import type { DestinationSyncInput, WithheldSourceEvent } from "@keeper.sh/sync-shadow";
import { defaultShadowLimits } from "@keeper.sh/sync-shadow";
import type { DryRunWork, MappedRun, MappingOutcome, RunCapture } from "../contract";
import type { ProviderFamily } from "./capabilities";
import { capabilitiesByFamily, providerFamilyOf } from "./capabilities";
import { storedCoverageOf } from "./coverage";
import { destinationListingOf, destinationReadOf } from "./destination-listing";
import { mapEvents } from "./events";
import { installation } from "./kit-rows";
import { mapMappings } from "./mappings";
import { readRun } from "./read-run";
import type { RunScope } from "./run-scope";
import { calendarKeyOf, runScopeOf } from "./run-scope";
import { substitutionsOf } from "./substitutions";
import { instantOf, isCanonicalDate, isCanonicalWindow, timeWindowOf } from "./times";
import { mapUnclaimedCopies } from "./unclaimed-copies";

const unmappable = (reason: string): MappingOutcome => ({ kind: "unmappable", reason });

const everyWindowIsUsable = (context: DestinationReadContext): boolean =>
  [
    context.requestedWindow,
    context.authoritativeWindow,
    ...context.sources.map((source) => source.window),
  ].every((window) => !window || isCanonicalWindow(window));

const everyRecordingIsUsable = (context: DestinationReadContext): boolean =>
  context.sources.every((source) => !source.recordedAt || isCanonicalDate(source.recordedAt));

const everyEventHasAConfiguredSource = (scope: RunScope): boolean =>
  scope.decision.localEvents.every((event) => scope.sources.has(event.calendarId));

const completenessOf = (
  withheld: readonly WithheldSourceEvent[],
): DestinationSyncInput["completeness"] => ({
  withheld,
  withheldCounts: {
    overBudgetRecurrenceSeries: withheld.length,
    emptyTimeRange: 0,
    invertedTimeRange: 0,
    missingSourceEventUid: 0,
    excludedBySyncPolicy: 0,
    outsideReconciliationWindow: 0,
    unparseableStoredPayload: 0,
    unresolvableTimeZone: 0,
    supersededRevision: 0,
  },
});

const optionsOf = (asOf: Date): MappedRun["options"] => ({
  asOf: instantOf(asOf),
  maxCoverageAgeSeconds: Number.MAX_SAFE_INTEGER,
  withinWindow: defaultWindowMembership,
  limits: defaultShadowLimits,
  planLimits: defaultPlanLimits,
  coverageRule: "perSource",
  withheldRule: "shieldNamedUids",
  explainWrites: true,
});

const unclaimedCopyCoverageOf = (
  context: DestinationReadContext,
): NonNullable<DestinationSyncInput["retirement"]>["unclaimedCopyCoverage"] => {
  if (!context.authoritativeWindow) {
    return null;
  }
  return timeWindowOf(context.authoritativeWindow);
};

const mapScope = function* mapScope(scope: RunScope): DryRunWork<MappedRun> {
  const run = yield* readRun(scope);
  const events = yield* mapEvents(scope, run);
  const mappings = yield* mapMappings(scope, run);
  const unclaimed = yield* mapUnclaimedCopies(scope, run, mappings.keptUids);
  const { context, family } = scope;
  const sourceCalendars = [...scope.sources.keys()].map((id) => calendarKeyOf(scope, id));
  return {
    input: {
      installation,
      destination: {
        key: calendarKeyOf(scope, context.destination.calendarId),
        access: "readWrite",
      },
      capabilities: capabilitiesByFamily[family],
      mirrorWindow: timeWindowOf(context.requestedWindow),
      mappedSourceCalendars: sourceCalendars,
      storedSourceEvents: events.storedSourceEvents,
      mirrors: mappings.mirrors,
      destinationListing: destinationListingOf(scope, [...mappings.copies, ...unclaimed.copies]),
      storedCoverage: [...scope.sources.values()].map((source) => storedCoverageOf(scope, source)),
      completeness: completenessOf(mappings.withheld),
      witness: {
        sourceCalendarsBeforeRemoteRead: sourceCalendars,
        sourceCalendarsAtLocalRead: sourceCalendars,
        coverageNarrowedUnderSourceLocks: true,
      },
      normalization: { appliedBy: "caller", provider: family },
      destinationRead: destinationReadOf(scope),
      retirement: {
        unlinkedMirrors: mappings.unlinkedMirrors,
        unclaimedCopyCoverage: unclaimedCopyCoverageOf(context),
      },
    },
    options: optionsOf(scope.asOf),
    rows: [...mappings.rows, ...events.rows, ...unclaimed.rows],
    foreignRemoteCount: unclaimed.foreignRemoteCount,
    substitutions: substitutionsOf(scope, run, events),
  };
};

const familyOfRun = (context: DestinationReadContext): ProviderFamily | null =>
  providerFamilyOf(context.destination.provider);

const mapRunCapture = function* mapRunCapture(
  capture: RunCapture,
  asOf: Date,
): DryRunWork<MappingOutcome> {
  const { context, decision } = capture;
  if (!context) {
    return unmappable("no_read_context");
  }
  if (!decision) {
    return unmappable("no_live_decision");
  }
  const family = familyOfRun(context);
  if (!family) {
    return unmappable("unknown_provider");
  }
  if (context.sourceCalendarsChangedDuringRead) {
    return unmappable("sources_changed");
  }
  if (!isCanonicalDate(asOf) || !everyWindowIsUsable(context) || !everyRecordingIsUsable(context)) {
    return unmappable("invalid_window");
  }
  const scope = runScopeOf({ context, decision, family, asOf });
  if (!everyEventHasAConfiguredSource(scope)) {
    return unmappable("event_from_unconfigured_source");
  }
  return { kind: "mapped", run: yield* mapScope(scope) };
};

export { mapRunCapture };
