import { getProvider } from "@keeper.sh/calendar";
import { redactFeedAccount } from "@/utils/source-url";
import type { AccountDisplayInput } from "@/utils/source-url";

const toNonEmptyValue = (value: string | null | undefined): string | null => {
  if (typeof value !== "string") {
    return null;
  }

  const normalizedValue = value.trim();
  if (normalizedValue.length > 0) {
    return normalizedValue;
  }

  return null;
};

const getProviderName = (providerId: string): string =>
  toNonEmptyValue(getProvider(providerId)?.name) ?? providerId;

const getProviderIcon = (providerId: string): string | null =>
  toNonEmptyValue(getProvider(providerId)?.icon);

const getAccountIdentifier = (input: AccountDisplayInput): string | null =>
  toNonEmptyValue(input.email)
  ?? toNonEmptyValue(input.accountIdentifier)
  ?? toNonEmptyValue(input.displayName);

const withProviderMetadata = <DisplayValue extends { provider: string }>(value: DisplayValue): DisplayValue & {
  providerName: string;
  providerIcon: string | null;
} => ({
  ...value,
  providerName: getProviderName(value.provider),
  providerIcon: getProviderIcon(value.provider),
});

const withAccountDisplay = <DisplayValue extends AccountDisplayInput>(value: DisplayValue) => {
  const account = redactFeedAccount(value);
  const identifier = getAccountIdentifier(account);
  return {
    ...withProviderMetadata(account),
    accountIdentifier: identifier,
    accountLabel: identifier ?? getProviderName(value.provider),
  };
};

export { withProviderMetadata, withAccountDisplay };
