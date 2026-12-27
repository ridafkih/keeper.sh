const DELIMITER_CANDIDATES = [",", ";", "\t"] as const;
const BYTE_ORDER_MARK = "﻿";
const QUOTE = '"';
const NEEDS_QUOTING = /[",\r\n]/;

export type CsvDelimiter = (typeof DELIMITER_CANDIDATES)[number];

function firstLine(text: string): string {
  const end = text.search(/\r\n|\n|\r/);
  return end === -1 ? text : text.slice(0, end);
}

function countOutsideQuotes(line: string, delimiter: string): number {
  let count = 0;
  let quoted = false;

  for (const character of line) {
    if (character === QUOTE) quoted = !quoted;
    if (character === delimiter && !quoted) count += 1;
  }

  return count;
}

export function detectCsvDelimiter(text: string): CsvDelimiter {
  const header = firstLine(text);
  let best: CsvDelimiter = ",";
  let bestCount = 0;

  for (const candidate of DELIMITER_CANDIDATES) {
    const count = countOutsideQuotes(header, candidate);
    if (count > bestCount) {
      best = candidate;
      bestCount = count;
    }
  }

  return best;
}

export function parseCsv(text: string, delimiter: CsvDelimiter = detectCsvDelimiter(text)): string[][] {
  const source = text.startsWith(BYTE_ORDER_MARK) ? text.slice(1) : text;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let index = 0;

  const endField = () => {
    row.push(field);
    field = "";
  };

  const endRow = () => {
    endField();
    rows.push(row);
    row = [];
  };

  while (index < source.length) {
    const character = source[index];

    if (quoted) {
      if (character === QUOTE && source[index + 1] === QUOTE) {
        field += QUOTE;
        index += 2;
        continue;
      }
      if (character === QUOTE) {
        quoted = false;
        index += 1;
        continue;
      }
      field += character;
      index += 1;
      continue;
    }

    if (character === QUOTE && field === "") {
      quoted = true;
      index += 1;
      continue;
    }

    if (character === delimiter) {
      endField();
      index += 1;
      continue;
    }

    if (character === "\r" || character === "\n") {
      endRow();
      index += character === "\r" && source[index + 1] === "\n" ? 2 : 1;
      continue;
    }

    field += character;
    index += 1;
  }

  if (field !== "" || row.length > 0) endRow();

  return rows;
}

function quoteField(value: string): string {
  return NEEDS_QUOTING.test(value) ? `${QUOTE}${value.replace(/"/g, QUOTE + QUOTE)}${QUOTE}` : value;
}

export function serializeCsv(rows: string[][]): string {
  return `${rows.map((row) => row.map(quoteField).join(",")).join("\r\n")}\r\n`;
}
