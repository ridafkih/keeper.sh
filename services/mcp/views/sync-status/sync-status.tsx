import { useEffect, useState } from "preact/hooks";
import type { HostBridge } from "../host/host-bridge";
import { readResultPayload, readResultText, toErrorResult } from "../host/tool-result";
import { ToolResultGate } from "../host/tool-result-gate";
import { useHost } from "../host/use-host";
import { ViewMessage } from "../host/view-message";
import { countLabel, describeSyncTrigger, groupSyncsBySource, parseCalendars, parseSyncTrigger, parseSyncs } from "./sync-groups";
import type { Calendar, CalendarLabel, Sync, SyncGroup } from "./sync-groups";

type TriggerState =
  | { status: "idle" }
  | { status: "triggering" }
  | { status: "triggered"; message: string }
  | { status: "failed"; message: string };

const describeSyncNowButton = (trigger: TriggerState): string => {
  if (trigger.status === "triggering") {
    return "Starting…";
  }
  return "Sync now";
};

const CalendarName = ({ calendar }: { calendar: CalendarLabel }) => (
  <div class="flex min-w-0 flex-col">
    <span class="truncate font-medium">{calendar.name}</span>
    <span class="truncate text-xs text-ink-muted">{calendar.detail}</span>
  </div>
);

const SyncGroupRow = ({ group }: { group: SyncGroup }) => (
  <li class="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-start gap-3 rounded-card border border-line bg-panel p-3">
    <CalendarName calendar={group.source} />
    <span aria-hidden="true" class="text-ink-muted">
      →
    </span>
    <ul class="flex min-w-0 flex-col gap-2" aria-label={`Destinations of ${group.source.name}`}>
      {group.destinations.map((destination) => (
        <li key={destination.id}>
          <CalendarName calendar={destination} />
        </li>
      ))}
    </ul>
  </li>
);

const SyncNowButton = ({ bridge }: { bridge: HostBridge }) => {
  const [trigger, setTrigger] = useState<TriggerState>({ status: "idle" });

  const triggerSync = async () => {
    setTrigger({ status: "triggering" });
    const result = await bridge.callTool("trigger_sync", {}).catch((error: unknown) => toErrorResult(error));
    const syncTrigger = parseSyncTrigger(readResultPayload(result));
    if (result.isError || !syncTrigger) {
      setTrigger({ message: readResultText(result) || "The sync could not be started.", status: "failed" });
      return;
    }
    setTrigger({ message: describeSyncTrigger(syncTrigger), status: "triggered" });
  };

  return (
    <div class="flex flex-col items-end gap-1">
      <button
        type="button"
        onClick={triggerSync}
        disabled={trigger.status === "triggering"}
        class="rounded-control bg-accent px-3 py-1.5 font-medium text-on-accent disabled:opacity-50"
      >
        {describeSyncNowButton(trigger)}
      </button>
      {trigger.status === "triggered" && <p class="text-xs text-success">{trigger.message}</p>}
      {trigger.status === "failed" && <p class="text-xs text-danger">{trigger.message}</p>}
    </div>
  );
};

const SyncList = ({ bridge, syncs }: { bridge: HostBridge; syncs: Sync[] }) => {
  const [calendars, setCalendars] = useState<Calendar[]>([]);

  useEffect(() => {
    bridge
      .callTool("list_calendars", {})
      .then((result) => setCalendars(parseCalendars(readResultPayload(result))))
      .catch(() => setCalendars([]));
  }, [bridge]);

  const groups = groupSyncsBySource(syncs, calendars);

  return (
    <div class="flex flex-col gap-4 p-4">
      <header class="flex items-start justify-between gap-3">
        <div class="flex flex-col">
          <h1 class="font-semibold">Syncs</h1>
          <p class="text-xs text-ink-muted">
            {countLabel(syncs.length, "sync", "syncs")} from {countLabel(groups.length, "calendar", "calendars")}
          </p>
        </div>
        <SyncNowButton bridge={bridge} />
      </header>
      {groups.length === 0 && <ViewMessage>No calendars sync anywhere yet.</ViewMessage>}
      {groups.length > 0 && (
        <ul class="flex flex-col gap-2">
          {groups.map((group) => (
            <SyncGroupRow key={group.source.id} group={group} />
          ))}
        </ul>
      )}
    </div>
  );
};

const SyncStatus = () => {
  const { bridge, toolResult } = useHost("keeper-sync-status");
  return (
    <ToolResultGate toolResult={toolResult} waitingLabel="Loading syncs…">
      {(result) => {
        const syncs = parseSyncs(readResultPayload(result));
        if (!syncs) {
          return <ViewMessage tone="danger">Keeper.sh returned syncs this view can't read.</ViewMessage>;
        }
        return <SyncList bridge={bridge} syncs={syncs} />;
      }}
    </ToolResultGate>
  );
};

export { SyncStatus };
