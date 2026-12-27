import type { MessageChannelPort } from "./host-bridge";

const createWindowPort = (): MessageChannelPort => ({
  listen: (handler) => {
    const handleMessageEvent = (event: MessageEvent) => {
      if (event.source === window.parent) {
        handler(event.data);
      }
    };
    window.addEventListener("message", handleMessageEvent);
    return () => {
      window.removeEventListener("message", handleMessageEvent);
    };
  },
  send: (message) => {
    window.parent.postMessage(message, "*");
  },
});

export { createWindowPort };
