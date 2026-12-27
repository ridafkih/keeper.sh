import { useSyncExternalStore } from "react";

const subscribe = () => () => {};
const browserTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const serverTimeZone = () => null;

export const useBrowserTimeZone = (): string | null =>
  useSyncExternalStore(subscribe, browserTimeZone, serverTimeZone);
