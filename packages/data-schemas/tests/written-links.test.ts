import { describe, expect, it } from "vitest";
import {
  decodeLinkEntities,
  readWrittenUrl,
  readWrittenUrls,
  trimSurroundingProse,
} from "../src/meeting-links";

const ZOOM_LINK = "https://acme.zoom.us/j/98765432100?pwd=QWxhZGRpbjpvcGVu";

const hrefs = (text: string): string[] => readWrittenUrls(text).map((url) => url.href);

describe("trimSurroundingProse", () => {
  it.each([
    ["https://example.com/a.", "https://example.com/a"],
    ["https://example.com/a),", "https://example.com/a"],
    ["https://example.com/a]!?", "https://example.com/a"],
    ["https://en.wikipedia.org/wiki/Foo_(bar)", "https://en.wikipedia.org/wiki/Foo_(bar)"],
    ["https://en.wikipedia.org/wiki/Foo_(bar)).", "https://en.wikipedia.org/wiki/Foo_(bar)"],
  ])("trims %s to %s", (raw, trimmed) => {
    expect(trimSurroundingProse(raw)).toBe(trimmed);
  });

  it("reads a long run of punctuation in time that grows with its length", () => {
    const hostile = `https://zoom.us/j/1${"!".repeat(200_000)}x${")".repeat(200_000)}`;
    const started = performance.now();

    expect(trimSurroundingProse(hostile)).toBe(`https://zoom.us/j/1${"!".repeat(200_000)}x`);
    expect(performance.now() - started).toBeLessThan(2000);
  });
});

describe("readWrittenUrls", () => {
  it("reads links in the order they were written", () => {
    expect(hrefs(`Docs: https://example.com/doc\nJoin: ${ZOOM_LINK}`))
      .toEqual(["https://example.com/doc", ZOOM_LINK]);
  });

  it.each([
    `Join (${ZOOM_LINK}).`,
    `Join <${ZOOM_LINK}>`,
    `<a href="${ZOOM_LINK}">Join</a>`,
    `Join ${ZOOM_LINK}, then mute.`,
  ])("lifts the link out of the prose and markup around it: %s", (text) => {
    expect(hrefs(text)).toEqual([ZOOM_LINK]);
  });

  it("decodes an ampersand escaped by markup", () => {
    expect(decodeLinkEntities("https://zoom.us/j/1?pwd=a&amp;from=addon"))
      .toBe("https://zoom.us/j/1?pwd=a&from=addon");
    expect(hrefs('<a href="https://zoom.us/j/1?pwd=a&amp;from=addon">Join</a>'))
      .toEqual(["https://zoom.us/j/1?pwd=a&from=addon"]);
  });

  it("follows a Safe Links redirect to the link it wraps", () => {
    const wrapped = `https://nam02.safelinks.protection.outlook.com/?url=${encodeURIComponent(ZOOM_LINK)}&data=05%7C02&reserved=0`;

    expect(hrefs(`Join Zoom Meeting\r\n${wrapped}\r\n`)).toEqual([ZOOM_LINK]);
  });

  it("keeps a Safe Links redirect that wraps nothing readable", () => {
    const wrapped = "https://nam02.safelinks.protection.outlook.com/?url=mailto%3Ajane%40example.com";

    expect(readWrittenUrl(wrapped)?.hostname).toBe("nam02.safelinks.protection.outlook.com");
  });

  it.each(["mailto:jane@example.com", "ftp://zoom.us/j/1", "not a url"])(
    "reads nothing from %s",
    (text) => {
      expect(readWrittenUrl(text)).toBeNull();
      expect(hrefs(text)).toEqual([]);
    },
  );
});
