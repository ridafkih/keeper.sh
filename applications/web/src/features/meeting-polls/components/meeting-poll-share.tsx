import { useState, useSyncExternalStore } from "react";
import { Button, ButtonIcon } from "@/components/ui/primitives/button";
import { Input } from "@/components/ui/primitives/input";
import { Text } from "@/components/ui/primitives/text";
import { MarketingToolField } from "@/features/marketing/components/marketing-tool";
import { useCopiedState } from "@/hooks/use-copied-state";
import Check from "lucide-react/dist/esm/icons/check";
import Copy from "lucide-react/dist/esm/icons/copy";

function CopyStateIcon({ copied }: { copied: boolean }) {
  if (copied) {
    return <Check size={16} />;
  }
  return <Copy size={16} />;
}

const subscribeNever = () => () => {};
const readPageUrl = () => window.location.href;
const readNoUrl = () => "";

export function MeetingPollShare() {
  const url = useSyncExternalStore(subscribeNever, readPageUrl, readNoUrl);
  const [copyFailed, setCopyFailed] = useState(false);
  const { copied, markCopied } = useCopiedState();

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      setCopyFailed(true);
      return;
    }
    setCopyFailed(false);
    markCopied();
  };

  return (
    <MarketingToolField htmlFor="poll-share-link" label="Share this link">
      <div className="flex gap-1.5">
        <Input id="poll-share-link" readOnly value={url} className="text-sm" />
        <Button
          type="button"
          variant="border"
          className="shrink-0 aspect-square"
          onClick={() => { void handleCopy(); }}
          aria-label="Copy the poll link"
        >
          <ButtonIcon>
            <CopyStateIcon copied={copied} />
          </ButtonIcon>
        </Button>
      </div>
      {copyFailed && <Text size="xs" tone="danger">The link couldn't be copied. Select it to copy it.</Text>}
    </MarketingToolField>
  );
}
