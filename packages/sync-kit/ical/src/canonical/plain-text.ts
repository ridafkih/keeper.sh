import type { IcsLimits } from "../options";

const doubleEncodedEntity = /&amp;(amp|lt|gt|quot|nbsp|#\d+);/gu;

const decodedOnce = (text: string): string => text.replaceAll(doubleEncodedEntity, "&$1;");

const escapedMarkup = (tag: string): string =>
  tag.replaceAll("<", "&lt;").replaceAll(">", "&gt;");

interface MarkupTag {
  readonly start: number;
  readonly text: string;
}

const markupTagsOf = function* markupTagsOf(text: string): Generator<MarkupTag> {
  const scan = { start: text.indexOf("<") };
  while (scan.start !== -1) {
    const end = text.indexOf(">", scan.start);
    if (end === -1) {
      return;
    }
    yield { start: scan.start, text: text.slice(scan.start, end + 1) };
    scan.start = text.indexOf("<", end);
  }
};

const withoutMarkup = (text: string, maxDepth: number): string => {
  const parts: string[] = [];
  const scan = { depth: 0, lastIndex: 0 };
  for (const tag of markupTagsOf(text)) {
    parts.push(text.slice(scan.lastIndex, tag.start));
    scan.lastIndex = tag.start + tag.text.length;
    const isClosingTag = tag.text.startsWith("</");
    if (isClosingTag && scan.depth > 0) {
      scan.depth -= 1;
      continue;
    }
    if (!isClosingTag && scan.depth < maxDepth) {
      scan.depth += 1;
      continue;
    }
    parts.push(escapedMarkup(tag.text));
  }
  parts.push(text.slice(scan.lastIndex));
  return parts.join("");
};

const toPlainTextDescription = (description: string, limits: IcsLimits): string =>
  decodedOnce(withoutMarkup(description, limits.maxDescriptionDepth));

export { toPlainTextDescription };
