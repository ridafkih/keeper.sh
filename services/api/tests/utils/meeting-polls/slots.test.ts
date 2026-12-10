import { describe, expect, it } from "vitest";
import { clipToWindows, rankSlots } from "../../../src/utils/meeting-polls/slots";

const at = (hour: number, minute = 0): number => Date.UTC(2026, 11, 7, hour, minute);
const window = { end: at(17), start: at(9) };

describe("rankSlots", () => {
  it("lists nothing until someone has joined", () => {
    expect(rankSlots([window], [], 60)).toEqual([]);
  });

  it("puts the times everyone is free first, then who is busy in each near miss", () => {
    const slots = rankSlots([window], [
      { busy: [{ end: at(11), start: at(9) }], participantId: "ana" },
      { busy: [{ end: at(15), start: at(13) }], participantId: "ben" },
    ], 60);

    expect(slots).toEqual([
      { busyParticipantIds: [], end: at(13), start: at(11) },
      { busyParticipantIds: [], end: at(17), start: at(15) },
      { busyParticipantIds: ["ana"], end: at(11), start: at(9) },
      { busyParticipantIds: ["ben"], end: at(15), start: at(13) },
    ]);
  });

  it("drops stretches shorter than the meeting", () => {
    const slots = rankSlots([window], [
      { busy: [{ end: at(12), start: at(9) }, { end: at(17), start: at(12, 30) }], participantId: "ana" },
    ], 60);

    expect(slots).toEqual([]);
  });

  it("leaves out times when everyone is busy", () => {
    const slots = rankSlots([window], [
      { busy: [{ end: at(17), start: at(9) }], participantId: "ana" },
    ], 30);

    expect(slots).toEqual([]);
  });

  it("joins neighbouring stretches with the same people busy", () => {
    const slots = rankSlots([window], [
      { busy: [{ end: at(10), start: at(9) }], participantId: "ana" },
      { busy: [{ end: at(10), start: at(9) }, { end: at(12), start: at(10) }], participantId: "ben" },
    ], 60);

    expect(slots[0]).toEqual({ busyParticipantIds: [], end: at(17), start: at(12) });
    expect(slots).toContainEqual({ busyParticipantIds: ["ben"], end: at(12), start: at(10) });
  });
});

describe("clipToWindows", () => {
  it("keeps only busy time inside the poll's hours", () => {
    expect(clipToWindows(
      [{ end: at(10), start: at(7) }, { end: at(20), start: at(18) }, { end: at(16), start: at(15) }],
      [window],
    )).toEqual([{ end: at(10), start: at(9) }, { end: at(16), start: at(15) }]);
  });
});
