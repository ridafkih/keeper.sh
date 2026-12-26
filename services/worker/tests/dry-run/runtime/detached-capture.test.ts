import { heapStats } from "bun:jsc";
import { describe, expect, it } from "vitest";
import type { RemoteEvent } from "@keeper.sh/calendar";
import type { RunCapture } from "../../../src/dry-run/contract";
import { TEXT_PER_STEP } from "../../../src/dry-run/event-text";
import { detachCapture } from "../../../src/dry-run/runtime/detached-capture";
import { drained } from "../input/run-fixture";
import { compareCapture, createWorld, drain } from "../support/destination-world";

const MEGABYTE = 1024 * 1024;
const OBJECTS = 40;

const heldMegabytes = (): number => {
  Bun.gc(true);
  Bun.gc(true);
  const { extraMemorySize, heapSize } = heapStats();
  return (extraMemorySize + heapSize) / MEGABYTE;
};

const cutFromACalendarObject = (index: number): RemoteEvent => {
  const object = `${index}-uid@keeper.sh|/calendars/${index}/object.ics|Planning the ${index}th week|`
    .concat(Buffer.alloc(MEGABYTE, "x").toString("latin1"));
  const [uid = "", deleteId = "", summary = ""] = object.slice(0, object.indexOf("|x")).split("|");
  return {
    deleteId,
    editableContent: { description: "", isAllDay: false, location: "", summary },
    endTime: new Date("2026-07-01T10:00:00.000Z"),
    isKeeperEvent: true,
    startTime: new Date("2026-07-01T09:00:00.000Z"),
    uid,
  };
};

const mirroredRun = (): Promise<RunCapture> => {
  const world = createWorld({ provider: "caldav" });
  world.editEvent(world.addMirrored("edited").event, { summary: "Edited" });
  world.removeEvent(world.addMirrored("removed").event);
  world.addEvent("new");
  return world.runLive({ updateFails: true });
};

describe("a detached capture", () => {
  it("holds none of the text its strings were cut from", async () => {
    const capture = await mirroredRun();
    const { decision } = capture;
    if (!decision) {
      throw new Error("the live run decided nothing");
    }
    const before = heldMegabytes();
    let held: RunCapture | null = {
      ...capture,
      decision: {
        ...decision,
        operations: [],
        remoteEvents: Array.from({ length: OBJECTS }, (_unused, index) =>
          cutFromACalendarObject(index)),
      },
    };
    const heldWhole = heldMegabytes() - before;
    held = drain(detachCapture(held));
    const heldDetached = heldMegabytes() - before;

    expect(held.decision?.remoteEvents).toHaveLength(OBJECTS);
    expect(heldWhole).toBeGreaterThan(OBJECTS / 2);
    expect(heldDetached).toBeLessThan(OBJECTS / 10);
  });

  it("is compared exactly as the capture it was made from", async () => {
    const capture = await mirroredRun();
    const detached = drain(detachCapture(capture));

    expect(detached).toEqual(capture);
    expect(compareCapture(detached).record).toEqual(compareCapture(capture).record);
  });

  it("rests after each long text it copies", async () => {
    const capture = await mirroredRun();
    const { decision } = capture;
    if (!decision) {
      throw new Error("the live run decided nothing");
    }
    const stepsToDetach = (description: string): number => {
      const remoteEvents = Array.from({ length: OBJECTS }, (_unused, index) => {
        const remote = cutFromACalendarObject(index);
        return {
          ...remote,
          editableContent: { description, isAllDay: false, location: "", summary: "" },
        };
      });
      return drained(detachCapture({ ...capture, decision: { ...decision, remoteEvents } })).yields;
    };

    expect(stepsToDetach("x".repeat(TEXT_PER_STEP)) - stepsToDetach("short")).toBe(OBJECTS);
  });
});
