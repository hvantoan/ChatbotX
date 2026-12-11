import { fileURLToPath } from "node:url"
import { defineConfig } from "vitest/config"

/**
 * Vitest project for the release tooling in `scripts/release`.
 *
 * `scripts/` is not a pnpm workspace, so the root `vitest.config.ts` (which
 * aggregates `apps/*`, `packages/*` and `integrations/*`) never sees these
 * files and `pnpm test` never runs them. This config keeps them discoverable
 * on their own: `pnpm test:release`, which `ci.yml`'s `release-tools` job runs
 * before any release can be published.
 *
 * `root` is pinned to this directory so the suite behaves the same whatever
 * the working directory is, and so `include` stays short.
 */
export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  test: {
    environment: "node",
    include: ["__tests__/**/*.test.mjs"],
  },
})
