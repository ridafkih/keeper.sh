const BYTES_PER_MEGABYTE = 1024 * 1024;

interface DryRunLimits {
  readonly breakerConsecutiveFailures: number;
  readonly breakerSliceMs: number;
  readonly captureLifetimeMs: number;
  readonly heldRows: number;
  readonly lineIntervalMs: number;
  readonly longSliceMs: number;
  readonly longSlicesAllowed: number;
  readonly loggedBytesPerMinute: number;
  readonly queueWaitMs: number;
  readonly queuedRuns: number;
  readonly queuedStatuses: number;
  readonly residentBytes: number;
  readonly restMinimumMs: number;
  readonly restPerSlice: number;
  readonly sliceMs: number;
  readonly switchPollMs: number;
  readonly switchTimeoutMs: number;
}

const DRY_RUN_LIMITS: DryRunLimits = {
  breakerConsecutiveFailures: 3,
  breakerSliceMs: 1000,
  captureLifetimeMs: 600_000,
  heldRows: 20_000,
  lineIntervalMs: 250,
  longSliceMs: 250,
  longSlicesAllowed: 2,
  loggedBytesPerMinute: 2 * BYTES_PER_MEGABYTE,
  queueWaitMs: 60_000,
  queuedRuns: 4,
  queuedStatuses: 1000,
  residentBytes: 700 * BYTES_PER_MEGABYTE,
  restMinimumMs: 50,
  restPerSlice: 20,
  sliceMs: 20,
  switchPollMs: 15_000,
  switchTimeoutMs: 10_000,
};

export { DRY_RUN_LIMITS };
export type { DryRunLimits };
