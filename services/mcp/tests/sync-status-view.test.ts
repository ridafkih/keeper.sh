import { describe, expect, it } from "vitest";
import { describeSyncTrigger, groupSyncsBySource, parseSyncs } from "../views/sync-status/sync-groups";

const WORK_ID = "019c0000-0000-7000-8000-000000000001";
const PERSONAL_ID = "019c0000-0000-7000-8000-000000000002";
const FAMILY_ID = "019c0000-0000-7000-8000-000000000003";
const MISSING_ID = "019c0000-0000-7000-8000-000000000004";

const calendars = [
  { account: "me@work.test", id: WORK_ID, name: "Work", provider: "Google Calendar" },
  { account: "me@home.test", id: PERSONAL_ID, name: "Personal", provider: "iCloud" },
  { account: "me@home.test", id: FAMILY_ID, name: "Family", provider: "iCloud" },
];

describe("sync status model", () => {
  it("groups destinations under each source, sorted by name", () => {
    const groups = groupSyncsBySource(
      [
        { destinationCalendarId: PERSONAL_ID, sourceCalendarId: WORK_ID },
        { destinationCalendarId: FAMILY_ID, sourceCalendarId: WORK_ID },
        { destinationCalendarId: WORK_ID, sourceCalendarId: PERSONAL_ID },
      ],
      calendars,
    );

    expect(groups.map((group) => [group.source.name, group.destinations.map((destination) => destination.name)])).toEqual([
      ["Personal", ["Work"]],
      ["Work", ["Family", "Personal"]],
    ]);
    expect(groups[1]?.source.detail).toBe("Google Calendar · me@work.test");
  });

  it("labels calendars it cannot resolve by their ID", () => {
    const [group] = groupSyncsBySource([{ destinationCalendarId: MISSING_ID, sourceCalendarId: WORK_ID }], calendars);

    expect(group?.destinations).toEqual([{ detail: MISSING_ID, id: MISSING_ID, name: "Unknown calendar" }]);
  });

  it("reads syncs from structured content or from the plain text list", () => {
    const syncs = [{ destinationCalendarId: PERSONAL_ID, sourceCalendarId: WORK_ID }];

    expect(parseSyncs({ syncs })).toEqual(syncs);
    expect(parseSyncs(syncs)).toEqual(syncs);
    expect(parseSyncs({ mappings: syncs })).toBeNull();
  });

  it("describes a started sync", () => {
    expect(describeSyncTrigger({ sourcesRefreshed: 1, triggered: true })).toBe(
      "Sync started. 1 source will be checked again.",
    );
    expect(describeSyncTrigger({ sourcesRefreshed: 3, triggered: true })).toBe(
      "Sync started. 3 sources will be checked again.",
    );
  });
});
