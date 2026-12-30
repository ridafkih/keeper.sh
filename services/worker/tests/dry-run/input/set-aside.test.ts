import { describe, expect, test } from "vitest";
import {
  aCopyOf,
  actionsOfKit,
  aMappingOf,
  anEvent,
  mapped,
  requestedWindow,
  rowOf,
} from "./run-fixture";

const later = {
  endTime: new Date("2026-07-02T10:00:00.000Z"),
  startTime: new Date("2026-07-02T09:00:00.000Z"),
};

describe("rows set aside", () => {
  test("two mappings in one slot leave with their event and copies, and nothing is planned", () => {
    const event = anEvent("one", { eventStateId: "series" });
    const twin = anEvent("twin", { eventStateId: "series" });
    const mappings = [aMappingOf(event), aMappingOf(twin)];
    const moved = { ...event, ...later };
    const other = anEvent("other");
    const run = mapped({
      events: [moved, other],
      mappings,
      remotes: mappings.map((mapping) => aCopyOf(mapping, event)),
    });
    expect(rowOf(run, "mapping:m-one").setAside).toBe("duplicateIdentity");
    expect(rowOf(run, "mapping:m-twin").setAside).toBe("duplicateIdentity");
    expect(run.input.mirrors).toEqual([]);
    expect(run.input.destinationListing.events).toEqual([]);
    expect(actionsOfKit(run)).toEqual(["create other"]);
  });

  test("two events in one slot leave with the mapping that would look abandoned", () => {
    const event = anEvent("one", { eventStateId: "series" });
    const twin = anEvent("twin", { eventStateId: "series", summary: "different" });
    const mapping = aMappingOf(event);
    const run = mapped({
      events: [event, twin],
      mappings: [mapping],
      remotes: [aCopyOf(mapping, event)],
    });
    expect(rowOf(run, "mapping:m-one").setAside).toBe("duplicateIdentity");
    expect(rowOf(run, "event:twin").setAside).toBe("duplicateIdentity");
    expect(actionsOfKit(run)).toEqual([]);
  });

  test("one slot shared by different series or different sources is not a duplicate", () => {
    const run = mapped({ events: [anEvent("one"), anEvent("two")] });
    expect(run.rows.map((row) => row.setAside)).toEqual([null, null]);
  });

  test.each([
    ["an event", { events: [anEvent("one", { startTime: new Date(Number.NaN) })] }, "event:one"],
    [
      "a mapping",
      { mappings: [aMappingOf(anEvent("one"), { endTime: new Date(Number.NaN) })] },
      "mapping:m-one",
    ],
    [
      "a recorded copy time beyond year 9999",
      { mappings: [aMappingOf(anEvent("one"), { remoteEndTime: new Date(8.64e15) })] },
      "mapping:m-one",
    ],
    [
      "an unlinked mapping",
      {
        mappings: [
          aMappingOf(anEvent("one"), {
            sourceCalendarId: null,
            startTime: new Date(Number.NaN),
          }),
        ],
      },
      "mapping:m-one",
    ],
    [
      "an unclaimed copy",
      {
        remotes: [
          aCopyOf(aMappingOf(anEvent("one")), anEvent("one"), { endTime: new Date(Number.NaN) }),
        ],
      },
      "copy:0",
    ],
  ] as const)("%s with an unusable time does not refuse the run", (_name, shape, key) => {
    const run = mapped(shape as never);
    expect(rowOf(run, key).setAside).toBe("invalidTime");
    expect(actionsOfKit(run)).toEqual([]);
  });

  test("a second listing of the same copy is reported once and never planned", () => {
    const event = anEvent("one");
    const mapping = aMappingOf(event);
    const copy = aCopyOf(mapping, event);
    const stray = { ...copy, deleteId: "stray", uid: "stray" };
    const run = mapped({
      events: [event],
      mappings: [mapping],
      remotes: [{ ...copy }, copy, stray, { ...stray }],
    });
    expect(rowOf(run, "copy:0").setAside).toBe("duplicateDeleteId");
    expect(rowOf(run, "copy:2").setAside).toBeNull();
    expect(rowOf(run, "copy:3").setAside).toBe("duplicateDeleteId");
    expect(actionsOfKit(run)).toEqual(["delete copy:2"]);
  });

  test("an unclaimed copy whose only claimant was set aside is set aside too", () => {
    const event = anEvent("one", { eventStateId: "series" });
    const mappings = [
      aMappingOf(event),
      aMappingOf(anEvent("twin", { eventStateId: "series" })),
    ];
    const run = mapped({
      authoritativeWindow: { timeMax: requestedWindow.timeMax, timeMin: later.endTime },
      mappings,
      remotes: [aCopyOf(aMappingOf(event), event, { deleteId: "another" })],
    });
    const row = rowOf(run, "copy:0");
    expect(row.setAside).toBe("ambiguousCopy");
    expect([...row.facts].toSorted()).toEqual([
      "behind_aggregate",
      "copy_covered",
      "copy_present",
      "in_requested",
      "uid_claimed",
    ]);
    expect(actionsOfKit(run)).toEqual([]);
  });
});
