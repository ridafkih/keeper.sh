import type { ReadOnlyFamily, ReadOnlyRefusalReason } from "./refusal";
import { ReadOnlyTransportRefusal } from "./refusal";

interface RequestedCall {
  readonly url: string;
  readonly requestMethod: string | null;
  readonly initMethod: string | null;
  readonly requestHeaders: Headers;
  readonly initHeaders: Headers | null;
  readonly requestWithBody: Request | null;
  readonly initBody: RequestInit["body"];
  readonly signal: AbortSignal | null;
}

interface ApprovedCall {
  readonly url: string;
  readonly method: string;
}

const allowedMethods: Readonly<Record<ReadOnlyFamily, readonly string[]>> = {
  google: ["GET"],
  microsoft: ["GET"],
  caldav: ["OPTIONS", "PROPFIND", "REPORT"],
};

const overrideHeaders = ["x-http-method-override", "x-http-method", "x-method-override"];
const overrideParameters = new Set(["$httpmethod", "$httpheaders", "_method"]);

const upperCased = (method: string | undefined): string | null => method?.toUpperCase() ?? null;

const headersIn = (headers: RequestInit["headers"]): Headers | null => {
  if (!headers) {
    return null;
  }
  return new Headers(headers);
};

const whenCarryingBody = (request: Request): Request | null => {
  if (request.body === null) {
    return null;
  }
  return request;
};

const requestedCall = (input: string | URL | Request, init: RequestInit = {}): RequestedCall => {
  const { method, headers, body, signal } = init;
  const fromInit = {
    initMethod: upperCased(method),
    initHeaders: headersIn(headers),
    initBody: body,
  };
  if (!(input instanceof Request)) {
    return {
      ...fromInit,
      url: String(input),
      requestMethod: null,
      requestHeaders: new Headers(),
      requestWithBody: null,
      signal: signal ?? null,
    };
  }
  return {
    ...fromInit,
    url: input.url,
    requestMethod: upperCased(input.method),
    requestHeaders: new Headers(input.headers),
    requestWithBody: whenCarryingBody(input),
    signal: signal ?? input.signal,
  };
};

const carriesBody = (call: RequestedCall): boolean =>
  call.requestWithBody !== null || (call.initBody ?? null) !== null;

const overridesMethod = (call: RequestedCall, url: URL): boolean =>
  overrideHeaders.some(
    (name) => call.requestHeaders.has(name) || call.initHeaders?.has(name) === true,
  ) || [...url.searchParams.keys()].some((name) => overrideParameters.has(name.toLowerCase()));

const approvedCall = (
  family: ReadOnlyFamily,
  allowedOrigin: string,
  call: RequestedCall,
): ApprovedCall => {
  const refuse = (reason: ReadOnlyRefusalReason): never => {
    throw new ReadOnlyTransportRefusal(family, reason);
  };
  const url = URL.parse(call.url) ?? refuse("urlNotUsable");
  if (url.origin !== allowedOrigin) {
    return refuse("otherOrigin");
  }
  if (
    call.requestMethod !== null &&
    call.initMethod !== null &&
    call.requestMethod !== call.initMethod
  ) {
    return refuse("methodsDisagree");
  }
  const method = call.initMethod ?? call.requestMethod ?? "GET";
  if (!allowedMethods[family].includes(method)) {
    return refuse("methodNotAllowed");
  }
  if (overridesMethod(call, url)) {
    return refuse("methodOverride");
  }
  if (method === "GET" && carriesBody(call)) {
    return refuse("bodyOnGet");
  }
  return { url: url.href, method };
};

const bodyToSend = (call: RequestedCall): RequestInit["body"] | Promise<ArrayBuffer> => {
  if ((call.initBody ?? null) !== null || call.requestWithBody === null) {
    return call.initBody ?? null;
  }
  return call.requestWithBody.arrayBuffer();
};

export { approvedCall, bodyToSend, requestedCall };
