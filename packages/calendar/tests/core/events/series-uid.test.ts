import { describe, expect, it } from "vitest";
import { resolveSeriesUid } from "../../../src/core/events/series-uid";

const GLOBAL_OBJECT_ID_PREFIX = "040000008200E00074C5B7101A82E008";
const GLOBAL_OBJECT_ID_REMAINDER = "A0B1C2D3E4F5DA01000000000000000010000000112233445566778899AABBCCDDEEFF00";
const SERIES_UID = `${GLOBAL_OBJECT_ID_PREFIX}00000000${GLOBAL_OBJECT_ID_REMAINDER}`;
const OCCURRENCE_UID = `${GLOBAL_OBJECT_ID_PREFIX}07EA0105${GLOBAL_OBJECT_ID_REMAINDER}`;
const FOREIGN_UID = "meeting-1@google.com";

const encodeForeignGlobalObjectId = (uid: string, instanceDate: string): string => {
  const data = Buffer.concat([
    Buffer.from("vCal-Uid", "ascii"),
    Buffer.from([1, 0, 0, 0]),
    Buffer.from(uid, "utf8"),
    Buffer.from([0]),
  ]);
  const size = Buffer.alloc(4);
  size.writeUInt32LE(data.length);
  return [
    GLOBAL_OBJECT_ID_PREFIX,
    instanceDate,
    "0000000000000000",
    "0000000000000000",
    size.toString("hex"),
    data.toString("hex"),
  ].join("").toUpperCase();
};

describe("resolveSeriesUid", () => {
  it("keeps the identifier of a single event or series master", () => {
    expect(resolveSeriesUid(SERIES_UID)).toBe(SERIES_UID);
  });

  it("resolves an occurrence to the identifier its series master carries", () => {
    expect(resolveSeriesUid(OCCURRENCE_UID)).toBe(SERIES_UID);
  });

  it("resolves every occurrence of one series to the same identifier", () => {
    const laterOccurrenceUid = `${GLOBAL_OBJECT_ID_PREFIX}07EA010C${GLOBAL_OBJECT_ID_REMAINDER}`;

    expect(resolveSeriesUid(laterOccurrenceUid)).toBe(resolveSeriesUid(OCCURRENCE_UID));
  });

  it("keeps two different series apart", () => {
    const otherSeriesUid = `${GLOBAL_OBJECT_ID_PREFIX}07EA0105${GLOBAL_OBJECT_ID_REMAINDER.replace("1122", "9988")}`;

    expect(resolveSeriesUid(otherSeriesUid)).not.toBe(resolveSeriesUid(OCCURRENCE_UID));
  });

  it("matches an identifier a provider returned in lowercase", () => {
    expect(resolveSeriesUid(OCCURRENCE_UID.toLowerCase())).toBe(SERIES_UID);
  });

  it("recovers the organizer's identifier from a wrapped invitation", () => {
    expect(resolveSeriesUid(encodeForeignGlobalObjectId(FOREIGN_UID, "00000000"))).toBe(FOREIGN_UID);
  });

  it("recovers the organizer's identifier from a wrapped occurrence", () => {
    expect(resolveSeriesUid(encodeForeignGlobalObjectId(FOREIGN_UID, "07EA0105"))).toBe(FOREIGN_UID);
  });

  it.each([
    FOREIGN_UID,
    "0123456789abcdef",
    GLOBAL_OBJECT_ID_PREFIX,
    `${OCCURRENCE_UID}@organizer.example`,
  ])("leaves %s untouched", (uid) => {
    expect(resolveSeriesUid(uid)).toBe(uid);
  });
});
