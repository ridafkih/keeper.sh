import type { EventMapping, MaterializedSyncableEvent, RemoteEvent } from "@keeper.sh/calendar";
import { identifyStaleMappings } from "@keeper.sh/calendar";
import { describe, expect, test } from "vitest";
import { aCopyOf, aMappingOf, anEvent, kitCatalogOf, mapped, rowOf } from "./run-fixture";

type OptionalRemoteField =
  | "editableContentHash"
  | "editableAvailability"
  | "supportedAvailabilities";

interface DriftCase {
  readonly name: string;
  readonly event?: Partial<MaterializedSyncableEvent>;
  readonly mapping?: Partial<EventMapping>;
  readonly remote?: Partial<RemoteEvent>;
  readonly unreported?: readonly OptionalRemoteField[];
}

const withoutFields = (
  remote: RemoteEvent,
  unreported: readonly OptionalRemoteField[] = [],
): RemoteEvent => {
  const { editableAvailability, editableContentHash, supportedAvailabilities, ...always } = remote;
  return {
    ...always,
    ...(!unreported.includes("editableAvailability") && { editableAvailability }),
    ...(!unreported.includes("editableContentHash") && { editableContentHash }),
    ...(!unreported.includes("supportedAvailabilities") && { supportedAvailabilities }),
  };
};

const shifted = (milliseconds: number): Pick<RemoteEvent, "startTime"> => ({
  startTime: new Date(Date.parse("2026-07-01T09:00:00.000Z") + milliseconds),
});

const cases: readonly DriftCase[] = [
  { name: "null recorded columns and an equal copy" },
  { name: "null recorded content and a changed copy", remote: { editableContentHash: "edited" } },
  {
    mapping: { remoteContentHash: "stored" },
    name: "recorded content and an equal copy",
    remote: { editableContentHash: "stored" },
  },
  { mapping: { remoteContentHash: "stored" }, name: "recorded content and a changed copy" },
  {
    mapping: { remoteContentHash: "stored" },
    name: "content the provider did not report",
    unreported: ["editableContentHash"],
  },
  {
    event: { availability: "free" },
    name: "null recorded availability and a changed copy",
  },
  {
    event: { availability: "oof" },
    name: "an availability the destination cannot hold",
  },
  {
    event: { availability: "oof" },
    name: "an availability the destination can hold but lost",
    remote: { supportedAvailabilities: ["busy", "free", "oof"] },
  },
  {
    mapping: { remoteAvailability: "free" },
    name: "recorded availability and a changed copy",
  },
  {
    event: { availability: "free" },
    name: "availability the provider did not report",
    unreported: ["editableAvailability"],
  },
  {
    event: { availability: "free" },
    name: "no list of supported availabilities",
    remote: { editableAvailability: "free" },
    unreported: ["supportedAvailabilities"],
  },
  { name: "a sub-second time difference", remote: shifted(999) },
  { name: "a one second time difference", remote: shifted(1000) },
  {
    mapping: { remoteStartTime: new Date("2026-07-01T09:05:00.000Z") },
    name: "a recorded time that differs from the slot, kept",
    remote: shifted(300_000),
  },
  {
    mapping: { remoteStartTime: new Date("2026-07-01T09:05:00.000Z") },
    name: "a recorded time that differs from the slot, moved back",
  },
];

describe("copy fingerprints", () => {
  test.each(cases)("agree with the live drift decision for $name", (drift) => {
    const event = anEvent("one", drift.event);
    const mapping = aMappingOf(event, drift.mapping);
    const remote = withoutFields(aCopyOf(mapping, event, drift.remote), drift.unreported);
    const { staleReasonCounts } = identifyStaleMappings(
      [mapping],
      new Set([event.id]),
      new Map([[mapping.id, remote]]),
      new Map([[event.id, event]]),
    );
    const run = mapped({ events: [event], mappings: [mapping], remotes: [remote] });
    const row = rowOf(run, "mapping:m-one");
    expect({
      availability: Number(row.drifted.includes("availability")),
      content: Number(row.drifted.includes("content")),
      time: Number(row.drifted.includes("time")),
    }).toEqual({
      availability: staleReasonCounts.remoteAvailabilityChanged,
      content: staleReasonCounts.remoteContentChanged,
      time: staleReasonCounts.remoteTimeChanged,
    });
    expect(row.copyExpected === row.copyObserved).toBe(row.drifted.length === 0);
    expect(run.input.mirrors[0]?.mirrorFingerprint.value.value).toBe(row.copyExpected);
    expect(run.input.destinationListing.events?.[0]?.fingerprint.value).toBe(row.copyObserved);
    expect(kitCatalogOf(run).conflicts).toHaveLength(Number(row.drifted.length > 0));
  });

  test.each([
    ["oof", "google"],
    ["workingElsewhere", "icloud"],
    ["oof", "outlook"],
  ] as const)("a title edit on an %s copy at %s is a content conflict", (availability, provider) => {
    const event = anEvent("one", { availability });
    const mapping = aMappingOf(event, { remoteContentHash: "stored" });
    const held = new Map([["outlook", availability]]).get(provider) ?? "busy";
    const remote = aCopyOf(mapping, event, {
      editableAvailability: held,
      editableContentHash: "edited",
      supportedAvailabilities: ["busy", "free", held],
    });
    const run = mapped({ events: [event], mappings: [mapping], provider, remotes: [remote] });
    expect(kitCatalogOf(run).conflicts.map((conflict) => conflict.cause)).toEqual([
      "mirrorContentChanged",
    ]);
  });

  test("a missing content baseline is flagged only when the source also changed", () => {
    const event = anEvent("one");
    const factsWith = (changes: Partial<EventMapping>) => {
      const mapping = aMappingOf(event, changes);
      return rowOf(mapped({ events: [event], mappings: [mapping] }), "mapping:m-one").facts;
    };
    expect(factsWith({}).has("baseline_unknown")).toBe(false);
    expect(factsWith({ syncEventHash: "older" }).has("baseline_unknown")).toBe(true);
    expect(
      factsWith({ remoteContentHash: "stored", syncEventHash: "older" }).has("baseline_unknown"),
    ).toBe(false);
  });
});
