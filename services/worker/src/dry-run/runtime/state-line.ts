import type { LogFields } from "../contract";
import type { UnusableSettingsReason } from "../settings";
import type { TripReason } from "./breaker";
import type { SwitchReading } from "./off-switch";

type OffReason =
  | "engine_unavailable"
  | "shutdown"
  | UnusableSettingsReason
  | Exclude<SwitchReading, "on">;

interface StateLine {
  readonly reason: OffReason | TripReason | "started";
  readonly state: "off" | "on" | "tripped";
}

const LOG_SCHEMA = 1;

const describeState = ({ reason, state }: StateLine): LogFields => ({
  "operation.name": "sync-dry-run.state",
  "operation.type": "internal",
  "dry_run.schema": LOG_SCHEMA,
  "dry_run.state": state,
  "dry_run.reason": reason,
});

export { describeState };
export type { StateLine };
