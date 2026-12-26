import type { ReadOnlyFamily } from "./refusal";
import { ReadOnlyTransportRefusal } from "./refusal";
import { approvedCall, bodyToSend, requestedCall } from "./request";

type ReadOnlySend = (url: string, init: RequestInit) => Promise<Response>;

interface ReadOnlyTransportOptions {
  readonly family: ReadOnlyFamily;
  readonly origin: string;
  readonly send: ReadOnlySend;
}

const webProtocols = new Set(["http:", "https:"]);
const notModified = 304;

const usableOrigin = (family: ReadOnlyFamily, origin: string): string => {
  const parsed = URL.parse(origin);
  if (parsed === null || !webProtocols.has(parsed.protocol)) {
    throw new ReadOnlyTransportRefusal(family, "originNotUsable");
  }
  return parsed.origin;
};

const leadsElsewhere = (response: Response, allowedOrigin: string): boolean =>
  response.redirected ||
  response.type === "opaqueredirect" ||
  (response.status >= 300 && response.status < 400 && response.status !== notModified) ||
  (response.url !== "" && URL.parse(response.url)?.origin !== allowedOrigin);

const discardBody = async (response: Response): Promise<void> => {
  try {
    await response.body?.cancel();
  } catch {
    return globalThis.undefined;
  }
};

const noPreconnect = (): void => globalThis.undefined;

const createReadOnlyTransport = (options: ReadOnlyTransportOptions): typeof fetch => {
  const { family, send } = options;
  const allowedOrigin = usableOrigin(family, options.origin);

  const readOnlyFetch = async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const call = requestedCall(input, init);
    const approved = approvedCall(family, allowedOrigin, call);
    const response = await send(approved.url, {
      method: approved.method,
      headers: call.initHeaders ?? call.requestHeaders,
      body: await bodyToSend(call),
      signal: call.signal,
      redirect: "manual",
    });
    if (leadsElsewhere(response, allowedOrigin)) {
      await discardBody(response);
      throw new ReadOnlyTransportRefusal(family, "redirected");
    }
    return response;
  };

  return Object.assign(readOnlyFetch, { preconnect: noPreconnect });
};

export { createReadOnlyTransport };
export type { ReadOnlySend, ReadOnlyTransportOptions };
