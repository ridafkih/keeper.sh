import { createFileRoute } from "@tanstack/react-router";
import { Heading1, Heading2, Heading3 } from "@/components/ui/primitives/heading";
import { Text } from "@/components/ui/primitives/text";
import { Collapsible } from "@/components/ui/primitives/collapsible";
import { Breadcrumb } from "@/components/ui/primitives/breadcrumb";
import {
  MarketingFaqItem,
  MarketingFaqList,
  MarketingFaqQuestion,
  MarketingFaqSection,
} from "@/features/marketing/components/marketing-faq";
import {
  MarketingToolCta,
  MarketingToolSection,
  MarketingToolSyncGuides,
} from "@/features/marketing/components/marketing-tool";
import { MeetingPollCreateForm } from "@/features/meeting-polls/components/meeting-poll-create-form";
import { canonicalUrl, jsonLdScript, seoMeta, webPageSchema, breadcrumbSchema, breadcrumbTrail, faqSchema } from "@/lib/seo";
import { marketingCopy } from "@/lib/marketing-copy";

const PAGE_PATH = "/tools/when-to-meet";

const breadcrumbs = breadcrumbTrail({ name: "When to Meet", path: PAGE_PATH });

const whenToMeet = marketingCopy.whenToMeet;
const PAGE_DESCRIPTION = whenToMeet.seo.description;

const FAQ_ITEMS = whenToMeet.faq.items;

export const Route = createFileRoute("/(marketing)/tools/when-to-meet/")({
  component: WhenToMeetPage,
  head: () => ({
    links: [{ rel: "canonical", href: canonicalUrl(PAGE_PATH) }],
    meta: seoMeta({
      title: whenToMeet.seo.title,
      description: PAGE_DESCRIPTION,
      path: PAGE_PATH,
    }),
    scripts: [
      jsonLdScript(webPageSchema(whenToMeet.seo.title, PAGE_DESCRIPTION, PAGE_PATH)),
      jsonLdScript(breadcrumbSchema(breadcrumbs)),
      jsonLdScript(faqSchema(PAGE_PATH, FAQ_ITEMS)),
    ],
  }),
});

function WhenToMeetPage() {
  return (
    <div className="flex flex-col gap-6 py-16">
      <Breadcrumb items={breadcrumbs} />
      <header className="flex flex-col gap-1.5">
        <Heading1>{whenToMeet.header.heading}</Heading1>
        <Text size="base" tone="muted" className="max-w-[64ch] leading-6">
          {PAGE_DESCRIPTION}
        </Text>
      </header>

      <MarketingToolSection>
        <MeetingPollCreateForm />
      </MarketingToolSection>

      <MarketingToolSection>
        <Heading2>{whenToMeet.steps.heading}</Heading2>
        <ol className="mt-2 flex flex-col gap-3 list-none max-w-[64ch]">
          {whenToMeet.steps.items.map((step) => (
            <li key={step.title} className="flex flex-col gap-0.5">
              <Heading3 as="h3">{step.title}</Heading3>
              <Text size="sm" tone="muted">{step.body}</Text>
            </li>
          ))}
        </ol>
      </MarketingToolSection>

      <MarketingToolSection>
        <Heading2>{whenToMeet.privacy.heading}</Heading2>
        <Text size="sm" tone="muted" className="mt-2 max-w-[64ch]">
          {whenToMeet.privacy.body}
        </Text>
      </MarketingToolSection>

      {whenToMeet.syncGuides && <MarketingToolSyncGuides {...whenToMeet.syncGuides} />}

      <MarketingFaqSection>
        <Heading2 className="text-center">{whenToMeet.faq.heading}</Heading2>
        <MarketingFaqList>
          {FAQ_ITEMS.map((item) => (
            <MarketingFaqItem key={item.question}>
              <Collapsible
                trigger={<MarketingFaqQuestion>{item.question}</MarketingFaqQuestion>}
              >
                <Text size="sm" tone="muted">{item.answer}</Text>
              </Collapsible>
            </MarketingFaqItem>
          ))}
        </MarketingFaqList>
      </MarketingFaqSection>

      <MarketingToolCta
        title={whenToMeet.cta.title}
        body={whenToMeet.cta.body}
        source="when-to-meet"
      />
    </div>
  );
}
