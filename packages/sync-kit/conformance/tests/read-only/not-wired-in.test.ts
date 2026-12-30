import { Glob } from "bun";
import { describe, expect, test } from "vitest";

const repositoryRoot = new URL("../../../../../", import.meta.url).pathname;
const importOfConformance =
  /(?:from|import|require|mock)\s*\(?\s*["'](?:@keeper\.sh\/sync-conformance|[^"']*sync-kit\/conformance)/;
const generatedDirectory = /(?:^|\/)(?:node_modules|dist|\.turbo)\//;

const productionFiles = async (pattern: string): Promise<readonly string[]> => {
  const found: string[] = [];
  for (const directory of ["services", "packages/sync"]) {
    for await (const relative of new Glob(pattern).scan({ cwd: `${repositoryRoot}${directory}` })) {
      if (!generatedDirectory.test(relative)) {
        found.push(`${directory}/${relative}`);
      }
    }
  }
  return found;
};

const filesWhere = async (
  files: readonly string[],
  matches: (text: string) => boolean,
): Promise<readonly string[]> => {
  const judged = await Promise.all(
    files.map(async (file) => ({
      file,
      matched: matches(await Bun.file(`${repositoryRoot}${file}`).text()),
    })),
  );
  return judged.filter(({ matched }) => matched).map(({ file }) => file);
};

describe("the read-only transport stays out of production", () => {
  test.each([
    'import { createReadOnlyTransport } from "@keeper.sh/sync-conformance";',
    'await import("@keeper.sh/sync-conformance")',
    'import "../../../packages/sync-kit/conformance/src";',
  ])("the guard recognises %s", (statement) => {
    expect(importOfConformance.test(statement)).toBe(true);
  });

  test("no file under services or packages/sync imports the conformance package", async () => {
    const files = await productionFiles("**/*.{ts,tsx,js,mjs,cjs}");

    expect(await filesWhere(files, (text) => importOfConformance.test(text))).toEqual([]);
    expect(files).toContain("services/worker/src/processor.ts");
    expect(files).toContain("packages/sync/src/sync-user.ts");
  });

  test("no manifest under services or packages/sync depends on the conformance package", async () => {
    const manifests = await productionFiles("**/package.json");

    expect(
      await filesWhere(manifests, (text) => text.includes("@keeper.sh/sync-conformance")),
    ).toEqual([]);
    expect(manifests).toContain("services/worker/package.json");
    expect(manifests).toContain("packages/sync/package.json");
  });
});
