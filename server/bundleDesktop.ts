import { accessSync, constants } from "node:fs";
import { build } from "esbuild";

const override = process.env.ESBUILD_BINARY_PATH;
if (override) accessSync(override, constants.X_OK);

await build({
  entryPoints: ["server/desktop.ts"],
  bundle: true,
  platform: "node",
  format: "cjs",
  define: { "import.meta.url": "undefined" },
  outfile: process.argv[2] ?? "desktop-service.cjs",
  logLevel: "info",
});
