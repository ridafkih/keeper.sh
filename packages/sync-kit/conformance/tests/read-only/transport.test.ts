import { describe, expect, test } from "vitest";
import { createReadOnlyTransport, ReadOnlyTransportRefusal } from "../../src";
import type { ReadOnlyFamily, ReadOnlyRefusalReason } from "../../src";

interface SentCall {
  readonly url: string;
  readonly init: RequestInit;
}

interface AttemptedRequest {
  readonly name: string;
  readonly family: ReadOnlyFamily;
  readonly input: () => string | URL | Request;
  readonly init?: RequestInit;
}

interface AllowedRequest extends AttemptedRequest {
  readonly method: string;
}

interface RefusedRequest extends AttemptedRequest {
  readonly reason: ReadOnlyRefusalReason;
}

const origin = "https://calendar.example.test";
const target = `${origin}/private-owner/events?pageToken=secret-token`;

const answering = (response: () => Response) => {
  const sent: SentCall[] = [];
  const send = (url: string, init: RequestInit): Promise<Response> => {
    sent.push({ url, init });
    return Promise.resolve(response());
  };
  return { sent, send };
};

const accepting = () => answering(() => new Response("read"));

const failureOf = async (attempt: Promise<Response>): Promise<unknown> => {
  try {
    await attempt;
    return null;
  } catch (error) {
    return error;
  }
};

const refusal = (family: ReadOnlyFamily, reason: ReadOnlyRefusalReason) => ({
  name: "ReadOnlyTransportRefusal",
  family,
  reason,
});

const allowed: readonly AllowedRequest[] = [
  { name: "google defaults to GET", family: "google", input: () => target, method: "GET" },
  { name: "google GET in init", family: "google", input: () => new URL(target), init: { method: "GET" }, method: "GET" },
  { name: "microsoft GET in a Request", family: "microsoft", input: () => new Request(target), method: "GET" },
  { name: "microsoft GET in both", family: "microsoft", input: () => new Request(target), init: { method: "get" }, method: "GET" },
  { name: "caldav OPTIONS", family: "caldav", input: () => target, init: { method: "OPTIONS" }, method: "OPTIONS" },
  { name: "caldav PROPFIND", family: "caldav", input: () => target, init: { method: "PROPFIND", body: "<propfind/>" }, method: "PROPFIND" },
  { name: "caldav REPORT in lower case", family: "caldav", input: () => target, init: { method: "report", body: "<report/>" }, method: "REPORT" },
];

const writingMethods = ["POST", "PUT", "PATCH", "DELETE", "patch"];
const caldavOnlyRefusals = ["GET", "HEAD", "PROPPATCH", "MKCALENDAR", "MKCOL", "MOVE", "COPY", "LOCK", "ACL"];

const refusedMethods: readonly RefusedRequest[] = [
  ...(["google", "microsoft", "caldav"] as const).flatMap((family) =>
    writingMethods.flatMap((method): readonly RefusedRequest[] => [
      { name: `${family} ${method} in init`, family, input: () => target, init: { method }, reason: "methodNotAllowed" },
      { name: `${family} ${method} in a Request`, family, input: () => new Request(target, { method }), reason: "methodNotAllowed" },
    ]),
  ),
  ...(["google", "microsoft"] as const).flatMap((family) =>
    ["HEAD", "OPTIONS", "PROPFIND", "REPORT"].map(
      (method): RefusedRequest => ({ name: `${family} ${method}`, family, input: () => target, init: { method }, reason: "methodNotAllowed" }),
    ),
  ),
  ...caldavOnlyRefusals.map(
    (method): RefusedRequest => ({ name: `caldav ${method}`, family: "caldav", input: () => target, init: { method }, reason: "methodNotAllowed" }),
  ),
  { name: "caldav without a method", family: "caldav", input: () => target, reason: "methodNotAllowed" },
];

const refusedShapes: readonly RefusedRequest[] = [
  { name: "a POST Request relabelled GET by init", family: "google", input: () => new Request(target, { method: "POST" }), init: { method: "GET" }, reason: "methodsDisagree" },
  { name: "a GET Request relabelled DELETE by init", family: "microsoft", input: () => new Request(target), init: { method: "DELETE" }, reason: "methodsDisagree" },
  { name: "two allowed methods that disagree", family: "caldav", input: () => new Request(target, { method: "OPTIONS" }), init: { method: "PROPFIND" }, reason: "methodsDisagree" },
  ...["X-HTTP-Method-Override", "x-http-method", "X-Method-Override"].flatMap((header): readonly RefusedRequest[] => [
    { name: `${header} in init`, family: "google", input: () => target, init: { headers: { [header]: "DELETE" } }, reason: "methodOverride" },
    { name: `${header} in a Request`, family: "microsoft", input: () => new Request(target, { headers: { [header]: "GET" } }), reason: "methodOverride" },
    { name: `${header} in a Request hidden by init headers`, family: "microsoft", input: () => new Request(target, { headers: { [header]: "PATCH" } }), init: { headers: {} }, reason: "methodOverride" },
    { name: `${header} on REPORT`, family: "caldav", input: () => target, init: { method: "REPORT", headers: [[header, "PUT"]] }, reason: "methodOverride" },
  ]),
  { name: "a method override in the query", family: "google", input: () => `${origin}/events?%24httpMethod=DELETE`, reason: "methodOverride" },
  { name: "a body on GET", family: "google", input: () => target, init: { body: "{}" }, reason: "bodyOnGet" },
  { name: "an empty body on GET", family: "microsoft", input: () => new Request(target), init: { body: "" }, reason: "bodyOnGet" },
  { name: "another host", family: "google", input: () => "https://other.example.test/events", reason: "otherOrigin" },
  { name: "another host in a Request", family: "microsoft", input: () => new Request("https://other.example.test/events"), reason: "otherOrigin" },
  { name: "the allowed origin as a user name", family: "google", input: () => "https://calendar.example.test@other.example.test/", reason: "otherOrigin" },
  { name: "the allowed origin as a prefix", family: "google", input: () => `${origin}.other.test/`, reason: "otherOrigin" },
  { name: "another port", family: "caldav", input: () => `${origin}:8443/`, init: { method: "REPORT" }, reason: "otherOrigin" },
  { name: "another scheme", family: "caldav", input: () => target.replace("https:", "http:"), init: { method: "REPORT" }, reason: "otherOrigin" },
  { name: "a relative url", family: "google", input: () => "/events", reason: "urlNotUsable" },
];

describe("a read-only transport", () => {
  test.each(allowed)("sends $name", async ({ family, input, init, method }) => {
    const { sent, send } = accepting();

    const response = await createReadOnlyTransport({ family, origin, send })(input(), init);

    expect(await response.text()).toBe("read");
    expect(sent).toHaveLength(1);
    expect(sent.at(0)).toMatchObject({ url: target, init: { method, redirect: "manual" } });
  });

  test.each([...refusedMethods, ...refusedShapes])(
    "refuses $name before anything is sent",
    async ({ family, input, init, reason }) => {
      const { sent, send } = accepting();

      const failure = await failureOf(createReadOnlyTransport({ family, origin, send })(input(), init));

      expect(failure).toBeInstanceOf(ReadOnlyTransportRefusal);
      expect(failure).toMatchObject(refusal(family, reason));
      expect(sent).toEqual([]);
    },
  );

  test("a refusal names neither the address nor the token it was asked to carry", async () => {
    const { send } = accepting();
    const transport = createReadOnlyTransport({ family: "google", origin, send });

    const failure = await failureOf(
      transport(target, { method: "DELETE", headers: { authorization: "Bearer secret-token" } }),
    );

    expect(String(failure)).toBe(
      "ReadOnlyTransportRefusal: the read-only google transport refused a request: methodNotAllowed",
    );
  });

  test("the headers, body and signal of a Request reach the sender", async () => {
    const { sent, send } = accepting();
    const controller = new AbortController();
    const transport = createReadOnlyTransport({ family: "caldav", origin, send });

    await transport(
      new Request(target, {
        method: "REPORT",
        body: "<report/>",
        headers: { depth: "1" },
        signal: controller.signal,
      }),
    );
    controller.abort();

    const init = sent.at(0)?.init;
    expect(new Headers(init?.headers).get("depth")).toBe("1");
    expect(await new Response(init?.body).text()).toBe("<report/>");
    expect(init?.signal?.aborted).toBe(true);
  });

  test("init replaces the headers and body of a Request as fetch does", async () => {
    const { sent, send } = accepting();
    const transport = createReadOnlyTransport({ family: "caldav", origin, send });

    await transport(
      new Request(target, { method: "REPORT", body: "<old/>", headers: { depth: "1" } }),
      { body: "<new/>", headers: { prefer: "return=minimal" } },
    );

    const init = sent.at(0)?.init;
    expect([...new Headers(init?.headers).keys()]).toEqual(["prefer"]);
    expect(init?.body).toBe("<new/>");
  });

  test("a caller cannot turn redirects back on or route through a proxy", async () => {
    const { sent, send } = accepting();
    const transport = createReadOnlyTransport({ family: "google", origin, send });

    const rerouted = {
      redirect: "follow",
      proxy: "https://other.example.test",
      unix: "/tmp/other.sock",
    } as const;

    await transport(target, rerouted);

    expect(sent.at(0)?.init.redirect).toBe("manual");
    expect(sent.at(0)?.init).not.toHaveProperty("proxy");
    expect(sent.at(0)?.init).not.toHaveProperty("unix");
  });

  test("a method that changes between readings is sent as it was judged", async () => {
    const { sent, send } = accepting();
    const readings = ["GET", "DELETE", "DELETE"];
    const shifting: RequestInit = {
      get method() {
        return readings.shift() ?? "DELETE";
      },
    };

    await createReadOnlyTransport({ family: "google", origin, send })(target, shifting);

    expect(sent.at(0)?.init.method).toBe("GET");
  });

  test.each([301, 302, 303, 307, 308])("refuses a %i redirect even to the same origin", async (status) => {
    const { sent, send } = answering(() => new Response(null, { status, headers: { location: target } }));

    const failure = await failureOf(createReadOnlyTransport({ family: "google", origin, send })(target));

    expect(failure).toMatchObject(refusal("google", "redirected"));
    expect(sent).toHaveLength(1);
  });

  test.each([
    { name: "says it was redirected", property: "redirected", value: true },
    { name: "is an opaque redirect", property: "type", value: "opaqueredirect" },
    { name: "came from another origin", property: "url", value: "https://other.example.test/" },
  ])("refuses a response that $name", async ({ property, value }) => {
    const { send } = answering(() => Object.defineProperty(new Response("read"), property, { value }));

    const failure = await failureOf(createReadOnlyTransport({ family: "microsoft", origin, send })(target));

    expect(failure).toMatchObject(refusal("microsoft", "redirected"));
  });

  test.each([304, 401, 410, 429, 503])("passes a %i answer through untouched", async (status) => {
    const { send } = answering(() => new Response(null, { status }));

    const response = await createReadOnlyTransport({ family: "google", origin, send })(target);

    expect(response.status).toBe(status);
  });

  test("a failure of the sender reaches the caller unchanged", async () => {
    const broken = new Error("socket closed");
    const send = (): Promise<Response> => Promise.reject(broken);

    const failure = await failureOf(createReadOnlyTransport({ family: "google", origin, send })(target));

    expect(failure).toBe(broken);
  });

  test("preconnecting opens nothing", () => {
    const { sent, send } = accepting();

    createReadOnlyTransport({ family: "caldav", origin, send }).preconnect("https://other.example.test");

    expect(sent).toEqual([]);
  });

  test.each(["", "calendar.example.test", "file:///calendars", "data:text/plain,x"])(
    "cannot be built for the origin %j",
    (unusable) => {
      const { send } = accepting();

      expect(() => createReadOnlyTransport({ family: "google", origin: unusable, send })).toThrow(
        "originNotUsable",
      );
    },
  );
});
