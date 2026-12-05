import { describe, expect, it } from "vitest";
import { detectCsvDelimiter, parseCsv, serializeCsv } from "../../src/utils/csv";

describe("parseCsv", () => {
  it("reads quoted fields with commas, doubled quotes and line breaks", () => {
    const text = 'Subject,Notes\r\n"Lunch, team","Say ""hi""\nthen leave"\r\n';
    expect(parseCsv(text)).toEqual([
      ["Subject", "Notes"],
      ["Lunch, team", 'Say "hi"\nthen leave'],
    ]);
  });

  it("drops a byte order mark and keeps blank rows in place", () => {
    expect(parseCsv("﻿a,b\n\n1,2")).toEqual([["a", "b"], [""], ["1", "2"]]);
  });

  it("detects semicolon and tab delimiters from the header", () => {
    expect(detectCsvDelimiter("Subject;Start Date;End Date\n")).toBe(";");
    expect(detectCsvDelimiter("Subject\tStart Date\n")).toBe("\t");
    expect(parseCsv("Subject;Start Date\nStandup;2026-08-20")).toEqual([
      ["Subject", "Start Date"],
      ["Standup", "2026-08-20"],
    ]);
  });
});

describe("serializeCsv", () => {
  it("quotes only the fields that need it and reads back unchanged", () => {
    const rows = [["Subject", "Notes"], ["Lunch, team", 'Say "hi"'], ["Plain", ""]];
    const text = serializeCsv(rows);
    expect(text).toBe('Subject,Notes\r\n"Lunch, team","Say ""hi"""\r\nPlain,\r\n');
    expect(parseCsv(text)).toEqual(rows);
  });
});
