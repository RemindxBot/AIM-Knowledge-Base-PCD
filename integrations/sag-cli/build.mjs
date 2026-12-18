import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { writeFileSync } from "node:fs";
import assert from "node:assert/strict";
import { prepareAssets } from "./scripts/prepare-assets.mjs";

await prepareAssets();
const result = await build({
  absWorkingDir: fileURLToPath(new URL("./",import.meta.url)),
  entryPoints: ["src/app/full-cli/main.ts"],
  outfile: "dist/cli.js", bundle:true, format:"esm",
  platform:"node", target:"node20.19", packages:"external",
  banner:{js:"#!/usr/bin/env node"}, sourcemap:"external",metafile:true
});
const files=Object.keys(result.metafile.inputs).filter(k=>k.endsWith(".ts"));
assert(files.includes("src/app/full-cli/main.ts") && files.length >= 96);
writeFileSync(new URL("./metafile.json",import.meta.url),JSON.stringify(result.metafile,null,2)+"\n");
console.log("Bundled TS inputs:",files.length);
