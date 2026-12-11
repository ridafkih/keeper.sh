import { describe, expect, it } from "vitest";
import { appendMeetingLink, formatMeetingLinkLine } from "../../../src/core/events/meeting-link";
import { UNKNOWN_PROVIDER_LABEL } from "../../../src/core/events/meeting-link-labels";

const MEET_LINK = "https://meet.google.com/abc-defg-hij";
const ZOOM_LINK = "https://example.zoom.us/j/123456789";
const UNKNOWN_LINK = "https://video.example.com/room/42";

describe("formatMeetingLinkLine", () => {
  it.each([
    [MEET_LINK, "Join Google Meet"],
    [ZOOM_LINK, "Join Zoom"],
    ["https://teams.microsoft.com/l/meetup-join/19%3ameeting_abc%40thread.v2/0", "Join Microsoft Teams"],
    ["https://acme.webex.com/meet/jane", "Join Webex"],
  ])("labels %s by its provider", (link, label) => {
    expect(formatMeetingLinkLine(link)).toBe(`${label}: ${link}`);
  });

  it("labels a link to no known provider as a video meeting", () => {
    expect(formatMeetingLinkLine(UNKNOWN_LINK)).toBe(`${UNKNOWN_PROVIDER_LABEL}: ${UNKNOWN_LINK}`);
  });

  it("fails loudly on a stored link that is not a URL", () => {
    expect(() => formatMeetingLinkLine("not a url")).toThrow();
  });
});

describe("appendMeetingLink", () => {
  it("appends the link line after the description", () => {
    expect(appendMeetingLink("Agenda", MEET_LINK))
      .toBe(`Agenda\n\n${formatMeetingLinkLine(MEET_LINK)}`);
  });

  it.each([globalThis.undefined, ""])("is only the link line when there is no description (%s)", (description) => {
    expect(appendMeetingLink(description, MEET_LINK)).toBe(formatMeetingLinkLine(MEET_LINK));
  });

  it.each([`Join ${MEET_LINK}`, `<a href="${MEET_LINK}">Join</a>`])(
    "leaves a description that already carries the link alone: %s",
    (description) => {
      expect(appendMeetingLink(description, MEET_LINK)).toBe(description);
    },
  );
});
