const HTML_ENTITIES: Record<string, string> = {
  "&amp;": "&",
  "&gt;": ">",
  "&lt;": "<",
  "&nbsp;": " ",
  "&quot;": "\"",
};

const readBodyText = (content: string): string => content
  .split("<")
  .map((part) => part.slice(part.indexOf(">") + 1))
  .join(" ")
  .replaceAll(/&(?:amp|gt|lt|nbsp|quot);/gu, (entity) => HTML_ENTITIES[entity] ?? entity)
  .split(/\s+/u)
  .filter(Boolean)
  .join(" ");

const isSameBodyText = (first: string, second: string): boolean =>
  readBodyText(first) === readBodyText(second);

export { isSameBodyText };
