import { materializeRecurrenceEvents } from "@keeper.sh/calendar";
import type { SyncableEvent } from "@keeper.sh/calendar";
import { parseCalDAVSourceEvents } from "@keeper.sh/calendar/caldav";
import { describe, expect, it } from "vitest";
import { planSeriesDeletion, planSeriesUpdate } from "../../../src/mutations/recurrence/plan-series-edit";
import type { EventEditScope, EventUpdateInput } from "../../../src/types";

const UID = "series@fastmail.example";
const CONTINUATION_UID = "continuation@user.keeper.sh";
const NOW = new Date("2027-01-01T00:00:00Z");
const TORONTO = "America/Toronto";

const TORONTO_VTIMEZONE = [
  "BEGIN:VTIMEZONE",
  "TZID:America/Toronto",
  "BEGIN:DAYLIGHT",
  "DTSTART:20070311T020000",
  "RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU",
  "TZOFFSETFROM:-0500",
  "TZOFFSETTO:-0400",
  "END:DAYLIGHT",
  "BEGIN:STANDARD",
  "DTSTART:20071104T020000",
  "RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU",
  "TZOFFSETFROM:-0400",
  "TZOFFSETTO:-0500",
  "END:STANDARD",
  "END:VTIMEZONE",
];

const ALARM = [
  "BEGIN:VALARM",
  "UID:alarm-1",
  "ACTION:DISPLAY",
  "DESCRIPTION:Reminder",
  "TRIGGER:-PT15M",
  "END:VALARM",
];

const buildEvent = (lines: string[]): string[] => [
  "BEGIN:VEVENT",
  `UID:${UID}`,
  "DTSTAMP:20260101T000000Z",
  ...lines,
  ...ALARM,
  "END:VEVENT",
];

const buildIcs = (...events: string[][]): string => [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "PRODID:-//Test//EN",
  ...TORONTO_VTIMEZONE,
  ...events.flat(),
  "END:VCALENDAR",
].join("\r\n");

const buildThursdayMaster = (rule = "FREQ=WEEKLY;BYDAY=TH", extra: string[] = []): string[] => buildEvent([
  "DTSTART;TZID=America/Toronto:20270204T180000",
  "DTEND;TZID=America/Toronto:20270204T190000",
  `RRULE:${rule}`,
  "SUMMARY:Climbing",
  "DESCRIPTION:Bring shoes",
  "LOCATION:Gym",
  "CATEGORIES:Sport",
  "X-CUSTOM;X-PARAM=kept:value",
  ...extra,
]);

const buildOverride = (recurrenceId: string, start: string, end: string, summary = "Climbing"): string[] =>
  buildEvent([
    `RECURRENCE-ID;TZID=America/Toronto:${recurrenceId}`,
    `DTSTART;TZID=America/Toronto:${start}`,
    `DTEND;TZID=America/Toronto:${end}`,
    `SUMMARY:${summary}`,
  ]);

interface Occurrence {
  end: string;
  start: string;
  title: string;
}

const listOccurrences = (ics: string, until = "2028-01-01T00:00:00Z"): Occurrence[] => {
  const events = parseCalDAVSourceEvents(ics).map((event, index): SyncableEvent => ({
    ...event,
    calendarId: "calendar",
    calendarName: null,
    calendarUrl: null,
    exceptionDates: event.exceptionDates?.map(({ date }) => date),
    id: String(index),
    sourceEventUid: event.uid,
    summary: event.title ?? "",
  }));
  return materializeRecurrenceEvents(events, {
    end: new Date(until),
    start: new Date("2026-01-01T00:00:00Z"),
  }).map((event) => ({
    end: event.endTime.toISOString(),
    start: event.startTime.toISOString(),
    title: event.summary,
  }));
};

const listStarts = (ics: string, until?: string): string[] =>
  listOccurrences(ics, until).map(({ start }) => start);

interface EditOptions {
  accountEmail?: string;
  calendarTimeZone?: string;
  occurrenceStart?: string | null;
  scope: EventEditScope;
}

const buildTarget = (ics: string, options: EditOptions) => {
  let occurrenceStart: Date | null = null;
  if (options.occurrenceStart) {
    occurrenceStart = new Date(options.occurrenceStart);
  }
  return {
    accountEmail: options.accountEmail ?? null,
    calendarTimeZone: options.calendarTimeZone,
    ics,
    now: NOW,
    occurrenceStart,
    scope: options.scope,
    uid: UID,
  };
};

const update = (ics: string, options: EditOptions, updates: EventUpdateInput) => {
  const plan = planSeriesUpdate({
    ...buildTarget(ics, options),
    continuationUid: CONTINUATION_UID,
    updates,
  });
  return { continuation: plan.continuation?.ics ?? "", ics: plan.ics, selected: plan.selected };
};

const remove = (ics: string, options: EditOptions) => planSeriesDeletion(buildTarget(ics, options));

const removeAndRead = (ics: string, options: EditOptions): string => {
  const plan = remove(ics, options);
  if (plan.kind !== "save") {
    throw new Error("Expected the series to be kept");
  }
  return plan.ics;
};

describe("updating this and following occurrences", () => {
  it("moves a weekly Thursday series to Tuesdays and leaves earlier occurrences alone", () => {
    const ics = buildIcs(buildThursdayMaster());
    const { continuation, ics: head, selected } = update(
      ics,
      { occurrenceStart: "2027-03-11T23:00:00Z", scope: "this_and_following" },
      { startTime: "2027-03-09T22:00:00Z" },
    );

    expect(listOccurrences(head)).toEqual(
      listOccurrences(ics).filter(({ start }) => start < "2027-03-11"),
    );
    expect(listOccurrences(continuation).slice(0, 2)).toEqual([
      { end: "2027-03-09T23:00:00.000Z", start: "2027-03-09T22:00:00.000Z", title: "Climbing" },
      { end: "2027-03-16T22:00:00.000Z", start: "2027-03-16T21:00:00.000Z", title: "Climbing" },
    ]);
    expect(continuation).toContain("DTSTART;TZID=America/Toronto:20270309T170000");
    expect(continuation).toContain("RRULE:FREQ=WEEKLY;BYDAY=TU");
    expect(selected).toEqual({ slot: new Date("2027-03-09T22:00:00Z"), uid: CONTINUATION_UID });
  });

  it("keeps local time across both daylight saving changes", () => {
    const { continuation } = update(
      buildIcs(buildThursdayMaster()),
      { occurrenceStart: "2027-02-11T23:00:00Z", scope: "this_and_following" },
      { startTime: "2027-02-09T23:00:00Z" },
    );
    const starts = listStarts(continuation);

    expect(starts).toContain("2027-03-09T23:00:00.000Z");
    expect(starts).toContain("2027-03-16T22:00:00.000Z");
    expect(starts).toContain("2027-11-09T23:00:00.000Z");
  });

  it("carries alarms and properties it does not know into both parts", () => {
    const { continuation, ics } = update(
      buildIcs(buildThursdayMaster()),
      { occurrenceStart: "2027-02-11T23:00:00Z", scope: "this_and_following" },
      { startTime: "2027-02-09T23:00:00Z" },
    );

    for (const part of [ics, continuation]) {
      expect(part).toContain("TRIGGER:-PT15M");
      expect(part).toContain("CATEGORIES:Sport");
      expect(part).toContain("X-CUSTOM;X-PARAM=kept:value");
      expect(part).toContain("DESCRIPTION:Bring shoes");
      expect(part).toContain("BEGIN:VTIMEZONE");
    }
    expect(ics).not.toContain(CONTINUATION_UID);
    expect(continuation).not.toContain(UID);
  });

  it("splits COUNT between the parts, counting excluded occurrences", () => {
    const { continuation, ics } = update(
      buildIcs(buildThursdayMaster("FREQ=WEEKLY;COUNT=6", [
        "EXDATE;TZID=America/Toronto:20270211T180000",
      ])),
      { occurrenceStart: "2027-02-25T23:00:00Z", scope: "this_and_following" },
      { startTime: "2027-02-23T23:00:00Z" },
    );

    expect(listStarts(ics)).toEqual(["2027-02-04T23:00:00.000Z", "2027-02-18T23:00:00.000Z"]);
    expect(listStarts(continuation)).toEqual([
      "2027-02-23T23:00:00.000Z",
      "2027-03-02T23:00:00.000Z",
      "2027-03-09T23:00:00.000Z",
    ]);
  });

  it("keeps the last occurrence when the day moves past the original UNTIL", () => {
    const { continuation } = update(
      buildIcs(buildThursdayMaster("FREQ=WEEKLY;BYDAY=TH;UNTIL=20270304T230000Z")),
      { occurrenceStart: "2027-02-18T23:00:00Z", scope: "this_and_following" },
      { startTime: "2027-02-19T23:00:00Z" },
    );

    expect(listStarts(continuation)).toEqual([
      "2027-02-19T23:00:00.000Z",
      "2027-02-26T23:00:00.000Z",
      "2027-03-05T23:00:00.000Z",
    ]);
  });

  it("moves later exceptions with the series and keeps the ones changed by hand", () => {
    const { continuation, ics } = update(
      buildIcs(
        buildThursdayMaster("FREQ=WEEKLY;BYDAY=TH;COUNT=7", [
          "EXDATE;TZID=America/Toronto:20270304T180000",
        ]),
        buildOverride("20270211T180000", "20270212T100000", "20270212T110000", "Past exception"),
        buildOverride("20270225T180000", "20270225T180000", "20270225T190000", "Renamed"),
        buildOverride("20270311T180000", "20270313T100000", "20270313T110000", "Moved"),
      ),
      { occurrenceStart: "2027-02-18T23:00:00Z", scope: "this_and_following" },
      { startTime: "2027-02-16T23:00:00Z" },
    );

    expect(listOccurrences(ics).map(({ start, title }) => [start, title])).toEqual([
      ["2027-02-04T23:00:00.000Z", "Climbing"],
      ["2027-02-12T15:00:00.000Z", "Past exception"],
    ]);
    expect(listOccurrences(continuation).map(({ start, title }) => [start, title])).toEqual([
      ["2027-02-16T23:00:00.000Z", "Climbing"],
      ["2027-02-23T23:00:00.000Z", "Renamed"],
      ["2027-03-13T15:00:00.000Z", "Moved"],
      ["2027-03-16T22:00:00.000Z", "Climbing"],
    ]);
  });

  it("changes the whole series when the first occurrence is chosen", () => {
    const { continuation, ics } = update(
      buildIcs(buildThursdayMaster("FREQ=WEEKLY;COUNT=2")),
      { occurrenceStart: "2027-02-04T23:00:00Z", scope: "this_and_following" },
      { startTime: "2027-02-02T23:00:00Z" },
    );

    expect(continuation).toBe("");
    expect(listStarts(ics)).toEqual(["2027-02-02T23:00:00.000Z", "2027-02-09T23:00:00.000Z"]);
  });

  it("renames without moving anything", () => {
    const original = buildIcs(buildThursdayMaster("FREQ=WEEKLY;COUNT=4"));
    const { continuation, ics } = update(
      original,
      { occurrenceStart: "2027-02-18T23:00:00Z", scope: "this_and_following" },
      { title: "Bouldering" },
    );

    expect([...listStarts(ics), ...listStarts(continuation)]).toEqual(listStarts(original));
    expect(new Set(listOccurrences(continuation).map(({ title }) => title))).toEqual(new Set(["Bouldering"]));
    expect(new Set(listOccurrences(ics).map(({ title }) => title))).toEqual(new Set(["Climbing"]));
  });

  it("splits an all-day series on dates", () => {
    const { continuation, ics } = update(
      buildIcs(buildEvent([
        "DTSTART;VALUE=DATE:20270204",
        "DTEND;VALUE=DATE:20270205",
        "RRULE:FREQ=WEEKLY;UNTIL=20270225",
        "SUMMARY:Bins",
      ])),
      { occurrenceStart: "2027-02-18T00:00:00Z", scope: "this_and_following" },
      { startTime: "2027-02-16T00:00:00.000Z" },
    );

    expect(ics).toContain("UNTIL=20270217");
    expect(listStarts(ics)).toEqual(["2027-02-04T00:00:00.000Z", "2027-02-11T00:00:00.000Z"]);
    expect(continuation).toContain("DTSTART;VALUE=DATE:20270216");
    expect(listStarts(continuation)).toEqual(["2027-02-16T00:00:00.000Z", "2027-02-23T00:00:00.000Z"]);
  });

  it("refuses to split a series someone else organizes", () => {
    const ics = buildIcs(buildThursdayMaster("FREQ=WEEKLY", [
      "ORGANIZER:mailto:boss@example.com",
      "ATTENDEE;PARTSTAT=ACCEPTED:mailto:me@example.com",
    ]));

    expect(() => update(
      ics,
      { accountEmail: "me@example.com", occurrenceStart: "2027-02-18T23:00:00Z", scope: "this_and_following" },
      { startTime: "2027-02-16T23:00:00Z" },
    )).toThrow(/organizes this series/u);
  });

  it("refuses an ID that names the whole series", () => {
    expect(() => update(
      buildIcs(buildThursdayMaster()),
      { occurrenceStart: null, scope: "this_and_following" },
      { startTime: "2027-02-16T23:00:00Z" },
    )).toThrow(/whole series/u);
  });
});

describe("moving weekdays, month days and times", () => {
  const moveAll = (rule: string, occurrenceStart: string, startTime: string): string =>
    update(buildIcs(buildThursdayMaster(rule)), { occurrenceStart, scope: "all" }, { startTime }).ics;

  it("moves only the chosen day of a series on several days", () => {
    const ics = moveAll("FREQ=WEEKLY;BYDAY=MO,TH;COUNT=4", "2027-02-11T23:00:00Z", "2027-02-10T23:00:00Z");

    expect(ics).toContain("BYDAY=MO,WE");
    expect(listStarts(ics)).toEqual([
      "2027-02-03T23:00:00.000Z",
      "2027-02-08T23:00:00.000Z",
      "2027-02-10T23:00:00.000Z",
      "2027-02-15T23:00:00.000Z",
    ]);
  });

  it("refuses to move a day onto or past another day of the series", () => {
    expect(() => moveAll("FREQ=WEEKLY;BYDAY=TU,TH", "2027-02-11T23:00:00Z", "2027-02-09T23:00:00Z"))
      .toThrow(/several days/u);
    expect(() => moveAll("FREQ=WEEKLY;BYDAY=TU,TH", "2027-02-11T23:00:00Z", "2027-02-08T23:00:00Z"))
      .toThrow(/several days/u);
  });

  it("keeps the phase of a biweekly series", () => {
    expect(listStarts(moveAll(
      "FREQ=WEEKLY;INTERVAL=2;BYDAY=TH;COUNT=3",
      "2027-02-18T23:00:00Z",
      "2027-02-23T23:00:00Z",
    ))).toEqual([
      "2027-02-09T23:00:00.000Z",
      "2027-02-23T23:00:00.000Z",
      "2027-03-09T23:00:00.000Z",
    ]);
  });

  it("moves the first Thursday of a month to its first Tuesday", () => {
    const ics = moveAll("FREQ=MONTHLY;BYDAY=1TH;COUNT=3", "2027-03-04T23:00:00Z", "2027-03-02T23:00:00Z");

    expect(ics).toContain("BYDAY=1TU");
    expect(listStarts(ics)).toEqual([
      "2027-02-02T23:00:00.000Z",
      "2027-03-02T23:00:00.000Z",
      "2027-04-06T22:00:00.000Z",
    ]);
  });

  it("moves the day of a monthly and a yearly series", () => {
    expect(listStarts(moveAll(
      "FREQ=MONTHLY;BYMONTHDAY=4;COUNT=2",
      "2027-02-04T23:00:00Z",
      "2027-02-09T23:00:00Z",
    ))).toEqual(["2027-02-09T23:00:00.000Z", "2027-03-09T23:00:00.000Z"]);
    expect(listStarts(moveAll(
      "FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=4;COUNT=2",
      "2027-02-04T23:00:00Z",
      "2027-03-09T23:00:00Z",
    ), "2029-01-01T00:00:00Z")).toEqual(["2027-03-09T23:00:00.000Z", "2028-03-09T23:00:00.000Z"]);
  });

  it("refuses month days that some months do not have", () => {
    expect(() => moveAll("FREQ=MONTHLY", "2027-03-04T23:00:00Z", "2027-03-31T22:00:00Z")).toThrow(/29th/u);
  });

  it("follows a time change through BYHOUR and refuses several times of day", () => {
    expect(moveAll(
      "FREQ=DAILY;BYHOUR=18;BYMINUTE=0;COUNT=2",
      "2027-02-04T23:00:00Z",
      "2027-02-04T21:30:00Z",
    )).toMatch(/BYHOUR=16;BYMINUTE=30|BYMINUTE=30;BYHOUR=16/u);
    expect(() => moveAll("FREQ=DAILY;BYHOUR=9,18", "2027-02-04T23:00:00Z", "2027-02-04T21:30:00Z"))
      .toThrow(/several times of day/u);
  });

  it("refuses to shift a weekday pattern that cannot move", () => {
    expect(() => moveAll("FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR", "2027-02-04T23:00:00Z", "2027-02-06T23:00:00Z"))
      .toThrow(/day cannot be moved/u);
  });
});

describe("updating the whole series", () => {
  it("applies a new duration to every occurrence but the ones changed by hand", () => {
    const { ics } = update(
      buildIcs(
        buildThursdayMaster("FREQ=WEEKLY;COUNT=3"),
        buildOverride("20270211T180000", "20270211T180000", "20270211T183000"),
      ),
      { occurrenceStart: "2027-02-18T23:00:00Z", scope: "all" },
      { endTime: "2027-02-19T01:00:00Z" },
    );

    expect(listOccurrences(ics).map(({ end }) => end)).toEqual([
      "2027-02-05T01:00:00.000Z",
      "2027-02-11T23:30:00.000Z",
      "2027-02-19T01:00:00.000Z",
    ]);
  });

  it("renames occurrences that still had the series title", () => {
    const { ics } = update(
      buildIcs(
        buildThursdayMaster("FREQ=WEEKLY;COUNT=3"),
        buildOverride("20270211T180000", "20270212T180000", "20270212T190000"),
        buildOverride("20270218T180000", "20270218T180000", "20270218T190000", "Special"),
      ),
      { occurrenceStart: null, scope: "all" },
      { title: "Bouldering" },
    );

    expect(listOccurrences(ics).map(({ title }) => title)).toEqual(["Bouldering", "Bouldering", "Special"]);
  });

  it("moves a series to another timezone and defines it", () => {
    const { ics } = update(
      buildIcs(buildThursdayMaster("FREQ=WEEKLY;BYDAY=TH;COUNT=2", [
        "EXDATE;TZID=America/Toronto:20270211T180000",
      ])),
      { occurrenceStart: "2027-02-04T23:00:00Z", scope: "all" },
      { startTimeZone: "Asia/Tokyo" },
    );

    expect(ics).toContain("DTSTART;TZID=Asia/Tokyo:20270205T080000");
    expect(ics).toContain("EXDATE;TZID=Asia/Tokyo:20270212T080000");
    expect(ics).toContain("BYDAY=FR");
    expect(ics).toContain("TZID:Asia/Tokyo");
    expect(listStarts(ics)).toEqual(["2027-02-04T23:00:00.000Z"]);
  });

  it("reads a floating series in the calendar timezone", () => {
    const { ics } = update(
      buildIcs(buildEvent([
        "DTSTART:20270204T180000",
        "DTEND:20270204T190000",
        "RRULE:FREQ=WEEKLY;UNTIL=20270218T180000",
        "SUMMARY:Floating",
      ])),
      { calendarTimeZone: TORONTO, occurrenceStart: "2027-02-11T23:00:00Z", scope: "all" },
      { startTime: "2027-02-12T22:00:00Z" },
    );

    expect(ics).toContain("DTSTART:20270205T170000");
    expect(ics).toContain("UNTIL=20270219T170000");
  });
});

describe("updating one occurrence", () => {
  it("adds an exception that keeps the alarm and leaves the rest alone", () => {
    const original = buildIcs(buildThursdayMaster("FREQ=WEEKLY;COUNT=3"));
    const { ics, selected } = update(
      original,
      { occurrenceStart: "2027-02-11T23:00:00Z", scope: "this" },
      { startTime: "2027-02-09T23:00:00Z", title: "Early" },
    );

    expect(listOccurrences(ics).map(({ start, title }) => [start, title])).toEqual([
      ["2027-02-04T23:00:00.000Z", "Climbing"],
      ["2027-02-09T23:00:00.000Z", "Early"],
      ["2027-02-18T23:00:00.000Z", "Climbing"],
    ]);
    expect(ics).toContain("RECURRENCE-ID;TZID=America/Toronto:20270211T180000");
    expect(ics.match(/BEGIN:VALARM/gu)).toHaveLength(2);
    expect(selected).toEqual({ slot: new Date("2027-02-11T23:00:00Z"), uid: UID });
  });

  it("edits an exception that already exists", () => {
    const { ics } = update(
      buildIcs(
        buildThursdayMaster("FREQ=WEEKLY;COUNT=2"),
        buildOverride("20270211T180000", "20270212T100000", "20270212T113000", "Moved"),
      ),
      { occurrenceStart: "2027-02-11T23:00:00Z", scope: "this" },
      { startTime: "2027-02-13T15:00:00Z" },
    );

    expect(listOccurrences(ics)[1]).toEqual({
      end: "2027-02-13T16:30:00.000Z",
      start: "2027-02-13T15:00:00.000Z",
      title: "Moved",
    });
    expect(ics.match(/RECURRENCE-ID/gu)).toHaveLength(1);
  });

  it("refuses an occurrence that is no longer there", () => {
    expect(() => update(
      buildIcs(buildThursdayMaster("FREQ=WEEKLY", ["EXDATE;TZID=America/Toronto:20270211T180000"])),
      { occurrenceStart: "2027-02-11T23:00:00Z", scope: "this" },
      { title: "Gone" },
    )).toThrow(/no longer on the calendar/u);
  });
});

describe("deleting occurrences", () => {
  const original = buildIcs(
    buildThursdayMaster("FREQ=WEEKLY;COUNT=4"),
    buildOverride("20270218T180000", "20270219T180000", "20270219T190000", "Moved"),
  );

  it("removes one occurrence, exception included", () => {
    const ics = removeAndRead(original, { occurrenceStart: "2027-02-18T23:00:00Z", scope: "this" });

    expect(listStarts(ics)).toEqual([
      "2027-02-04T23:00:00.000Z",
      "2027-02-11T23:00:00.000Z",
      "2027-02-25T23:00:00.000Z",
    ]);
  });

  it("ends the series before the chosen occurrence", () => {
    const ics = removeAndRead(original, {
      occurrenceStart: "2027-02-18T23:00:00Z",
      scope: "this_and_following",
    });

    expect(listStarts(ics)).toEqual(["2027-02-04T23:00:00.000Z", "2027-02-11T23:00:00.000Z"]);
  });

  it("deletes the object when nothing would be left", () => {
    expect(remove(original, { occurrenceStart: "2027-02-04T23:00:00Z", scope: "this_and_following" }))
      .toEqual({ kind: "delete" });
    expect(remove(original, { occurrenceStart: null, scope: "all" })).toEqual({ kind: "delete" });
    expect(remove(
      buildIcs(buildThursdayMaster("FREQ=WEEKLY;COUNT=1")),
      { occurrenceStart: "2027-02-04T23:00:00Z", scope: "this" },
    )).toEqual({ kind: "delete" });
  });
});
