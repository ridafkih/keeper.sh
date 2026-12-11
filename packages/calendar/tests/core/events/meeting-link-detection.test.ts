import { describe, expect, it } from "vitest";
import {
  detectMeetingLink,
  isMeetingLink,
  mentionsLink,
} from "../../../src/core/events/meeting-link-detection";

const ZOOM_LINK = "https://acme.zoom.us/j/98765432100?pwd=QWxhZGRpbjpvcGVu";
const TEAMS_LINK = "https://teams.microsoft.com/l/meetup-join/19%3ameeting_abc%40thread.v2/0?context=%7b%22Tid%22%3a%22t%22%7d";

describe("isMeetingLink", () => {
  it.each([
    "https://meet.google.com/abc-defg-hij",
    "https://zoom.us/j/98765432100",
    "https://acme.zoom.us/my/jane",
    "https://www.zoomgov.com/j/1600000000",
    TEAMS_LINK,
    "https://teams.microsoft.com/meet/2812345678901?p=AbCdEf",
    "https://teams.live.com/meet/9312345678901",
    "https://gov.teams.microsoft.us/l/meetup-join/19%3ameeting_abc%40thread.v2/0",
    "https://acme.webex.com/meet/jane",
    "https://acme.webex.com/acme/j.php?MTID=m0123456789abcdef",
    "https://meet.jit.si/TeamStandup",
    "https://whereby.com/acme-standup",
  ])("recognises %s", (link) => {
    expect(isMeetingLink(link)).toBe(true);
  });

  it.each([
    "https://meet.google.com/",
    "https://zoom.us/pricing",
    "https://support.zoom.us/hc/en-us",
    "https://teams.microsoft.com/l/channel/19%3aabc%40thread.tacv2/General",
    "https://evil.example.com/zoom.us/j/123",
    "https://zoom.us.evil.example.com/j/123",
    "https://example.com/meet",
    "tel:+15875550100",
    "not a url",
  ])("does not take %s for a meeting", (link) => {
    expect(isMeetingLink(link)).toBe(false);
  });
});

describe("detectMeetingLink", () => {
  it("finds a meeting link among other links", () => {
    expect(detectMeetingLink(`Docs: https://example.com/doc\nJoin: ${ZOOM_LINK}`)).toBe(ZOOM_LINK);
  });

  it("reads the texts in the order given", () => {
    expect(detectMeetingLink(ZOOM_LINK, `Backup ${TEAMS_LINK}`)).toBe(ZOOM_LINK);
    expect(detectMeetingLink(globalThis.undefined, null, `Backup ${TEAMS_LINK}`)).toBe(TEAMS_LINK);
  });

  it.each([
    [`Join (${ZOOM_LINK}).`, ZOOM_LINK],
    [`Join <${ZOOM_LINK}>`, ZOOM_LINK],
    [`<a href="${ZOOM_LINK}">Join</a>`, ZOOM_LINK],
    [`<a href="${ZOOM_LINK}&amp;omn=1">Join</a>`, `${ZOOM_LINK}&omn=1`],
    [`Join ${ZOOM_LINK}, then mute.`, ZOOM_LINK],
  ])("lifts the link out of the prose and markup around it: %s", (text, link) => {
    expect(detectMeetingLink(text)).toBe(link);
  });

  it("follows a Safe Links redirect to the meeting it wraps", () => {
    const wrapped = `https://nam02.safelinks.protection.outlook.com/?url=${encodeURIComponent(ZOOM_LINK)}&data=05%7C02&reserved=0`;

    expect(detectMeetingLink(`Join Zoom Meeting\r\n${wrapped}\r\n`)).toBe(ZOOM_LINK);
  });

  it.each([
    [`Notes [${ZOOM_LINK}].`, ZOOM_LINK],
    ["See https://en.wikipedia.org/wiki/Zoom_(software)). Join https://zoom.us/j/1!!!", "https://zoom.us/j/1"],
  ])("keeps a bracket the link opened and drops one it did not: %s", (text, link) => {
    expect(detectMeetingLink(text)).toBe(link);
  });

  it("reads a long run of punctuation in time that grows with its length", () => {
    const hostile = `https://zoom.us/j/1${"!".repeat(200_000)}x ${"https://zoom.us/j/2)".repeat(2)}${")".repeat(200_000)}`;
    const started = performance.now();

    expect(detectMeetingLink(hostile)).toBe(`https://zoom.us/j/1${"!".repeat(200_000)}x`);
    expect(performance.now() - started).toBeLessThan(2000);
  });

  it("finds nothing in text with no meeting link", () => {
    expect(detectMeetingLink("Forms: https://example.com/forms.", "12 Main Street")).toBeUndefined();
    expect(detectMeetingLink()).toBeUndefined();
  });
});

describe("mentionsLink", () => {
  it.each([
    `Join ${ZOOM_LINK}`,
    `<a href="${ZOOM_LINK.replaceAll("&", "&amp;")}">Join</a>`,
    `https://nam02.safelinks.protection.outlook.com/?url=${encodeURIComponent(ZOOM_LINK)}&reserved=0`,
  ])("finds the link however it was written: %s", (text) => {
    expect(mentionsLink(text, ZOOM_LINK)).toBe(true);
  });

  it("does not match a different meeting on the same host", () => {
    expect(mentionsLink("https://acme.zoom.us/j/11111111111", ZOOM_LINK)).toBe(false);
    expect(mentionsLink(globalThis.undefined, ZOOM_LINK)).toBe(false);
  });
});
