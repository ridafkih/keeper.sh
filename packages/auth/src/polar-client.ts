import { Polar } from "@polar-sh/sdk";
import { HTTPClient } from "@polar-sh/sdk/lib/http";

const POLAR_API_VERSION = "2026-10";
const POLAR_VERSION_HEADER = "Polar-Version";

interface PolarClientOptions {
  accessToken: string;
  server: "sandbox" | "production";
  fetcher?: (input: Request) => Promise<Response>;
}

const createPolarClient = ({ accessToken, server, fetcher }: PolarClientOptions): Polar => {
  const httpClient = new HTTPClient({ fetcher });
  httpClient.addHook("beforeRequest", (request) => {
    const versioned = new Request(request);
    versioned.headers.set(POLAR_VERSION_HEADER, POLAR_API_VERSION);
    return versioned;
  });
  return new Polar({ accessToken, httpClient, server });
};

export { POLAR_API_VERSION, POLAR_VERSION_HEADER, createPolarClient };
