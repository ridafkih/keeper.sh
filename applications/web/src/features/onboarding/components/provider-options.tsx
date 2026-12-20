import MoreHorizontal from "lucide-react/dist/esm/icons/ellipsis";
import {
  NavigationMenu,
  NavigationMenuLinkItem,
  NavigationMenuItemIcon,
  NavigationMenuItemLabel,
  NavigationMenuItemTrailing,
} from "@/components/ui/composites/navigation-menu/navigation-menu-items";
import { ProviderIcon } from "@/components/ui/primitives/provider-icon";
import { PremiumGate } from "@/components/ui/primitives/menu-hint";
import { useEntitlements, canAddMore } from "@/hooks/use-entitlements";
import { track, ANALYTICS_EVENTS } from "@/lib/analytics";

const COMMON_PROVIDERS = [
  { label: "Google Calendar", path: "/dashboard/connect/google", provider: "google" },
  { label: "Outlook or Microsoft 365", path: "/dashboard/connect/outlook", provider: "outlook" },
  { label: "iCloud", path: "/dashboard/connect/apple", provider: "icloud" },
] as const;

interface ProviderOptionsProps {
  step: string;
  includeCalendarLinks?: boolean;
}

function resolveOtherProvidersLabel(includeCalendarLinks: boolean): string {
  if (includeCalendarLinks) return "Fastmail, CalDAV or a calendar link";
  return "Fastmail or CalDAV";
}

export function ProviderOptions({ step, includeCalendarLinks = true }: ProviderOptionsProps) {
  const { data: entitlements } = useEntitlements();
  const atLimit = !canAddMore(entitlements?.accounts);
  const choose = (provider: string) => {
    track(ANALYTICS_EVENTS.onboarding_provider_chosen, { onboarding_step: step, provider_name: provider });
  };

  return (
    <PremiumGate limit="accounts" locked={atLimit} hint="The free plan includes 2 calendar accounts.">
      <NavigationMenu>
        {COMMON_PROVIDERS.map(({ label, path, provider }) => (
          <div key={provider} onClickCapture={() => choose(provider)}>
            <NavigationMenuLinkItem to={path} disabled={atLimit}>
              <NavigationMenuItemIcon>
                <ProviderIcon provider={provider} />
              </NavigationMenuItemIcon>
              <NavigationMenuItemLabel>{label}</NavigationMenuItemLabel>
              <NavigationMenuItemTrailing />
            </NavigationMenuLinkItem>
          </div>
        ))}
      </NavigationMenu>
      <NavigationMenu>
        <div onClickCapture={() => choose("other")}>
          <NavigationMenuLinkItem to="/dashboard/connect" disabled={atLimit}>
            <NavigationMenuItemIcon>
              <MoreHorizontal size={15} />
            </NavigationMenuItemIcon>
            <NavigationMenuItemLabel>{resolveOtherProvidersLabel(includeCalendarLinks)}</NavigationMenuItemLabel>
            <NavigationMenuItemTrailing />
          </NavigationMenuLinkItem>
        </div>
      </NavigationMenu>
    </PremiumGate>
  );
}
