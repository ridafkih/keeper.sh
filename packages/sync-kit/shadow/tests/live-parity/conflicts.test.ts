import { conflictCauses, sourceIdentityKey } from "@keeper.sh/sync-reconcile";
import { describe, expect, test } from "vitest";
import { defaultShadowLimits, renderCatalog } from "../../src/index";
import { catalogOfPlan, cataloged, runShadow, steadyInput } from "../support/scenario";
import { planWith } from "../support/plans";
import {
  destinationSnapshot,
  mirrorRow,
  ownMirrorEvent,
  slotIdentity,
  sourceCalendarA,
  storedSourceEvent,
  syncInput,
} from "../support/fixtures";

const identity = slotIdentity("evt-one", "2026-03-10T09:00:00.000Z", "2026-03-10T10:00:00.000Z");
const stranger = slotIdentity("evt-two", "2026-03-10T09:00:00.000Z", "2026-03-10T10:00:00.000Z");

const editedAtTheDestination = () =>
  cataloged(
    runShadow(
      syncInput({
        storedSourceEvents: [storedSourceEvent({ identity })],
        mirrors: [mirrorRow({ identity })],
        destinationListing: destinationSnapshot({
          events: [
            ownMirrorEvent({ id: "mirror-evt-one", uid: "evt-one", fingerprint: "edited" }),
          ],
        }),
      }),
    ),
  );

describe("a deliberate refusal to overwrite is visible", () => {
  test("SHADOW-I52: a copy edited at the destination is catalogued with its cause", () => {
    expect(editedAtTheDestination().conflicts).toEqual([
      {
        cause: "mirrorContentChanged",
        identityKey: sourceIdentityKey(identity),
        mirrorId: { kind: "remoteEventId", value: "mirror-evt-one" },
        sourceCalendar: sourceCalendarA,
      },
    ]);
  });

  test("SHADOW-I52: rendered conflicts are totals by cause, distinct from a steady run", () => {
    const edited = renderCatalog(editedAtTheDestination(), defaultShadowLimits);
    const steady = renderCatalog(runShadow(steadyInput()), defaultShadowLimits);

    expect(edited["shadow.conflicts.total"]).toBe(1);
    expect(edited["shadow.conflicts.cause.mirrorContentChanged"]).toBe(1);
    expect(steady["shadow.conflicts.total"]).toBe(0);
    for (const cause of conflictCauses) {
      expect(steady[`shadow.conflicts.cause.${cause}`]).toBe(0);
    }
  });

  test("SHADOW-I52: a conflict no mapping explains is refused, not invented", () => {
    const catalog = catalogOfPlan(
      [identity],
      planWith({
        conflicts: [
          {
            identity: stranger,
            cause: "mirrorContentChanged",
            expected: { kind: "absent" },
            observed: { kind: "absent" },
          } as never,
        ],
      }),
    );

    expect(catalog.kind).toBe("shadowRefused");
  });
});
