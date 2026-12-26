import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const WORKER = resolve(import.meta.dirname, "../../..");
const DRY_RUN = join(WORKER, "src/dry-run");
const ALLOWED_OUTSIDE = new Set(["src/env", "src/utils/logging"]);
const ALLOWED_VALUE_PACKAGES = new Set([
  "@keeper.sh/calendar",
  "@keeper.sh/sync-ical",
  "@keeper.sh/sync-protocol",
  "@keeper.sh/sync-reconcile",
  "@keeper.sh/sync-shadow",
]);
const ALLOWED_CALENDAR_VALUES = new Set([
  "createEditableEventContentHash",
  "createSyncEventContentHash",
  "identifyStaleMappings",
  "matchRemoteEventsToMappings",
  "overlapsTimeWindow",
]);
const EVALUATED = "dry-run-module-evaluated";

const outputDirectory = mkdtempSync(join(tmpdir(), "keeper-worker-bundle-"));

afterAll(() => {
  rmSync(outputDirectory, { force: true, recursive: true });
});

const sources = [...new Bun.Glob("**/*.ts").scanSync(DRY_RUN)].map((path) => ({
  path,
  text: readFileSync(join(DRY_RUN, path), "utf8"),
}));

const importsOf = (text: string) =>
  [...text.matchAll(/^import\s+(type\s+)?(?:([^;"]*?)\s+from\s+)?"([^"]+)";/gm)].map((match) => ({
    isType: Boolean(match[1]),
    names: match[2] ?? "",
    specifier: match[3] ?? "",
  }));

const violationsOf = ({ path, text }: { path: string; text: string }): string[] =>
  importsOf(text).flatMap(({ isType, names, specifier }) => {
    if (specifier.startsWith(".")) {
      const target = relative(WORKER, resolve(dirname(join(DRY_RUN, path)), specifier));
      if (target.startsWith("src/dry-run") || ALLOWED_OUTSIDE.has(target)) {
        return [];
      }
      return [`${path} imports ${target}`];
    }
    if (isType || specifier.startsWith("node:")) {
      return [];
    }
    if (!ALLOWED_VALUE_PACKAGES.has(specifier)) {
      return [`${path} imports ${specifier}`];
    }
    if (specifier !== "@keeper.sh/calendar") {
      return [];
    }
    return names
      .replaceAll(/[{}\s]/g, "")
      .split(",")
      .filter((name) => name !== "" && !name.startsWith("type") && !ALLOWED_CALENDAR_VALUES.has(name))
      .map((name) => `${path} uses ${name} from ${specifier}`);
  });

describe("what the dry run can reach", () => {
  it("imports no database, provider, token, limiter or connection", () => {
    expect(sources.length).toBeGreaterThan(20);
    expect(sources.flatMap((source) => violationsOf(source))).toEqual([]);
    expect(sources.filter(({ text }) => /\bfetch\(|Bun\.sql|new Redis/.test(text))).toEqual([]);
  });

  it("notices a forbidden import", () => {
    const forbidden = [
      "import { database } from \"../context\";",
      "import { eq } from \"drizzle-orm\";",
      "import {\n  syncCalendar,\n} from \"@keeper.sh/calendar\";",
    ].join("\n");
    expect(violationsOf({ path: "index.ts", text: forbidden })).toEqual([
      "index.ts imports src/context",
      "index.ts imports drizzle-orm",
      "index.ts uses syncCalendar from @keeper.sh/calendar",
    ]);
  });

  it("serves the live files only through its entry point", () => {
    const importers = ["src/index.ts", "src/processor.ts"].map((path) =>
      importsOf(readFileSync(join(WORKER, path), "utf8"))
        .map(({ specifier }) => specifier)
        .filter((specifier) => specifier.includes("dry-run")));
    expect(importers).toEqual([["./dry-run"], ["./dry-run"]]);
  });
});

const buildMarked = async (entrypoint: string): Promise<string> => {
  const built = await Bun.build({
    entrypoints: [entrypoint],
    external: ["msgpackr-extract", "pino-opentelemetry-transport"],
    outdir: outputDirectory,
    plugins: [{
      name: "mark-evaluated-modules",
      setup: (build) => {
        build.onLoad(
          { filter: /sync-kit\/[^/]+\/src\/index\.ts$|dry-run\/(input|record)\/index\.ts$|runtime\/engine\.ts$/ },
          async ({ path }) => ({
            contents: `${await Bun.file(path).text()}\nconsole.error("${EVALUATED}");\n`,
            loader: "ts",
          }),
        );
      },
    }],
    target: "bun",
  });
  const [output] = built.outputs;
  if (!output) {
    throw new Error("the bundle was not built");
  }
  return output.path;
};

const evaluate = (path: string, environment: Record<string, string>): string => {
  const { stderr, stdout } = Bun.spawnSync(["bun", path], {
    env: {
      COMMIT_SHA: "test",
      DATABASE_URL: "postgres://user:password@127.0.0.1:1/none",
      ENV: "test",
      ICU_TIMEZONE_FILES_DIR: resolve(WORKER, "../../docker/icu-timezone"),
      PATH: process.env.PATH ?? "",
      REDIS_URL: "redis://127.0.0.1:1",
      TMPDIR: outputDirectory,
      VERSION: "test",
      ...environment,
    },
    stderr: "pipe",
    stdout: "pipe",
    timeout: 6000,
  });
  return `${stdout.toString()}${stderr.toString()}`;
};

const startScript = async (name: string): Promise<string> => {
  const path = join(outputDirectory, `${name}.ts`);
  await Bun.write(path, [
    `import { dryRun } from ${JSON.stringify(join(DRY_RUN, "index.ts"))};`,
    "await dryRun.start({ get: () => Promise.resolve(null) });",
    "console.log(\"started\");",
    "process.exit(0);",
  ].join("\n"));
  return path;
};

const ENABLED = {
  ENCRYPTION_KEY: "key",
  SYNC_DRY_RUN_ENABLED: "true",
  SYNC_DRY_RUN_SAMPLE_RATE: "1",
};

describe("the built bundle", () => {
  it("evaluates no kit code when the worker bundle loads", async () => {
    const bundle = await buildMarked(join(WORKER, "src/index.ts"));
    expect(readFileSync(bundle, "utf8")).toContain(EVALUATED);
    expect(evaluate(bundle, ENABLED)).not.toContain(EVALUATED);
  }, 60_000);

  it("evaluates kit code only once an enabled dry run starts", async () => {
    const bundle = await buildMarked(await startScript("start-dry-run"));
    const off = evaluate(bundle, {});
    const on = evaluate(bundle, ENABLED);
    expect(off).toContain("started");
    expect(off).not.toContain(EVALUATED);
    expect(on).toContain("started");
    expect(on).toContain(EVALUATED);
  }, 60_000);
});
