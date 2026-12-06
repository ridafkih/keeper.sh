import type { MeetingPollSlot, MeetingPollView } from "@keeper.sh/data-schemas";
import { Heading3 } from "@/components/ui/primitives/heading";
import { Text } from "@/components/ui/primitives/text";
import { MarketingToolPanel } from "@/features/marketing/components/marketing-tool";
import { pluralize } from "@/lib/pluralize";
import {
  formatDuration,
  formatNameList,
  formatSlotDay,
  formatSlotTimes,
  groupSlotsByDay,
  slotLengthMinutes,
} from "../meeting-poll-format";

const MAX_NEAR_MISSES = 6;

interface MeetingPollResultsProps {
  poll: MeetingPollView;
}

const describeBusyPeople = (slot: MeetingPollSlot, poll: MeetingPollView): string => {
  const names = poll.participants
    .filter(({ id }) => slot.busyParticipantIds.includes(id))
    .map(({ name }) => name);
  const verb = names.length === 1 ? "is" : "are";
  return `${formatNameList(names)} ${verb} busy`;
};

function SlotRow({ slot, timeZone, detail }: { slot: MeetingPollSlot; timeZone: string; detail: string }) {
  return (
    <li className="flex flex-col gap-0.5 rounded-xl border border-interactive-border bg-background px-4 py-3">
      <Text size="sm" tone="default">{formatSlotTimes(slot, timeZone)}</Text>
      <Text size="xs">{detail}</Text>
    </li>
  );
}

function EveryoneFree({ poll }: MeetingPollResultsProps) {
  const freeSlots = poll.slots.filter((slot) => slot.busyParticipantIds.length === 0);

  if (freeSlots.length === 0) {
    return <Text size="sm">There is no time in this poll when everyone is free.</Text>;
  }

  return (
    <div className="flex flex-col gap-4">
      {groupSlotsByDay(freeSlots, poll.timeZone).map((group) => (
        <section key={group.day} className="flex flex-col gap-2">
          <Text as="span" size="sm" tone="default">{group.day}</Text>
          <ul className="flex flex-col gap-2 list-none">
            {group.slots.map((slot) => (
              <SlotRow
                key={slot.start}
                slot={slot}
                timeZone={poll.timeZone}
                detail={`Free for ${formatDuration(slotLengthMinutes(slot))}`}
              />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function NearMisses({ poll }: MeetingPollResultsProps) {
  const nearMisses = poll.slots
    .filter((slot) => slot.busyParticipantIds.length > 0)
    .slice(0, MAX_NEAR_MISSES);

  if (nearMisses.length === 0 || poll.participants.length < 2) {
    return null;
  }

  return (
    <section className="flex flex-col gap-2">
      <Heading3 as="h3">Times that almost work</Heading3>
      <ul className="flex flex-col gap-2 list-none">
        {nearMisses.map((slot) => (
          <SlotRow
            key={slot.start}
            slot={slot}
            timeZone={poll.timeZone}
            detail={`${formatSlotDay(slot, poll.timeZone)} · ${describeBusyPeople(slot, poll)}`}
          />
        ))}
      </ul>
    </section>
  );
}

export function MeetingPollResults({ poll }: MeetingPollResultsProps) {
  if (poll.participants.length === 0) {
    return (
      <MarketingToolPanel>
        <Heading3 as="h2">When everyone is free</Heading3>
        <Text size="sm">Nobody has added a calendar yet. Add yours, then share the link.</Text>
      </MarketingToolPanel>
    );
  }

  return (
    <MarketingToolPanel>
      <Heading3 as="h2">When everyone is free</Heading3>
      <Text size="sm">
        {`${pluralize(poll.participants.length, "person", "people")} so far: ${formatNameList(poll.participants.map(({ name }) => name))}. Times are in ${poll.timeZone}.`}
      </Text>
      <EveryoneFree poll={poll} />
      <NearMisses poll={poll} />
    </MarketingToolPanel>
  );
}
