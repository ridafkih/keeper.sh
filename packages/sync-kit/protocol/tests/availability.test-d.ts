import { describe, expectTypeOf, test } from "vitest";
import type { Availability, EditableContent } from "../src/index";

declare const acceptAvailability: (availability: Availability) => void;

describe("event content carries the availability it was stored with", () => {
  test("out of office and working elsewhere are distinct from busy and free", () => {
    expectTypeOf<Availability>().toEqualTypeOf<"busy" | "free" | "oof" | "workingElsewhere">();
    expectTypeOf<EditableContent["availability"]>().toEqualTypeOf<Availability>();
  });

  test("a provider spelling outside the four is refused", () => {
    // @ts-expect-error a tentative event is read as busy before it becomes content
    acceptAvailability("tentative");
  });
});
