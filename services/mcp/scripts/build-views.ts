import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { preact } from "@preact/preset-vite";
import tailwindcss from "@tailwindcss/vite";
import { build } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

const packageRoot = join(import.meta.dir, "..");
const viewsRoot = join(packageRoot, "views");
const generatedModulePath = join(packageRoot, "src", "apps", "generated", "view-html.ts");

const views = [
  { directory: "free-time-picker", exportName: "freeTimePickerHtml" },
  { directory: "sync-status", exportName: "syncStatusHtml" },
] as const;

const buildView = async (outputRoot: string, directory: string): Promise<string> => {
  const outDir = join(outputRoot, directory);
  await build({
    configFile: false,
    root: join(viewsRoot, directory),
    logLevel: "warn",
    plugins: [preact(), tailwindcss(), viteSingleFile()],
    build: {
      outDir,
      emptyOutDir: true,
    },
  });
  return readFile(join(outDir, "index.html"), "utf8");
};

const outputRoot = await mkdtemp(join(tmpdir(), "keeper-mcp-views-"));
const builtViews = await Promise.all(
  views.map(async ({ directory, exportName }) => ({ exportName, html: await buildView(outputRoot, directory) })),
);
await rm(outputRoot, { force: true, recursive: true });

const moduleSource = [
  ...builtViews.map(({ exportName, html }) => `const ${exportName} = ${JSON.stringify(html)};`),
  "",
  `export { ${builtViews.map(({ exportName }) => exportName).join(", ")} };`,
  "",
].join("\n");

await mkdir(join(generatedModulePath, ".."), { recursive: true });
await Bun.write(generatedModulePath, moduleSource);
