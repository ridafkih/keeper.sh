import type { DryRunWork } from "../contract";
import { visitPaced } from "./pace";
import type { RowVerdict } from "./row-verdict";

const MAX_LOGGED_ROWS = 2000;
const UNCHANGED_SAMPLE_SIZE = 20;

const priorities = ["unsafeDelete", "otherCheck", "differs", "acted", "undecided", "unchanged"] as const;
type Priority = (typeof priorities)[number];

interface RowSelection {
  readonly logged: readonly RowVerdict[];
  readonly everyNotableRowLogged: boolean;
}

const priorityOf = (verdict: RowVerdict): Priority => {
  const codes = [...verdict.liveChecks, ...verdict.kitChecks];
  if (codes.includes("unsafe_delete")) {
    return "unsafeDelete";
  }
  if (codes.length > 0) {
    return "otherCheck";
  }
  const acted = verdict.liveAction !== "none" || verdict.kitAction !== "none";
  if (verdict.seed.facts.has("copy_shared")) {
    return "differs";
  }
  if (verdict.label === "undecidable" && !acted) {
    return "undecided";
  }
  if (verdict.label !== "same") {
    return "differs";
  }
  if (acted) {
    return "acted";
  }
  return "unchanged";
};

const selectRows = function* selectRows(
  verdicts: readonly RowVerdict[],
): DryRunWork<RowSelection> {
  const groups: Record<Priority, RowVerdict[]> = {
    acted: [],
    differs: [],
    otherCheck: [],
    unchanged: [],
    undecided: [],
    unsafeDelete: [],
  };
  yield* visitPaced(verdicts, (verdict) => {
    groups[priorityOf(verdict)].push(verdict);
  });
  const notable = [
    ...groups.unsafeDelete,
    ...groups.otherCheck,
    ...groups.differs,
    ...groups.acted,
  ];
  return {
    everyNotableRowLogged: notable.length <= MAX_LOGGED_ROWS,
    logged: [
      ...notable,
      ...groups.undecided,
      ...groups.unchanged.slice(0, UNCHANGED_SAMPLE_SIZE),
    ].slice(0, MAX_LOGGED_ROWS),
  };
};

export { MAX_LOGGED_ROWS, UNCHANGED_SAMPLE_SIZE, selectRows };
export type { RowSelection };
