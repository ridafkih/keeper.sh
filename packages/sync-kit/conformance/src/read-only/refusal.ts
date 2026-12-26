type ReadOnlyFamily = "google" | "microsoft" | "caldav";

type ReadOnlyRefusalReason =
  | "originNotUsable"
  | "urlNotUsable"
  | "otherOrigin"
  | "methodsDisagree"
  | "methodNotAllowed"
  | "methodOverride"
  | "bodyOnGet"
  | "redirected";

class ReadOnlyTransportRefusal extends Error {
  readonly family: ReadOnlyFamily;
  readonly reason: ReadOnlyRefusalReason;

  constructor(family: ReadOnlyFamily, reason: ReadOnlyRefusalReason) {
    super(`the read-only ${family} transport refused a request: ${reason}`);
    this.name = "ReadOnlyTransportRefusal";
    this.family = family;
    this.reason = reason;
  }
}

export { ReadOnlyTransportRefusal };
export type { ReadOnlyFamily, ReadOnlyRefusalReason };
