import { useMemo, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { Heading3 } from "@/components/ui/primitives/heading";
import { Text } from "@/components/ui/primitives/text";
import { Button, ButtonIcon, ButtonText } from "@/components/ui/primitives/button";
import {
  MarketingToolActions,
  MarketingToolGrid,
  MarketingToolPanel,
  MarketingToolSection,
} from "@/features/marketing/components/marketing-tool";
import {
  MarketingToolDetails,
  MarketingToolDirectory,
  MarketingToolFileInput,
  MarketingToolIntro,
} from "@/features/marketing/components/marketing-tool-page";
import { marketingToolBreadcrumbs, marketingToolHead } from "@/features/marketing/tool-page-head";
import { parseIcsFile } from "@/utils/ics";
import { icsEventsToCsv } from "@/utils/ics-to-csv";
import { downloadTextFile } from "@/utils/download-text-file";
import { pluralize } from "@/lib/pluralize";
import { marketingCopy } from "@/lib/marketing-copy";
import DownloadIcon from "lucide-react/dist/esm/icons/download";

const PATH = "/tools/ics-to-csv";
const copy = marketingCopy.icsToCsv;
const breadcrumbs = marketingToolBreadcrumbs("ICS to CSV Converter", PATH);
const CSV_PREVIEW_LENGTH = 4000;

export const Route = createFileRoute("/(marketing)/tools/ics-to-csv")({
  component: IcsToCsvPage,
  head: () => marketingToolHead(copy, PATH, breadcrumbs),
});

function csvFileName(fileName: string | null): string {
  const base = fileName?.replace(/\.[^.]+$/, "").trim();
  return `${base || "calendar"}.csv`;
}

function IcsToCsvPage() {
  const [text, setText] = useState("");
  const [fileName, setFileName] = useState<string | null>(null);

  const parsed = useMemo(() => (text.trim() ? parseIcsFile(text) : null), [text]);
  const csv = useMemo(() => {
    if (!parsed || parsed.errors.length > 0 || parsed.events.length === 0) return null;
    return icsEventsToCsv(parsed.events, Intl.DateTimeFormat().resolvedOptions().timeZone);
  }, [parsed]);

  return (
    <div className="flex flex-col gap-6 py-16">
      <MarketingToolIntro copy={copy} breadcrumbs={breadcrumbs} />

      <MarketingToolSection>
        <MarketingToolGrid>
          <MarketingToolPanel>
            <MarketingToolFileInput
              id="ics-to-csv-source"
              title="The ICS file"
              accept=".ics,.ical,.icalendar,text/calendar"
              chooseLabel="Choose an ICS File"
              pasteLabel="Or paste the file contents"
              placeholder="BEGIN:VCALENDAR&#10;VERSION:2.0&#10;..."
              text={text}
              fileName={fileName}
              onChange={(nextText, nextFileName) => {
                setText(nextText);
                setFileName(nextFileName);
              }}
            />
          </MarketingToolPanel>

          <MarketingToolPanel>
            <Heading3 as="h2">The CSV</Heading3>
            {!parsed && (
              <Text size="sm">
                Choose a file or paste its contents, and the CSV appears here, ready to download.
              </Text>
            )}
            {parsed?.errors.map((error) => (
              <Text key={error} size="sm" tone="danger">{error}</Text>
            ))}
            {parsed && parsed.errors.length === 0 && parsed.events.length === 0 && (
              <Text size="sm">The file holds no events.</Text>
            )}
            {csv && parsed && (
              <>
                <Text size="sm">{pluralize(parsed.events.length, "event")}, one row each.</Text>
                <pre className="max-h-96 overflow-auto rounded-xl border border-interactive-border bg-background p-4 text-xs text-foreground whitespace-pre">
                  {csv.slice(0, CSV_PREVIEW_LENGTH)}
                </pre>
                <MarketingToolActions>
                  <Button size="compact" onClick={() => downloadTextFile(csv, csvFileName(fileName), "text/csv;charset=utf-8")}>
                    <ButtonIcon>
                      <DownloadIcon size={16} />
                    </ButtonIcon>
                    <ButtonText>Download {csvFileName(fileName)}</ButtonText>
                  </Button>
                </MarketingToolActions>
              </>
            )}
            <MarketingToolDirectory current={PATH} />
          </MarketingToolPanel>
        </MarketingToolGrid>
      </MarketingToolSection>

      <MarketingToolDetails copy={copy} source="ics-to-csv" />
    </div>
  );
}
