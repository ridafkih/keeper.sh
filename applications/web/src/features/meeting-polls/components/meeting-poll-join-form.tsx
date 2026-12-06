import { useRef, useState, useTransition } from "react";
import type { FormEvent } from "react";
import useSWR from "swr";
import { MEETING_POLL_MAX_NAME_LENGTH } from "@keeper.sh/data-schemas";
import type { MeetingPollView } from "@keeper.sh/data-schemas";
import { Button, ButtonIcon, ButtonText } from "@/components/ui/primitives/button";
import { Checkbox } from "@/components/ui/primitives/checkbox";
import { Heading3 } from "@/components/ui/primitives/heading";
import { Input } from "@/components/ui/primitives/input";
import { Text } from "@/components/ui/primitives/text";
import {
  MarketingToolActions,
  MarketingToolField,
  MarketingToolPanel,
} from "@/features/marketing/components/marketing-tool";
import { useSession } from "@/hooks/use-session";
import type { CalendarSource } from "@/types/api";
import { joinMeetingPollWithCalendars, joinMeetingPollWithIcs } from "../meeting-poll-api";
import { describeMeetingPollError } from "../meeting-poll-errors";
import UploadIcon from "lucide-react/dist/esm/icons/upload";

type CalendarChoice = "link" | "file" | "keeper";

interface MeetingPollJoinFormProps {
  pollId: string;
  onJoined: (poll: MeetingPollView) => void;
}

interface ChosenFile {
  name: string;
  text: string;
}

const isPullableCalendar = (calendar: CalendarSource): boolean =>
  calendar.capabilities.includes("pull") && !calendar.disabled;

function KeeperCalendarPicker({
  selectedIds,
  onToggle,
}: {
  selectedIds: string[];
  onToggle: (calendarId: string, selected: boolean) => void;
}) {
  const { data: calendars } = useSWR<CalendarSource[]>("/api/sources");
  const pullable = calendars?.filter((calendar) => isPullableCalendar(calendar)) ?? [];

  if (!calendars) {
    return <Text size="sm">Loading your calendars.</Text>;
  }
  if (pullable.length === 0) {
    return <Text size="sm">Your Keeper.sh account has no calendars to read from yet.</Text>;
  }

  return (
    <ul className="flex flex-col gap-2 list-none">
      {pullable.map((calendar) => (
        <li key={calendar.id}>
          <Checkbox
            checked={selectedIds.includes(calendar.id)}
            onCheckedChange={(selected) => onToggle(calendar.id, selected)}
          >
            {`${calendar.name} · ${calendar.accountLabel}`}
          </Checkbox>
        </li>
      ))}
    </ul>
  );
}

export function MeetingPollJoinForm({ pollId, onJoined }: MeetingPollJoinFormProps) {
  const { user } = useSession();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState("");
  const [choice, setChoice] = useState<CalendarChoice>("link");
  const [icsUrl, setIcsUrl] = useState("");
  const [file, setFile] = useState<ChosenFile | null>(null);
  const [calendarIds, setCalendarIds] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const choices: { value: CalendarChoice; label: string }[] = [
    { label: "Calendar Link", value: "link" },
    { label: "ICS File", value: "file" },
    ...user ? [{ label: "Keeper.sh Calendars", value: "keeper" as const }] : [],
  ];

  const handleFileChange = async (files: FileList | null) => {
    const chosen = files?.[0];
    if (!chosen) return;
    setFile({ name: chosen.name, text: await chosen.text() });
  };

  const handleCalendarToggle = (calendarId: string, selected: boolean) => {
    setCalendarIds((current) =>
      selected ? [...current, calendarId] : current.filter((id) => id !== calendarId));
  };

  const submit = (): Promise<MeetingPollView> => {
    if (choice === "keeper") {
      return joinMeetingPollWithCalendars(pollId, { calendarIds, name });
    }
    if (choice === "file") {
      return joinMeetingPollWithIcs(pollId, { ics: file?.text ?? "", name });
    }
    return joinMeetingPollWithIcs(pollId, { icsUrl, name });
  };

  const isReady = name.trim().length > 0 && (
    (choice === "link" && icsUrl.trim().length > 0)
    || (choice === "file" && file !== null)
    || (choice === "keeper" && calendarIds.length > 0)
  );

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);
    startTransition(async () => {
      try {
        onJoined(await submit());
        setIcsUrl("");
        setFile(null);
        setCalendarIds([]);
        if (fileInputRef.current) {
          fileInputRef.current.value = "";
        }
      } catch (caught) {
        setError(describeMeetingPollError(caught));
      }
    });
  };

  return (
    <MarketingToolPanel>
      <Heading3 as="h2">Add your calendar</Heading3>
      <form className="flex flex-col gap-4" onSubmit={handleSubmit}>
        <MarketingToolField
          htmlFor="poll-name"
          label="Your name"
          hint="Add your calendar again under the same name to update it."
        >
          <Input
            id="poll-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={MEETING_POLL_MAX_NAME_LENGTH}
            autoComplete="name"
            required
          />
        </MarketingToolField>
        <MarketingToolActions>
          {choices.map((option) => (
            <Button
              key={option.value}
              type="button"
              size="compact"
              variant={choice === option.value ? "highlight" : "border"}
              aria-pressed={choice === option.value}
              onClick={() => setChoice(option.value)}
            >
              <ButtonText>{option.label}</ButtonText>
            </Button>
          ))}
        </MarketingToolActions>
        {choice === "link" && (
          <MarketingToolField
            htmlFor="poll-ics-url"
            label="Private ICS link"
            hint="In Google Calendar it's the secret address in iCal format, under the calendar's settings."
          >
            <Input
              id="poll-ics-url"
              type="url"
              inputMode="url"
              value={icsUrl}
              onChange={(event) => setIcsUrl(event.target.value)}
              placeholder="https://… or webcal://…"
            />
          </MarketingToolField>
        )}
        {choice === "file" && (
          <div className="flex flex-col gap-1.5">
            <input
              ref={fileInputRef}
              type="file"
              accept=".ics,text/calendar"
              className="sr-only"
              aria-label="ICS file"
              onChange={(event) => handleFileChange(event.target.files)}
            />
            <Button type="button" size="compact" variant="border" onClick={() => fileInputRef.current?.click()}>
              <ButtonIcon>
                <UploadIcon size={16} />
              </ButtonIcon>
              <ButtonText>Choose an ICS File</ButtonText>
            </Button>
            {file && <Text size="xs">{file.name}</Text>}
          </div>
        )}
        {choice === "keeper" && (
          <KeeperCalendarPicker selectedIds={calendarIds} onToggle={handleCalendarToggle} />
        )}
        <Text size="xs">Only the times you are busy are saved, never what your events are.</Text>
        {error && <Text size="sm" tone="danger">{error}</Text>}
        <Button type="submit" className="w-full justify-center" disabled={isPending || !isReady}>
          <ButtonText>{isPending ? "Reading Your Calendar" : "Add My Calendar"}</ButtonText>
        </Button>
      </form>
    </MarketingToolPanel>
  );
}
