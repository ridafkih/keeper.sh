import { useRef, type ReactNode } from "react";
import { Heading1, Heading2, Heading3 } from "@/components/ui/primitives/heading";
import { Text } from "@/components/ui/primitives/text";
import { Button, ButtonIcon, ButtonText } from "@/components/ui/primitives/button";
import { Collapsible } from "@/components/ui/primitives/collapsible";
import { TextLink } from "@/components/ui/primitives/text-link";
import { Breadcrumb } from "@/components/ui/primitives/breadcrumb";
import {
  MarketingFaqItem,
  MarketingFaqList,
  MarketingFaqQuestion,
  MarketingFaqSection,
} from "@/features/marketing/components/marketing-faq";
import {
  MarketingToolActions,
  MarketingToolCta,
  MarketingToolField,
  MarketingToolSection,
  MarketingToolSyncGuides,
} from "@/features/marketing/components/marketing-tool";
import { MARKETING_TOOLS, type MarketingToolPath } from "@/features/marketing/tool-directory";
import type { ToolPageCopy } from "@/lib/marketing-content";
import type { BreadcrumbTrailItem } from "@/lib/seo";
import UploadIcon from "lucide-react/dist/esm/icons/upload";

type MarketingToolIntroProps = {
  copy: ToolPageCopy;
  breadcrumbs: BreadcrumbTrailItem[];
};

export function MarketingToolIntro({ copy, breadcrumbs }: MarketingToolIntroProps) {
  return (
    <>
      <Breadcrumb items={breadcrumbs} />
      <header className="flex flex-col gap-1.5">
        <Heading1>{copy.header.heading}</Heading1>
        <Text size="base" tone="muted" className="max-w-[64ch] leading-6">
          {copy.seo.description}
        </Text>
      </header>
    </>
  );
}

export function MarketingToolDirectory({ current }: { current: MarketingToolPath }) {
  const others = MARKETING_TOOLS.filter((tool) => tool.path !== current);

  return (
    <div className="flex flex-col gap-1">
      <Text size="sm">More calendar file tools:</Text>
      <ul className="flex flex-col gap-1 list-none">
        {others.map((tool) => (
          <li key={tool.path}>
            <TextLink to={tool.path} align="left" size="sm">{tool.label}</TextLink>
          </li>
        ))}
      </ul>
    </div>
  );
}

type MarketingToolDetailsProps = {
  copy: ToolPageCopy;
  source: string;
};

export function MarketingToolDetails({ copy, source }: MarketingToolDetailsProps) {
  return (
    <>
      <MarketingToolSection>
        <Heading2>{copy.explainer.heading}</Heading2>
        <Text size="sm" tone="muted" className="mt-2 max-w-[64ch]">
          {copy.explainer.body}
        </Text>
      </MarketingToolSection>

      {copy.syncGuides && <MarketingToolSyncGuides {...copy.syncGuides} />}

      <MarketingFaqSection>
        <Heading2 className="text-center">{copy.faq.heading}</Heading2>
        <MarketingFaqList>
          {copy.faq.items.map((item) => (
            <MarketingFaqItem key={item.question}>
              <Collapsible trigger={<MarketingFaqQuestion>{item.question}</MarketingFaqQuestion>}>
                <Text size="sm" tone="muted">{item.answer}</Text>
              </Collapsible>
            </MarketingFaqItem>
          ))}
        </MarketingFaqList>
      </MarketingFaqSection>

      <MarketingToolCta title={copy.cta.title} body={copy.cta.body} source={source} />
    </>
  );
}

type MarketingToolFileInputProps = {
  id: string;
  title: string;
  accept: string;
  chooseLabel: string;
  pasteLabel: string;
  placeholder: string;
  text: string;
  fileName: string | null;
  onChange: (text: string, fileName: string | null, source: MarketingToolTextSource) => void;
  children?: ReactNode;
};

export type MarketingToolTextSource = "file" | "typed";

export function MarketingToolFileInput({
  id,
  title,
  accept,
  chooseLabel,
  pasteLabel,
  placeholder,
  text,
  fileName,
  onChange,
  children,
}: MarketingToolFileInputProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleFileChange = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    onChange(await file.text(), file.name, "file");
  };

  const handleClear = () => {
    onChange("", null, "typed");
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  return (
    <>
      <Heading3 as="h2">{title}</Heading3>
      <MarketingToolActions>
        <input
          ref={fileInputRef}
          type="file"
          accept={accept}
          className="sr-only"
          onChange={(event) => handleFileChange(event.target.files)}
        />
        <Button size="compact" onClick={() => fileInputRef.current?.click()}>
          <ButtonIcon>
            <UploadIcon size={16} />
          </ButtonIcon>
          <ButtonText>{chooseLabel}</ButtonText>
        </Button>
        {text && (
          <Button size="compact" variant="border" onClick={handleClear}>
            <ButtonText>Clear</ButtonText>
          </Button>
        )}
      </MarketingToolActions>
      <MarketingToolField
        htmlFor={id}
        label={pasteLabel}
        hint={fileName ? `Loaded from ${fileName}.` : undefined}
      >
        <textarea
          id={id}
          value={text}
          onChange={(event) => onChange(event.target.value, fileName, "typed")}
          rows={14}
          placeholder={placeholder}
          spellCheck={false}
          className="w-full rounded-xl border border-interactive-border bg-background px-4 py-2.5 text-foreground font-mono text-xs tracking-tight placeholder:text-foreground-muted resize-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
      </MarketingToolField>
      {children}
    </>
  );
}
