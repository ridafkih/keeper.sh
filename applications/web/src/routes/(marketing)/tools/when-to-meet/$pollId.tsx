import { createFileRoute } from "@tanstack/react-router";
import useSWR from "swr";
import type { MeetingPollView } from "@keeper.sh/data-schemas";
import { Heading1 } from "@/components/ui/primitives/heading";
import { Text } from "@/components/ui/primitives/text";
import { TextLink } from "@/components/ui/primitives/text-link";
import { Breadcrumb } from "@/components/ui/primitives/breadcrumb";
import { MarketingToolSection } from "@/features/marketing/components/marketing-tool";
import { MeetingPollJoinForm } from "@/features/meeting-polls/components/meeting-poll-join-form";
import { MeetingPollResults } from "@/features/meeting-polls/components/meeting-poll-results";
import { MeetingPollShare } from "@/features/meeting-polls/components/meeting-poll-share";
import { meetingPollPath } from "@/features/meeting-polls/meeting-poll-api";
import {
  formatDateSpan,
  formatDeletionDate,
  formatDuration,
  formatWallClock,
} from "@/features/meeting-polls/meeting-poll-format";
import { HttpError } from "@/lib/fetcher";
import { breadcrumbTrail, canonicalUrl, seoMeta } from "@/lib/seo";
import { marketingCopy } from "@/lib/marketing-copy";

const TOOL_PATH = "/tools/when-to-meet";
const HTTP_NOT_FOUND = 404;

export const Route = createFileRoute("/(marketing)/tools/when-to-meet/$pollId")({
  component: MeetingPollPage,
  head: () => ({
    links: [{ rel: "canonical", href: canonicalUrl(TOOL_PATH) }],
    meta: [
      ...seoMeta({
        title: marketingCopy.whenToMeet.seo.title,
        description: marketingCopy.whenToMeet.seo.description,
        path: TOOL_PATH,
      }),
      { content: "noindex", name: "robots" },
    ],
  }),
});

const describePollSchedule = (poll: MeetingPollView): string =>
  [
    formatDateSpan(poll.firstDate, poll.lastDate),
    `${formatWallClock(poll.dayStart)} to ${formatWallClock(poll.dayEnd)}`,
    formatDuration(poll.durationMinutes),
    poll.timeZone,
  ].join(" · ");

function MeetingPollMissing() {
  return (
    <div className="flex flex-col gap-1.5">
      <Heading1>This poll is gone</Heading1>
      <Text size="base" tone="muted" className="max-w-[64ch] leading-6">
        It doesn't exist or has been deleted. Polls are deleted 30 days after they are made.
      </Text>
      <Text size="sm">
        <TextLink to={TOOL_PATH} align="left" size="sm">Make a new poll</TextLink>
      </Text>
    </div>
  );
}

function MeetingPollPage() {
  const { pollId } = Route.useParams();
  const { data: poll, error, mutate } = useSWR<MeetingPollView>(meetingPollPath(pollId));
  const breadcrumbs = breadcrumbTrail(
    { name: "When to Meet", path: TOOL_PATH },
    { name: poll?.title ?? "Poll", path: `${TOOL_PATH}/${pollId}` },
  );

  if (error instanceof HttpError && error.status === HTTP_NOT_FOUND) {
    return (
      <div className="flex flex-col gap-6 py-16">
        <MeetingPollMissing />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6 py-16">
      <Breadcrumb items={breadcrumbs} />
      <header className="flex flex-col gap-1.5">
        <Heading1>{poll?.title ?? "Loading the poll"}</Heading1>
        {poll && (
          <Text size="base" tone="muted" className="leading-6">
            {describePollSchedule(poll)}
          </Text>
        )}
        {error && !poll && <Text size="sm" tone="danger">The poll couldn't be loaded. Refresh to try again.</Text>}
      </header>

      {poll && (
        <>
          <MarketingToolSection>
            <MeetingPollShare />
          </MarketingToolSection>
          <MarketingToolSection>
            <div className="flex flex-col gap-4">
              <MeetingPollResults poll={poll} />
              <MeetingPollJoinForm
                pollId={poll.id}
                onJoined={(joined) => { void mutate(joined, { revalidate: false }); }}
              />
            </div>
          </MarketingToolSection>
          <Text size="xs">
            {`This poll and everything in it is deleted on ${formatDeletionDate(poll.expiresAt)}.`}
          </Text>
        </>
      )}
    </div>
  );
}
