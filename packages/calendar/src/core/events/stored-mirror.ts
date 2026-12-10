import type { EventAvailability, StoredMirrorState } from "../types";
import { hashEditableEventContentSnapshot } from "./content-hash";
import type { PushEchoObservation } from "./push-echo";

interface StoredMirrorColumns {
  remoteAvailability: EventAvailability | null;
  remoteContentHash: string | null;
  remoteEndTime: Date | null;
  remoteStartTime: Date | null;
}

const describeStoredMirrorTimes = (
  echo: PushEchoObservation,
  availability: EventAvailability | undefined,
): StoredMirrorState => ({
  ...(availability && { availability }),
  endTime: echo.endTime,
  startTime: echo.startTime,
});

const describeStoredMirror = (
  echo: PushEchoObservation,
  availability: EventAvailability | undefined,
): StoredMirrorState => ({
  ...describeStoredMirrorTimes(echo, availability),
  contentHash: hashEditableEventContentSnapshot(echo.content),
});

const toStoredMirrorColumns = (stored: StoredMirrorState | undefined): StoredMirrorColumns => ({
  remoteAvailability: stored?.availability ?? null,
  remoteContentHash: stored?.contentHash ?? null,
  remoteEndTime: stored?.endTime ?? null,
  remoteStartTime: stored?.startTime ?? null,
});

export { describeStoredMirror, describeStoredMirrorTimes, toStoredMirrorColumns };
export type { StoredMirrorColumns };
