import type { EventUid } from "@keeper.sh/sync-protocol";
import { describe, expectTypeOf, test } from "vitest";
import type { DestinationSyncInput, MirrorRow } from "../../src/index";

describe("the uid of a mirrored copy", () => {
  test("SHADOW-I50: a mirror row cannot leave out the uid of its copy", () => {
    expectTypeOf<MirrorRow>().toHaveProperty("destinationUid").toEqualTypeOf<EventUid>();
    expectTypeOf<Omit<MirrorRow, "destinationUid">>().not.toExtend<
      DestinationSyncInput["mirrors"][number]
    >();
  });
});
