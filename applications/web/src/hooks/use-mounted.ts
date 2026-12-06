import { useSyncExternalStore } from "react";

const subscribeNever = () => () => {};
const isClient = () => true;
const isServer = () => false;

export function useMounted(): boolean {
  return useSyncExternalStore(subscribeNever, isClient, isServer);
}
