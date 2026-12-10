import { findForbiddenAttributes } from "@keeper.sh/otelemetry/testing";
import type { EmittedAttribute } from "@keeper.sh/otelemetry/testing";

/*
 * Every value a test plants in user content. Any of them inside an emitted
 * attribute is a leak, as is any attribute named for a kind of user content.
 */
const PRIVATE_CANARIES = [
  "Quarterly review with Dana",
  "Board room 4, 100 Main St",
  "Agenda: confidential numbers",
  "dana@example.com",
  "https://meet.example.com/abc-defg-hij",
  "Dana's Work Calendar",
  "provider-event-id-7f3a",
  "raw-ical-uid-1@example.com",
  "raw-ical-uid-2@example.com",
] as const;

const FORBIDDEN_KEY_FRAGMENTS = [
  "title",
  "summary",
  "attendee",
  "attendees",
  "email",
  "name",
  "url",
] as const;

const findLeaks = (attributes: EmittedAttribute[]): string[] =>
  findForbiddenAttributes(attributes, {
    forbiddenKeyFragments: FORBIDDEN_KEY_FRAGMENTS,
    forbiddenValues: PRIVATE_CANARIES,
  });

export { findLeaks };
