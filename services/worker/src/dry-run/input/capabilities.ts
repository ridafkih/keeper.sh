import type { Capabilities } from "@keeper.sh/sync-protocol";

type ProviderFamily = "google" | "microsoft" | "caldav";

const providerFamilies: ReadonlyMap<string, ProviderFamily> = new Map([
  ["google", "google"],
  ["outlook", "microsoft"],
  ["caldav", "caldav"],
  ["icloud", "caldav"],
  ["fastmail", "caldav"],
]);

const providerFamilyOf = (provider: string): ProviderFamily | null =>
  providerFamilies.get(provider) ?? null;

const capabilitiesByFamily = {
  google: {
    provider: "google",
    delta: { kind: "tokenized", windowBoundToCursor: true },
    deletionAuthority: "snapshotAbsence",
    removalsAreAmbiguous: false,
    precondition: "matchesVersion",
    provenanceChannel: "extendedProperty",
    quotaScope: "perUser",
    throttleSignals: [
      { status: 403, hasRetryAfter: false },
      { status: 429, hasRetryAfter: true },
    ],
    representableRange: {
      minimumSpanSeconds: 60,
      zeroDuration: "accept",
      invertedRange: "reject",
      allDayGrid: "utcDay",
    },
    allDay: "dateOnly",
    recurrenceWrite: "rfc5545",
    echoesWrites: true,
  },
  microsoft: {
    provider: "microsoft",
    delta: { kind: "tokenized", windowBoundToCursor: true },
    deletionAuthority: "snapshotAbsence",
    removalsAreAmbiguous: false,
    precondition: "matchesVersion",
    provenanceChannel: "extendedProperty",
    quotaScope: "perMailbox",
    throttleSignals: [
      { status: 429, hasRetryAfter: true },
      { status: 503, hasRetryAfter: true },
    ],
    representableRange: {
      minimumSpanSeconds: 0,
      zeroDuration: "accept",
      invertedRange: "clampToStart",
      allDayGrid: "utcDay",
    },
    allDay: "utcMidnightPair",
    recurrenceWrite: "providerNative",
    echoesWrites: true,
  },
  caldav: {
    provider: "caldav",
    delta: { kind: "tokenized", windowBoundToCursor: false },
    deletionAuthority: "snapshotAbsence",
    removalsAreAmbiguous: false,
    precondition: "matchesVersion",
    provenanceChannel: "uidSuffix",
    quotaScope: "perCollection",
    throttleSignals: [
      { status: 429, hasRetryAfter: true },
      { status: 503, hasRetryAfter: true },
    ],
    representableRange: {
      minimumSpanSeconds: 1,
      zeroDuration: "reject",
      invertedRange: "reject",
      allDayGrid: "utcDay",
    },
    allDay: "dateOnly",
    recurrenceWrite: "rfc5545",
    echoesWrites: false,
  },
} as const satisfies { readonly [Family in ProviderFamily]: Capabilities<Family> };

export { capabilitiesByFamily, providerFamilyOf };
export type { ProviderFamily };
