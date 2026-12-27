import { useMemo, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { Heading3 } from "@/components/ui/primitives/heading";
import { Text } from "@/components/ui/primitives/text";
import {
  MarketingToolGrid,
  MarketingToolPanel,
  MarketingToolSection,
} from "@/features/marketing/components/marketing-tool";
import {
  MarketingToolDetails,
  MarketingToolDirectory,
  MarketingToolFileInput,
  MarketingToolIntro,
  type MarketingToolTextSource,
} from "@/features/marketing/components/marketing-tool-page";
import { marketingToolBreadcrumbs, marketingToolHead } from "@/features/marketing/tool-page-head";
import { validateIcs, type IcsFinding, type IcsValidationReport } from "@/utils/ics-validator";
import { pluralize } from "@/lib/pluralize";
import { marketingCopy } from "@/lib/marketing-copy";

const PATH = "/tools/ics-validator";
const copy = marketingCopy.icsValidator;
const breadcrumbs = marketingToolBreadcrumbs("ICS Validator", PATH);

export const Route = createFileRoute("/(marketing)/tools/ics-validator")({
  component: IcsValidatorPage,
  head: () => marketingToolHead(copy, PATH, breadcrumbs),
});

function summarize(report: IcsValidationReport): string {
  const events = pluralize(report.eventCount, "event");

  if (report.errorCount === 0 && report.warningCount === 0) {
    return `Valid. ${events}, no errors and no warnings.`;
  }

  const verdict = report.errorCount === 0 ? "Valid, with warnings." : "Not valid.";
  return `${verdict} ${events}, ${pluralize(report.errorCount, "error")}, ${pluralize(report.warningCount, "warning")}.`;
}

function FindingRow({ finding }: { finding: IcsFinding }) {
  const label = finding.severity === "error" ? "Error" : "Warning";
  const where = finding.line === null ? "Whole file" : `Line ${finding.line}`;

  return (
    <li className="flex flex-col gap-0.5 rounded-xl border border-interactive-border bg-background p-3">
      <Text size="xs" tone={finding.severity === "error" ? "danger" : "muted"}>{label} · {where}</Text>
      <Text size="sm" tone="default" className="break-words">{finding.message}</Text>
    </li>
  );
}

function IcsValidatorPage() {
  const [text, setText] = useState("");
  const [fileName, setFileName] = useState<string | null>(null);
  const [source, setSource] = useState<MarketingToolTextSource>("typed");

  const report = useMemo(
    () => (text.trim() ? validateIcs(text, { checkLineEndings: source === "file" }) : null),
    [text, source],
  );

  return (
    <div className="flex flex-col gap-6 py-16">
      <MarketingToolIntro copy={copy} breadcrumbs={breadcrumbs} />

      <MarketingToolSection>
        <MarketingToolGrid>
          <MarketingToolPanel>
            <MarketingToolFileInput
              id="ics-validator-source"
              title="The file"
              accept=".ics,.ical,.ifb,.icalendar,text/calendar"
              chooseLabel="Choose an ICS File"
              pasteLabel="Or paste the file contents"
              placeholder="BEGIN:VCALENDAR&#10;VERSION:2.0&#10;..."
              text={text}
              fileName={fileName}
              onChange={(nextText, nextFileName, nextSource) => {
                setText(nextText);
                setFileName(nextFileName);
                setSource(nextSource);
              }}
            />
          </MarketingToolPanel>

          <MarketingToolPanel>
            <Heading3 as="h2">The result</Heading3>
            {report
              ? (
                <>
                  <Text size="sm" tone={report.errorCount > 0 ? "danger" : "default"}>{summarize(report)}</Text>
                  {report.findings.length > 0 && (
                    <ul className="flex flex-col gap-2 list-none max-h-[40rem] overflow-auto">
                      {report.findings.map((finding, index) => (
                        <FindingRow key={`${finding.line}-${index}`} finding={finding} />
                      ))}
                    </ul>
                  )}
                </>
              )
              : (
                <Text size="sm">
                  Choose a file or paste its contents, and every problem is listed here with its line number.
                </Text>
              )}
            <MarketingToolDirectory current={PATH} />
          </MarketingToolPanel>
        </MarketingToolGrid>
      </MarketingToolSection>

      <MarketingToolDetails copy={copy} source="ics-validator" />
    </div>
  );
}
