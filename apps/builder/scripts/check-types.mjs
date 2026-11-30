import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"

// Resolve `bin/tsc` on disk because `typescript@7`'s `exports` map does not
// expose `./bin/tsc` or `./package.json`. pnpm always links `typescript` into
// `apps/builder/node_modules` via devDependencies.
const tscPath = fileURLToPath(
  new URL("../node_modules/typescript/bin/tsc", import.meta.url),
)

const projectArgs = process.env.CHECK_TYPES_SKIP_TESTS
  ? ["-p", "tsconfig.check.json"]
  : []
const rawArgs = process.argv.slice(2)
const extraArgs = rawArgs[0] === "--" ? rawArgs.slice(1) : rawArgs

const result = spawnSync(
  process.execPath,
  [tscPath, "--noEmit", ...projectArgs, ...extraArgs],
  { stdio: "inherit" },
)

if (result.error) {
  throw result.error
}

process.exit(result.status ?? 1)
