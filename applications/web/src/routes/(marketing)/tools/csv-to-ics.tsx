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
import { convertCsvToIcs } from "@/utils/csv-to-ics";
import { downloadTextFile } from "@/utils/download-text-file";
import { useBrowserTimeZone } from "@/hooks/use-browser-time-zone";
import { pluralize } from "@/lib/pluralize";
import { marketingCopy } from "@/lib/marketing-copy";
import DownloadIcon from "lucide-react/dist/esm/icons/download";

const PATH = "/tools/csv-to-ics";
const copy = marketingCopy.csvToIcs;
const breadcrumbs = marketingToolBreadcrumbs("CSV to ICS Converter", PATH);
const ICS_PREVIEW_LENGTH = 4000;

export const Route = createFileRoute("/(marketing)/tools/csv-to-ics")({
  component: CsvToIcsPage,
  head: () => marketingToolHead(copy, PATH, breadcrumbs),
});

function icsFileNameFor(fileName: string | null): string {
  const base = fileName?.replace(/\.[^.]+$/, "").trim();
  return `${base || "events"}.ics`;
}

function CsvToIcsPage() {
  const [text, setText] = useState("");
  const [fileName, setFileName] = useState<string | null>(null);
  const timeZone = useBrowserTimeZone();

  const result = useMemo(() => {
    if (!text.trim() || !timeZone) return null;
    return convertCsvToIcs(text, {
      timeZone,
      stamp: new Date(),
      createUid: () => `${crypto.randomUUID()}@keeper.sh`,
    });
  }, [text, timeZone]);

  return (
    <div className="flex flex-col gap-6 py-16">
      <MarketingToolIntro copy={copy} breadcrumbs={breadcrumbs} />

      <MarketingToolSection>
        <MarketingToolGrid>
          <MarketingToolPanel>
            <MarketingToolFileInput
              id="csv-to-ics-source"
              title="The CSV file"
              accept=".csv,.tsv,.txt,text/csv"
              chooseLabel="Choose a CSV File"
              pasteLabel="Or paste the rows, header first"
              placeholder="Subject,Start Date,Start Time,End Date,End Time&#10;Planning,08/20/2026,9:00 AM,08/20/2026,10:30 AM"
              text={text}
              fileName={fileName}
              onChange={(nextText, nextFileName) => {
                setText(nextText);
                setFileName(nextFileName);
              }}
            >
              {timeZone && (
                <Text size="xs">Times without a Time Zone column are read as {timeZone}.</Text>
              )}
            </MarketingToolFileInput>
          </MarketingToolPanel>

          <MarketingToolPanel>
            <Heading3 as="h2">The ICS file</Heading3>
            {!result && (
              <Text size="sm">
                Choose a CSV or paste its rows, and the .ics file appears here, ready to download.
              </Text>
            )}
            {result && result.missingColumns.length > 0 && (
              <Text size="sm" tone="danger">
                The header row needs {result.missingColumns.join(" and ")}.
              </Text>
            )}
            {result && result.missingColumns.length === 0 && (
              <Text size="sm">
                {pluralize(result.eventCount, "event")} converted
                {result.problems.length > 0 ? `, ${pluralize(result.problems.length, "row")} left out` : ""}.
              </Text>
            )}
            {result && result.problems.length > 0 && (
              <ul className="flex flex-col gap-1 list-none max-h-48 overflow-auto">
                {result.problems.map((problem) => (
                  <li key={problem.row}>
                    <Text size="sm" tone="danger">Row {problem.row}: {problem.message}</Text>
                  </li>
                ))}
              </ul>
            )}
            {result?.calendar && (
              <>
                <pre className="max-h-96 overflow-auto rounded-xl border border-interactive-border bg-background p-4 text-xs text-foreground whitespace-pre-wrap break-all">
                  {result.calendar.slice(0, ICS_PREVIEW_LENGTH)}
                </pre>
                <MarketingToolActions>
                  <Button size="compact" onClick={() => result.calendar && downloadTextFile(result.calendar, icsFileNameFor(fileName), "text/calendar")}>
                    <ButtonIcon>
                      <DownloadIcon size={16} />
                    </ButtonIcon>
                    <ButtonText>Download {icsFileNameFor(fileName)}</ButtonText>
                  </Button>
                </MarketingToolActions>
              </>
            )}
            <MarketingToolDirectory current={PATH} />
          </MarketingToolPanel>
        </MarketingToolGrid>
      </MarketingToolSection>

      <MarketingToolDetails copy={copy} source="csv-to-ics" />
    </div>
  );
}
