import { useMemo, useState, useTransition } from "react";
import type { FormEvent } from "react";
import { useNavigate } from "@tanstack/react-router";
import { MEETING_POLL_MAX_TITLE_LENGTH } from "@keeper.sh/data-schemas";
import type { MeetingPollCreate } from "@keeper.sh/data-schemas";
import { Button, ButtonText } from "@/components/ui/primitives/button";
import { Heading3 } from "@/components/ui/primitives/heading";
import { Input } from "@/components/ui/primitives/input";
import { Text } from "@/components/ui/primitives/text";
import {
  MarketingToolActions,
  MarketingToolField,
  MarketingToolPanel,
} from "@/features/marketing/components/marketing-tool";
import { useMounted } from "@/hooks/use-mounted";
import { createMeetingPoll } from "../meeting-poll-api";
import { describeMeetingPollError } from "../meeting-poll-errors";
import { formatDuration } from "../meeting-poll-format";

const DURATION_CHOICES = [15, 30, 45, 60, 90, 120];
const DEFAULT_SPAN_DAYS = 6;
const MS_PER_DAY = 86_400_000;
const TIME_ZONE_LIST_ID = "meeting-poll-time-zones";

const toCalendarDate = (date: Date): string => {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
};

const readDefaultDraft = (): MeetingPollCreate => {
  const today = new Date();
  return {
    dayEnd: "17:00",
    dayStart: "09:00",
    durationMinutes: 30,
    firstDate: toCalendarDate(today),
    lastDate: toCalendarDate(new Date(today.getTime() + DEFAULT_SPAN_DAYS * MS_PER_DAY)),
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    title: "",
  };
};

const listTimeZones = (): string[] => {
  const supportedValuesOf: unknown = Reflect.get(Intl, "supportedValuesOf");
  if (typeof supportedValuesOf !== "function") {
    return [];
  }
  const zones: unknown = supportedValuesOf.call(Intl, "timeZone");
  if (!Array.isArray(zones)) {
    return [];
  }
  return zones.filter((zone): zone is string => typeof zone === "string");
};

const EMPTY_DRAFT: MeetingPollCreate = {
  dayEnd: "17:00",
  dayStart: "09:00",
  durationMinutes: 30,
  firstDate: "",
  lastDate: "",
  timeZone: "",
  title: "",
};

export function MeetingPollCreateForm() {
  const navigate = useNavigate();
  const mounted = useMounted();
  const defaults = useMemo(() => (mounted ? readDefaultDraft() : EMPTY_DRAFT), [mounted]);
  const timeZones = useMemo(() => (mounted ? listTimeZones() : []), [mounted]);
  const [changes, setChanges] = useState<Partial<MeetingPollCreate>>({});
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const draft: MeetingPollCreate = { ...defaults, ...changes };

  const updateDraft = (next: Partial<MeetingPollCreate>) => {
    setChanges((current) => ({ ...current, ...next }));
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);
    startTransition(async () => {
      try {
        const poll = await createMeetingPoll(draft);
        await navigate({ params: { pollId: poll.id }, to: "/tools/when-to-meet/$pollId" });
      } catch (caught) {
        setError(describeMeetingPollError(caught));
      }
    });
  };

  return (
    <MarketingToolPanel>
      <Heading3 as="h2">Make a poll</Heading3>
      <form className="flex flex-col gap-4" onSubmit={handleSubmit}>
        <MarketingToolField htmlFor="poll-title" label="What is it for?">
          <Input
            id="poll-title"
            value={draft.title}
            onChange={(event) => updateDraft({ title: event.target.value })}
            placeholder="Team lunch"
            maxLength={MEETING_POLL_MAX_TITLE_LENGTH}
            required
          />
        </MarketingToolField>
        <MarketingToolField htmlFor="poll-first-date" label="First day">
          <Input
            id="poll-first-date"
            type="date"
            value={draft.firstDate}
            onChange={(event) => updateDraft({ firstDate: event.target.value })}
            required
          />
        </MarketingToolField>
        <MarketingToolField htmlFor="poll-last-date" label="Last day">
          <Input
            id="poll-last-date"
            type="date"
            value={draft.lastDate}
            min={draft.firstDate}
            onChange={(event) => updateDraft({ lastDate: event.target.value })}
            required
          />
        </MarketingToolField>
        <MarketingToolField htmlFor="poll-day-start" label="Each day from">
          <Input
            id="poll-day-start"
            type="time"
            step={900}
            value={draft.dayStart}
            onChange={(event) => updateDraft({ dayStart: event.target.value })}
            required
          />
        </MarketingToolField>
        <MarketingToolField htmlFor="poll-day-end" label="Until">
          <Input
            id="poll-day-end"
            type="time"
            step={900}
            value={draft.dayEnd}
            onChange={(event) => updateDraft({ dayEnd: event.target.value })}
            required
          />
        </MarketingToolField>
        <div className="flex flex-col gap-1.5">
          <Text as="span" size="sm" tone="default">How long is the meeting?</Text>
          <MarketingToolActions>
            {DURATION_CHOICES.map((minutes) => (
              <Button
                key={minutes}
                type="button"
                size="compact"
                variant={draft.durationMinutes === minutes ? "highlight" : "border"}
                aria-pressed={draft.durationMinutes === minutes}
                onClick={() => updateDraft({ durationMinutes: minutes })}
              >
                <ButtonText>{formatDuration(minutes)}</ButtonText>
              </Button>
            ))}
          </MarketingToolActions>
        </div>
        <MarketingToolField
          htmlFor="poll-time-zone"
          label="Time zone"
          hint="Everyone sees the times in this zone."
        >
          <Input
            id="poll-time-zone"
            list={TIME_ZONE_LIST_ID}
            value={draft.timeZone}
            onChange={(event) => updateDraft({ timeZone: event.target.value })}
            autoComplete="off"
            required
          />
          <datalist id={TIME_ZONE_LIST_ID}>
            {timeZones.map((timeZone) => (
              <option key={timeZone} value={timeZone} />
            ))}
          </datalist>
        </MarketingToolField>
        {error && <Text size="sm" tone="danger">{error}</Text>}
        <Button type="submit" className="w-full justify-center" disabled={isPending}>
          <ButtonText>{isPending ? "Making the Poll" : "Make the Poll"}</ButtonText>
        </Button>
      </form>
    </MarketingToolPanel>
  );
}
