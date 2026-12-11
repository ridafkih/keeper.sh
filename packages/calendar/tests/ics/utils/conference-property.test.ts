import { describe, expect, it } from "vitest";
import {
  exposeWebConferences,
  restoreConferenceProperties,
} from "../../../src/ics/utils/conference-property";

describe("the CONFERENCE property across the parser", () => {
  it.each([
    "CONFERENCE;VALUE=URI;FEATURE=VIDEO:https://meet.example.com/room",
    "conference:https://meet.example.com/room",
  ])("exposes a web conference and restores it unchanged: %s", (line) => {
    const exposed = exposeWebConferences(`BEGIN:VEVENT\r\n${line}\r\nEND:VEVENT`);

    expect(exposed).toContain("X-KEEPER-CONFERENCE");
    expect(restoreConferenceProperties(exposed).toUpperCase())
      .toBe(`BEGIN:VEVENT\r\n${line}\r\nEND:VEVENT`.toUpperCase());
  });

  it.each([
    "CONFERENCE;VALUE=URI;FEATURE=PHONE:tel:+15875550100",
    "CONFERENCE;VALUE=URI:sip:room@example.com",
    "DESCRIPTION:CONFERENCE:https://meet.example.com/room",
    "X-CONFERENCE:https://meet.example.com/room",
  ])("leaves alone what is not a web conference property: %s", (line) => {
    const ics = `BEGIN:VEVENT\r\n${line}\r\nEND:VEVENT`;

    expect(exposeWebConferences(ics)).toBe(ics);
  });
});
