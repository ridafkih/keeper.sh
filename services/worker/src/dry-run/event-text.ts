import type { MaterializedSyncableEvent } from "@keeper.sh/calendar";

const TEXT_PER_STEP = 500_000;

const lengthOf = (texts: readonly (string | null | undefined)[]): number =>
  texts.reduce((total, text) => total + (text?.length ?? 0), 0);

const textOfEvent = (event: MaterializedSyncableEvent | null | undefined): number =>
  lengthOf([event?.summary, event?.description, event?.location, event?.meetingLink]);

export { TEXT_PER_STEP, lengthOf, textOfEvent };
