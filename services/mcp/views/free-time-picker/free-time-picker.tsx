import { useEffect, useState } from "preact/hooks";
import type { HostBridge } from "../host/host-bridge";
import { readResultPayload, readResultText, toErrorResult } from "../host/tool-result";
import { ToolResultGate } from "../host/tool-result-gate";
import { useHost } from "../host/use-host";
import { ViewMessage } from "../host/view-message";
import {
  buildCreateEventArguments,
  describeSlot,
  groupSlotsByDay,
  parseCalendars,
  parseCreatedEvent,
  parseFreeTime,
} from "./free-time";
import type { Calendar, CreatedEvent, FreeSlot, FreeTime } from "./free-time";

type CreationState =
  | { status: "idle" }
  | { status: "creating" }
  | { status: "created"; event: CreatedEvent; title: string; slotDescription: string }
  | { status: "failed"; message: string };

const SELECTED_SLOT_BUTTON_CLASS = "rounded-control border border-accent bg-accent px-3 py-1.5 text-on-accent";
const SLOT_BUTTON_CLASS = "rounded-control border border-line bg-panel px-3 py-1.5 hover:border-ink-muted";

const describeSlotButtonClass = (isSelected: boolean): string => {
  if (isSelected) {
    return SELECTED_SLOT_BUTTON_CLASS;
  }
  return SLOT_BUTTON_CLASS;
};

const describeCreateButton = (creation: CreationState, durationMinutes: number): string => {
  if (creation.status === "creating") {
    return "Adding…";
  }
  return `Add ${durationMinutes}-minute event`;
};

interface SlotListProps {
  freeTime: FreeTime;
  selectedSlot: FreeSlot | null;
  onSelect: (slot: FreeSlot) => void;
}

const SlotList = ({ freeTime, selectedSlot, onSelect }: SlotListProps) => (
  <div class="flex flex-col gap-3">
    {groupSlotsByDay(freeTime).map((day) => (
      <section key={day.key} class="flex flex-col gap-1.5">
        <h2 class="text-xs font-medium text-ink-muted">{day.label}</h2>
        <div class="flex flex-wrap gap-1.5">
          {day.choices.map((choice) => {
            const isSelected = selectedSlot?.start === choice.slot.start;
            return (
              <button
                key={choice.key}
                type="button"
                aria-pressed={isSelected}
                title={`Free until ${choice.freeUntilLabel}`}
                onClick={() => onSelect(choice.slot)}
                class={describeSlotButtonClass(isSelected)}
              >
                {choice.startLabel}
              </button>
            );
          })}
        </div>
      </section>
    ))}
  </div>
);

interface EventFormProps {
  bridge: HostBridge;
  freeTime: FreeTime;
  slot: FreeSlot;
  calendars: Calendar[];
  onCreated: (state: CreationState) => void;
}

const EventForm = ({ bridge, freeTime, slot, calendars, onCreated }: EventFormProps) => {
  const [title, setTitle] = useState("");
  const [calendarId, setCalendarId] = useState("");
  const [creation, setCreation] = useState<CreationState>({ status: "idle" });
  const selectedCalendarId = calendarId || calendars[0]?.id || "";
  const canCreate = title.trim().length > 0 && selectedCalendarId.length > 0 && creation.status !== "creating";

  const createEvent = async (event: Event) => {
    event.preventDefault();
    if (!canCreate) {
      return;
    }
    setCreation({ status: "creating" });
    const result = await bridge
      .callTool(
        "create_event",
        buildCreateEventArguments({
          calendarId: selectedCalendarId,
          durationMinutes: freeTime.durationMinutes,
          slot,
          timezone: freeTime.timezone,
          title,
        }),
      )
      .catch((error: unknown) => toErrorResult(error));
    const createdEvent = parseCreatedEvent(readResultPayload(result));
    if (result.isError || !createdEvent) {
      setCreation({ message: readResultText(result) || "The event could not be created.", status: "failed" });
      return;
    }
    const slotDescription = describeSlot(slot, freeTime.timezone);
    onCreated({ event: createdEvent, slotDescription, status: "created", title: title.trim() });
    await bridge
      .updateModelContext(
        `The user added "${title.trim()}" to ${createdEvent.calendarName} on ${slotDescription} (${freeTime.timezone}). Event ID: ${createdEvent.id}.`,
      )
      .catch(() => null);
  };

  return (
    <form onSubmit={createEvent} class="flex flex-col gap-2 rounded-card border border-line bg-panel p-3">
      <p class="font-medium">{describeSlot(slot, freeTime.timezone)}</p>
      <input
        type="text"
        value={title}
        onInput={(event) => setTitle(event.currentTarget.value)}
        placeholder="Event title"
        aria-label="Event title"
        class="rounded-control border border-line bg-canvas px-3 py-2 outline-none focus:border-ink-muted"
      />
      <select
        value={selectedCalendarId}
        onChange={(event) => setCalendarId(event.currentTarget.value)}
        aria-label="Calendar"
        class="rounded-control border border-line bg-canvas px-3 py-2"
      >
        {calendars.map((calendar) => (
          <option key={calendar.id} value={calendar.id}>
            {calendar.name} · {calendar.account}
          </option>
        ))}
      </select>
      {creation.status === "failed" && <p class="text-danger">{creation.message}</p>}
      <button
        type="submit"
        disabled={!canCreate}
        class="rounded-control bg-accent px-3 py-2 font-medium text-on-accent disabled:opacity-50"
      >
        {describeCreateButton(creation, freeTime.durationMinutes)}
      </button>
    </form>
  );
};

const FreeTimeView = ({ bridge, freeTime }: { bridge: HostBridge; freeTime: FreeTime }) => {
  const [selectedSlot, setSelectedSlot] = useState<FreeSlot | null>(null);
  const [calendars, setCalendars] = useState<Calendar[]>([]);
  const [creation, setCreation] = useState<CreationState>({ status: "idle" });

  useEffect(() => {
    bridge
      .callTool("list_calendars", {})
      .then((result) => setCalendars(parseCalendars(readResultPayload(result))))
      .catch(() => setCalendars([]));
  }, [bridge]);

  if (creation.status === "created") {
    return (
      <div class="flex flex-col gap-1 p-4">
        <p class="font-medium text-success">Added “{creation.title}”</p>
        <p class="text-ink-muted">
          {creation.slotDescription} on {creation.event.calendarName}
        </p>
      </div>
    );
  }

  if (freeTime.slots.length === 0) {
    return <ViewMessage>No open {freeTime.durationMinutes}-minute slots in this range.</ViewMessage>;
  }

  return (
    <div class="flex flex-col gap-4 p-4">
      <header class="flex items-baseline justify-between gap-2">
        <h1 class="font-semibold">Pick a time</h1>
        <p class="text-xs text-ink-muted">
          {freeTime.durationMinutes} min · {freeTime.timezone}
        </p>
      </header>
      <SlotList freeTime={freeTime} selectedSlot={selectedSlot} onSelect={setSelectedSlot} />
      {selectedSlot && (
        <EventForm
          key={selectedSlot.start}
          bridge={bridge}
          freeTime={freeTime}
          slot={selectedSlot}
          calendars={calendars}
          onCreated={setCreation}
        />
      )}
    </div>
  );
};

const FreeTimePicker = () => {
  const { bridge, toolResult } = useHost("keeper-free-time-picker");
  return (
    <ToolResultGate toolResult={toolResult} waitingLabel="Finding free time…">
      {(result) => {
        const freeTime = parseFreeTime(readResultPayload(result));
        if (!freeTime) {
          return <ViewMessage tone="danger">Keeper.sh returned free time this view can't read.</ViewMessage>;
        }
        return <FreeTimeView bridge={bridge} freeTime={freeTime} />;
      }}
    </ToolResultGate>
  );
};

export { FreeTimePicker };
