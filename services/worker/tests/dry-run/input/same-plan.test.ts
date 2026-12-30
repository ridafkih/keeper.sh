import { describe, expect, test } from "vitest";
import type { RunShape } from "./run-fixture";
import {
  aCopyOf,
  actionsOfKit,
  actionsOfLive,
  aMappingOf,
  anEvent,
  aSource,
  mapped,
  requestedWindow,
} from "./run-fixture";

const event = anEvent("one");
const mapping = aMappingOf(event);
const copy = aCopyOf(mapping, event);
const edited = { ...event, summary: "edited" };
const moved = {
  ...event,
  endTime: new Date("2026-07-03T10:00:00.000Z"),
  startTime: new Date("2026-07-03T09:00:00.000Z"),
};
const beforeWindow = {
  endTime: new Date("2026-05-01T10:00:00.000Z"),
  startTime: new Date("2026-05-01T09:00:00.000Z"),
};
const lateCoverage = {
  timeMax: requestedWindow.timeMax,
  timeMin: new Date("2026-08-01T00:00:00.000Z"),
};
const stray = { ...copy, deleteId: "stray", uid: "stray" };
const steady = { events: [event], mappings: [mapping], remotes: [copy] };

const scenarios: readonly (readonly [string, RunShape, readonly string[]])[] = [
  ["steady", steady, []],
  ["new event", { events: [event] }, ["create one"]],
  ["edited", { ...steady, events: [edited] }, ["write m-one"]],
  ["moved", { ...steady, events: [moved] }, ["write m-one"]],
  ["removed", { ...steady, events: [] }, ["delete m-one"]],
  [
    "null stored hash",
    { ...steady, mappings: [{ ...mapping, syncEventHash: null }] },
    ["write m-one"],
  ],
  ["copy missing on a full read", { ...steady, remotes: [] }, ["write m-one"]],
  [
    "copy missing on a targeted read",
    { ...steady, coveredMappingIds: new Set(["m-one"]), remotes: [] },
    ["write m-one"],
  ],
  [
    "copy not covered by a targeted read",
    { ...steady, coveredMappingIds: new Set<string>(), remotes: [] },
    [],
  ],
  [
    "copy left the requested window",
    { mappings: [{ ...mapping, ...beforeWindow }], remotes: [{ ...copy, ...beforeWindow }] },
    ["delete m-one"],
  ],
  [
    "mapping without a source",
    { ...steady, events: [], mappings: [{ ...mapping, eventStateId: null, sourceCalendarId: null }] },
    ["delete m-one"],
  ],
  [
    "source no longer mapped",
    { ...steady, authoritativeWindow: null, events: [], sources: [] },
    ["delete m-one"],
  ],
  [
    "one source unverified",
    {
      authoritativeWindow: null,
      events: [event],
      mappings: [aMappingOf(anEvent("two", { calendarId: "source-2" }))],
      sources: [aSource("source-1"), aSource("source-2", { window: null })],
    },
    ["create one"],
  ],
  [
    "withheld series beside an ordinary event",
    {
      events: [event],
      mappings: [aMappingOf(anEvent("series"))],
      remotes: [aCopyOf(aMappingOf(anEvent("series")), anEvent("series"))],
      withheldStateIds: ["state-series"],
    },
    ["create one"],
  ],
  ["unclaimed copy inside coverage", { ...steady, remotes: [copy, stray] }, ["delete copy:1"]],
  [
    "unclaimed copy behind coverage",
    { authoritativeWindow: lateCoverage, remotes: [stray] },
    ["delete copy:0"],
  ],
  [
    "unclaimed copy behind coverage with a claimed uid",
    {
      authoritativeWindow: lateCoverage,
      ...steady,
      remotes: [copy, { ...copy, deleteId: "stray" }],
    },
    [],
  ],
  [
    "event ending exactly at the window start",
    {
      events: [
        anEvent("edge", {
          endTime: requestedWindow.timeMin,
          startTime: new Date("2026-05-31T23:00:00.000Z"),
        }),
      ],
    },
    [],
  ],
  [
    "zero-length event at the window start",
    {
      events: [
        anEvent("edge", { endTime: requestedWindow.timeMin, startTime: requestedWindow.timeMin }),
      ],
    },
    ["create edge"],
  ],
];

describe("the mapped input reaches the same plan as the live engine", () => {
  test.each(scenarios)("%s", (_name, shape, expected) => {
    expect(actionsOfLive(shape)).toEqual(expected);
    expect(actionsOfKit(mapped(shape))).toEqual(expected);
  });
});
