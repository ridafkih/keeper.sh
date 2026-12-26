import type { DryRunClock } from "./clock";
import type { DryRunLimits } from "./limits";

const OFF_SWITCH_KEY = "sync-dry-run:off";

type SwitchReading = "on" | "switched_off" | "switch_unreadable";

interface SwitchStore {
  readonly get: (key: string) => Promise<string | null>;
}

const readValue = async (store: SwitchStore): Promise<SwitchReading> => {
  try {
    const value = await store.get(OFF_SWITCH_KEY);
    if (value === null) {
      return "on";
    }
    return "switched_off";
  } catch {
    return "switch_unreadable";
  }
};

const readSwitch = async (
  store: SwitchStore,
  clock: DryRunClock,
  limits: DryRunLimits,
): Promise<SwitchReading> => {
  const timeout = Promise.withResolvers<SwitchReading>();
  const cancelTimeout = clock.after(
    limits.switchTimeoutMs,
    () => timeout.resolve("switch_unreadable"),
  );
  const reading = await Promise.race([readValue(store), timeout.promise]);
  cancelTimeout();
  return reading;
};

export { OFF_SWITCH_KEY, readSwitch };
export type { SwitchReading, SwitchStore };
