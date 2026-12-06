import { isKnownTimeZone } from "@/utils/zoned-time";

export type IcsFindingSeverity = "error" | "warning";

export interface IcsFinding {
  severity: IcsFindingSeverity;
  line: number | null;
  message: string;
}

export interface IcsValidationReport {
  findings: IcsFinding[];
  eventCount: number;
  errorCount: number;
  warningCount: number;
}

interface LogicalLine {
  text: string;
  line: number;
}

interface Property {
  name: string;
  parameters: Map<string, string>;
  value: string;
  line: number;
}

interface Component {
  name: string;
  line: number;
  properties: Property[];
  children: Component[];
}

const MAX_LINE_OCTETS = 75;
const PROPERTY_NAME = /^[A-Za-z0-9-]+$/;
const DATE_VALUE = /^\d{8}$/;
const DATE_TIME_VALUE = /^\d{8}T\d{6}Z?$/;
const DATE_PROPERTIES = new Set(["DTSTART", "DTEND", "DTSTAMP", "RECURRENCE-ID", "CREATED", "LAST-MODIFIED"]);
const UTC_ONLY_PROPERTIES = new Set(["DTSTAMP", "CREATED", "LAST-MODIFIED"]);
const SINGLE_EVENT_PROPERTIES = [
  "UID",
  "DTSTAMP",
  "DTSTART",
  "DTEND",
  "DURATION",
  "SUMMARY",
  "DESCRIPTION",
  "LOCATION",
  "STATUS",
  "CLASS",
  "ORGANIZER",
  "RECURRENCE-ID",
  "SEQUENCE",
  "TRANSP",
];
const RRULE_FREQUENCIES = new Set(["SECONDLY", "MINUTELY", "HOURLY", "DAILY", "WEEKLY", "MONTHLY", "YEARLY"]);
const EVENT_STATUSES = new Set(["TENTATIVE", "CONFIRMED", "CANCELLED"]);

function utf8Length(text: string): number {
  return new TextEncoder().encode(text).length;
}

function splitLogicalLines(text: string): { lines: LogicalLine[]; longLines: number[]; bareLineFeeds: boolean } {
  const physical = text.split(/\r\n|\n|\r/);
  const bareLineFeeds = /(^|[^\r])\n/.test(text);
  const lines: LogicalLine[] = [];
  const longLines: number[] = [];

  physical.forEach((rawLine, index) => {
    const lineNumber = index + 1;
    if (utf8Length(rawLine) > MAX_LINE_OCTETS) longLines.push(lineNumber);

    const previous = lines[lines.length - 1];
    if ((rawLine.startsWith(" ") || rawLine.startsWith("\t")) && previous) {
      previous.text += rawLine.slice(1);
      return;
    }

    if (rawLine.trim() === "") return;
    lines.push({ text: rawLine, line: lineNumber });
  });

  return { lines, longLines, bareLineFeeds };
}

function splitUnquoted(text: string, separator: string): string[] {
  const parts: string[] = [];
  let current = "";
  let quoted = false;

  for (const character of text) {
    if (character === '"') quoted = !quoted;
    if (character === separator && !quoted) {
      parts.push(current);
      current = "";
      continue;
    }
    current += character;
  }

  parts.push(current);
  return parts;
}

function parseProperty({ text, line }: LogicalLine): Property | null {
  let quoted = false;
  let colon = -1;

  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === '"') quoted = !quoted;
    if (text[index] === ":" && !quoted) {
      colon = index;
      break;
    }
  }

  if (colon === -1) return null;

  const [name, ...parameterParts] = splitUnquoted(text.slice(0, colon), ";");
  const parameters = new Map<string, string>();

  for (const part of parameterParts) {
    const separator = part.indexOf("=");
    if (separator === -1) continue;
    parameters.set(part.slice(0, separator).toUpperCase(), part.slice(separator + 1).replace(/"/g, ""));
  }

  return { name: name.toUpperCase(), parameters, value: text.slice(colon + 1), line };
}

class FindingList {
  readonly findings: IcsFinding[] = [];

  error(line: number | null, message: string) {
    this.findings.push({ severity: "error", line, message });
  }

  warning(line: number | null, message: string) {
    this.findings.push({ severity: "warning", line, message });
  }
}

function buildTree(lines: LogicalLine[], findings: FindingList): Component[] {
  const roots: Component[] = [];
  const stack: Component[] = [];

  for (const logicalLine of lines) {
    const property = parseProperty(logicalLine);

    if (!property) {
      findings.error(logicalLine.line, `This line has no colon, so it is not a property: "${logicalLine.text.slice(0, 60)}"`);
      continue;
    }

    if (!PROPERTY_NAME.test(property.name)) {
      findings.error(property.line, `"${property.name}" is not a valid property name.`);
      continue;
    }

    if (property.name === "BEGIN") {
      const component: Component = { name: property.value.toUpperCase(), line: property.line, properties: [], children: [] };
      const parent = stack[stack.length - 1];
      if (parent) parent.children.push(component);
      else roots.push(component);
      stack.push(component);
      continue;
    }

    if (property.name === "END") {
      const closing = property.value.toUpperCase();
      const open = stack[stack.length - 1];

      if (!open) {
        findings.error(property.line, `END:${closing} has no BEGIN:${closing} before it.`);
        continue;
      }

      if (open.name !== closing) {
        findings.error(property.line, `END:${closing} closes BEGIN:${open.name} from line ${open.line}.`);
      }

      stack.pop();
      continue;
    }

    const current = stack[stack.length - 1];
    if (!current) {
      findings.error(property.line, `${property.name} sits outside BEGIN:VCALENDAR and END:VCALENDAR.`);
      continue;
    }

    current.properties.push(property);
  }

  for (const open of stack) {
    findings.error(open.line, `BEGIN:${open.name} is never closed with END:${open.name}.`);
  }

  return roots;
}

function propertiesNamed(component: Component, name: string): Property[] {
  return component.properties.filter((property) => property.name === name);
}

function firstProperty(component: Component, name: string): Property | undefined {
  return component.properties.find((property) => property.name === name);
}

function isDateOnly(property: Property): boolean {
  return property.parameters.get("VALUE")?.toUpperCase() === "DATE" || DATE_VALUE.test(property.value);
}

function checkDateValue(property: Property, findings: FindingList): boolean {
  const declaredDate = property.parameters.get("VALUE")?.toUpperCase() === "DATE";

  if (declaredDate && !DATE_VALUE.test(property.value)) {
    findings.error(property.line, `${property.name} says VALUE=DATE, so it has to be written as YYYYMMDD, not "${property.value}".`);
    return false;
  }

  if (!DATE_VALUE.test(property.value) && !DATE_TIME_VALUE.test(property.value)) {
    findings.error(property.line, `${property.name} "${property.value}" is not a date (YYYYMMDD) or a date-time (YYYYMMDDTHHMMSS).`);
    return false;
  }

  if (DATE_VALUE.test(property.value) && !declaredDate && property.name !== "DTSTAMP") {
    findings.warning(property.line, `${property.name} holds a date without VALUE=DATE. Some calendar apps read it wrongly or reject it.`);
  }

  if (UTC_ONLY_PROPERTIES.has(property.name) && !property.value.endsWith("Z")) {
    findings.error(property.line, `${property.name} has to be a UTC date-time ending in Z.`);
    return false;
  }

  if (property.value.endsWith("Z") && property.parameters.has("TZID")) {
    findings.error(property.line, `${property.name} names a TZID and also ends in Z, which marks UTC. Use one or the other.`);
    return false;
  }

  return true;
}

function sameKind(start: Property, end: Property): boolean {
  return isDateOnly(start) === isDateOnly(end)
    && start.value.endsWith("Z") === end.value.endsWith("Z")
    && (start.parameters.get("TZID") ?? "") === (end.parameters.get("TZID") ?? "");
}

function checkRecurrenceRule(property: Property, findings: FindingList) {
  const parts = new Map(
    property.value.split(";").map((part) => {
      const [key, value = ""] = part.split("=");
      return [key.toUpperCase(), value.toUpperCase()] as const;
    }),
  );

  const frequency = parts.get("FREQ");
  if (!frequency) {
    findings.error(property.line, "RRULE has no FREQ, so there is nothing to repeat by.");
  } else if (!RRULE_FREQUENCIES.has(frequency)) {
    findings.error(property.line, `RRULE FREQ=${frequency} is not a frequency the format defines.`);
  }

  if (parts.has("UNTIL") && parts.has("COUNT")) {
    findings.error(property.line, "RRULE has both UNTIL and COUNT. Only one of them is allowed.");
  }
}

function checkEvent(event: Component, findings: FindingList) {
  for (const name of SINGLE_EVENT_PROPERTIES) {
    const occurrences = propertiesNamed(event, name);
    if (occurrences.length > 1) {
      findings.error(occurrences[1].line, `${name} appears more than once in the event starting on line ${event.line}.`);
    }
  }

  if (!firstProperty(event, "UID")) {
    findings.error(event.line, "This event has no UID. Calendar apps use it to tell events apart and to apply updates.");
  }

  if (!firstProperty(event, "DTSTAMP")) {
    findings.error(event.line, "This event has no DTSTAMP, which the format requires.");
  }

  const validDates = new Set<Property>();
  for (const property of event.properties) {
    if (DATE_PROPERTIES.has(property.name) && checkDateValue(property, findings)) {
      validDates.add(property);
    }
  }

  const start = firstProperty(event, "DTSTART");
  const end = firstProperty(event, "DTEND");
  const duration = firstProperty(event, "DURATION");

  if (!start) {
    findings.error(event.line, "This event has no DTSTART, so it has no time to show up at.");
  }

  if (end && duration) {
    findings.error(duration.line, "This event has both DTEND and DURATION. Only one of them is allowed.");
  }

  if (start && end && validDates.has(start) && validDates.has(end)) {
    if (isDateOnly(start) !== isDateOnly(end)) {
      findings.error(end.line, "DTSTART and DTEND have to be the same kind of value: both dates, or both date-times.");
    } else if (sameKind(start, end) && end.value <= start.value) {
      findings.error(end.line, `DTEND ${end.value} does not come after DTSTART ${start.value}.`);
    }
  }

  const status = firstProperty(event, "STATUS");
  if (status && !EVENT_STATUSES.has(status.value.toUpperCase())) {
    findings.warning(status.line, `STATUS:${status.value} is not one of TENTATIVE, CONFIRMED or CANCELLED.`);
  }

  for (const rule of propertiesNamed(event, "RRULE")) checkRecurrenceRule(rule, findings);

  for (const alarm of event.children.filter((child) => child.name === "VALARM")) {
    if (!firstProperty(alarm, "ACTION")) findings.error(alarm.line, "This alarm has no ACTION.");
    if (!firstProperty(alarm, "TRIGGER")) findings.error(alarm.line, "This alarm has no TRIGGER, so it never goes off.");
  }
}

function collectTimeZoneReferences(component: Component, references: Map<string, number>) {
  for (const property of component.properties) {
    const timeZoneId = property.parameters.get("TZID");
    if (timeZoneId && !references.has(timeZoneId)) references.set(timeZoneId, property.line);
  }
  for (const child of component.children) collectTimeZoneReferences(child, references);
}

function checkTimeZones(calendar: Component, findings: FindingList) {
  const defined = new Set(
    calendar.children
      .filter((child) => child.name === "VTIMEZONE")
      .map((child) => firstProperty(child, "TZID")?.value)
      .filter((value): value is string => Boolean(value)),
  );

  const references = new Map<string, number>();
  collectTimeZoneReferences(calendar, references);

  for (const [timeZoneId, line] of references) {
    if (defined.has(timeZoneId)) continue;

    if (isKnownTimeZone(timeZoneId)) {
      findings.warning(line, `TZID=${timeZoneId} has no VTIMEZONE block. Google, Outlook and Apple Calendar know this zone name, but the format asks for the block.`);
    } else {
      findings.error(line, `TZID=${timeZoneId} has no VTIMEZONE block and is not a standard zone name, so calendar apps have to guess the time.`);
    }
  }
}

function checkCalendar(calendar: Component, findings: FindingList): number {
  const version = firstProperty(calendar, "VERSION");
  if (!version) findings.error(calendar.line, "The calendar has no VERSION line. Add VERSION:2.0.");
  else if (version.value.trim() !== "2.0") findings.error(version.line, `VERSION is "${version.value}", but it has to be 2.0.`);

  if (!firstProperty(calendar, "PRODID")) {
    findings.error(calendar.line, "The calendar has no PRODID line naming the program that wrote it.");
  }

  const events = calendar.children.filter((child) => child.name === "VEVENT");
  for (const event of events) checkEvent(event, findings);

  const seen = new Map<string, number>();
  for (const event of events) {
    if (firstProperty(event, "RECURRENCE-ID")) continue;
    const uid = firstProperty(event, "UID");
    if (!uid) continue;
    const firstLine = seen.get(uid.value);
    if (firstLine !== undefined) {
      findings.warning(uid.line, `UID ${uid.value} is also used by the event on line ${firstLine}. Most calendar apps keep only one of them.`);
    } else {
      seen.set(uid.value, uid.line);
    }
  }

  checkTimeZones(calendar, findings);

  const hasComponents = calendar.children.some((child) => child.name !== "VTIMEZONE");
  if (!hasComponents) findings.warning(calendar.line, "The calendar holds no events, to-dos or journal entries.");

  return events.length;
}

export interface IcsValidationOptions {
  checkLineEndings: boolean;
}

export function validateIcs(text: string, options: IcsValidationOptions = { checkLineEndings: true }): IcsValidationReport {
  const findings = new FindingList();
  const { lines, longLines, bareLineFeeds } = splitLogicalLines(text);
  const roots = buildTree(lines, findings);

  const first = lines[0];
  if (!first || first.text.trim().toUpperCase() !== "BEGIN:VCALENDAR") {
    findings.error(first?.line ?? null, "The file has to start with BEGIN:VCALENDAR.");
  }

  const last = lines[lines.length - 1];
  if (last && last.text.trim().toUpperCase() !== "END:VCALENDAR") {
    findings.error(last.line, "The file has to end with END:VCALENDAR.");
  }

  const eventCount = roots
    .filter((root) => root.name === "VCALENDAR")
    .reduce((total, calendar) => total + checkCalendar(calendar, findings), 0);

  if (longLines.length > 0) {
    findings.warning(
      longLines[0],
      `${longLines.length} ${longLines.length === 1 ? "line is" : "lines are"} longer than 75 bytes. The format asks for long lines to be folded onto continuation lines that start with a space.`,
    );
  }

  if (options.checkLineEndings && bareLineFeeds) {
    findings.warning(null, "Lines end with a bare line feed instead of CRLF. Most apps accept this, but the format asks for CRLF.");
  }

  const sorted = [...findings.findings].sort((left, right) => (left.line ?? 0) - (right.line ?? 0));

  return {
    findings: sorted,
    eventCount,
    errorCount: sorted.filter((finding) => finding.severity === "error").length,
    warningCount: sorted.filter((finding) => finding.severity === "warning").length,
  };
}
