#!/usr/bin/env node
// Runs the TypeScript 7 (native) compiler for `check-types` while the rest of
// the toolchain (Next, tsdown dts, knip, drizzle-kit) keeps `typescript@5`.
// TS 7 ships its compiler as a bin named `tsc`, which would shadow TS 5's `tsc`
// if installed directly, so it lives under the `typescript7` alias and is
// exposed here as `tsc7`.
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"

// The package `exports` map hides `bin/tsc`, so resolve it on disk: pnpm links
// the dependency into this package's own node_modules.
const tscPath = fileURLToPath(
  new URL("../node_modules/typescript7/bin/tsc", import.meta.url),
)

const result = spawnSync(
  process.execPath,
  [tscPath, ...process.argv.slice(2)],
  { stdio: "inherit" },
)

if (result.error) {
  throw result.error
}
process.exit(result.status ?? 1)
