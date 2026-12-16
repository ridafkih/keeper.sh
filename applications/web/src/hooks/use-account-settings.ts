import useSWR from "swr";
import { apiFetch, fetcher } from "@/lib/fetcher";

export type WeekStartsOn = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export interface AccountSettings {
  agentFeedbackEnabled: boolean;
  weekStartsOn: WeekStartsOn;
}

const ACCOUNT_SETTINGS_URL = "/api/account/settings";

const saveAccountSettings = async (patch: Partial<AccountSettings>): Promise<AccountSettings> => {
  const response = await apiFetch(ACCOUNT_SETTINGS_URL, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
  return response.json();
};

export const useAccountSettings = () => {
  const { data, mutate } = useSWR<AccountSettings>(ACCOUNT_SETTINGS_URL, fetcher);

  const patchSettings = (patch: Partial<AccountSettings>) => {
    if (!data) return;
    const optimistic = { ...data, ...patch };
    void mutate(saveAccountSettings(patch), {
      optimisticData: optimistic,
      rollbackOnError: true,
      revalidate: false,
    });
  };

  const setAgentFeedbackEnabled = (agentFeedbackEnabled: boolean) => {
    patchSettings({ agentFeedbackEnabled });
  };

  const setWeekStartsOn = (weekStartsOn: WeekStartsOn) => {
    patchSettings({ weekStartsOn });
  };

  return { settings: data, setAgentFeedbackEnabled, setWeekStartsOn };
};
