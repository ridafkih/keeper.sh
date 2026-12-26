import type { CalendarKey } from "@keeper.sh/sync-protocol";

interface SourceReadWitness {
  readonly sourceCalendarsBeforeRemoteRead: readonly CalendarKey[];
  readonly sourceCalendarsAtLocalRead: readonly CalendarKey[];
  readonly coverageNarrowedAfterRemoteRead: true;
}

interface LockedSourceReadWitness {
  readonly sourceCalendarsBeforeRemoteRead: readonly CalendarKey[];
  readonly sourceCalendarsAtLocalRead: readonly CalendarKey[];
  readonly coverageNarrowedUnderSourceLocks: true;
}

export type { LockedSourceReadWitness, SourceReadWitness };
