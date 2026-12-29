import { ButtonText, ExternalLinkButton } from "@/components/ui/primitives/button";
import { Heading2 } from "@/components/ui/primitives/heading";
import { Text } from "@/components/ui/primitives/text";
import { resolvePathWithSearch, type StringSearchParams } from "@/lib/mcp-auth-flow";

interface SignUpsDisabledProps {
  authorizationSearch?: StringSearchParams;
}

export function SignUpsDisabled({ authorizationSearch }: SignUpsDisabledProps) {
  return (
    <>
      <div className="flex flex-col py-2">
        <Heading2 as="span" className="text-center">Sign-ups are disabled</Heading2>
        <Text size="sm" tone="muted" align="center">
          This instance isn't accepting new accounts. If you need one, contact whoever runs it.
        </Text>
      </div>
      <ExternalLinkButton
        href={resolvePathWithSearch("/login", authorizationSearch)}
        className="w-full justify-center"
        variant="border"
      >
        <ButtonText>Sign in</ButtonText>
      </ExternalLinkButton>
    </>
  );
}
