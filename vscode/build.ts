// Bundles the extension into one CommonJS file, the format VS Code loads.

import * as esbuild from "esbuild";

const options: esbuild.BuildOptions = {
  entryPoints: ["src/extension.ts"],
  bundle: true,
  outfile: "out/extension.cjs",
  platform: "node",
  format: "cjs",
  // The Node version in VS Code 1.95's Electron.
  target: "node20",
  external: ["vscode"],
  logLevel: "info",
};

// `--production` (used by package.ts): minified, without source maps.
const production = process.argv.includes("--production");
options.minify = production;
options.sourcemap = !production;

if (process.argv.includes("--watch")) {
  await (await esbuild.context(options)).watch();
} else {
  await esbuild.build(options);
}
