#!/usr/bin/env node
/**
 * Generate the Ed25519 keypair that signs self-hosted enterprise licenses.
 *
 *   node scripts/license/generate-keypair.mjs --kid <key-id> [--dir <path>] [--force]
 *
 * The private key is written outside the repository (default
 * ~/.config/chatbotx/license/, mode 600) and never printed. The public key is
 * printed ready to paste into LICENSE_PUBLIC_KEYS, plus the `kid` that the
 * signing tool must reuse.
 */

import { parseArgs } from "node:util"
import {
  DEFAULT_KEY_DIR,
  PRIVATE_KEY_FILE,
  PUBLIC_KEY_FILE,
  publicKeyLiteral,
  resolveKeyDir,
  writeKeypair,
} from "./lib.mjs"

const now = new Date()
const defaultKid = `habom-license-ed25519-${now.getUTCFullYear()}-${String(
  now.getUTCMonth() + 1,
).padStart(2, "0")}`

const { values } = parseArgs({
  options: {
    dir: { type: "string" },
    force: { type: "boolean", default: false },
    help: { type: "boolean", default: false },
    kid: { type: "string" },
  },
})

if (values.help) {
  console.log(`Usage: generate-keypair.mjs [--kid <id>] [--dir <path>] [--force]

Writes ${PRIVATE_KEY_FILE} (mode 600) and ${PUBLIC_KEY_FILE} into --dir
(default: ${DEFAULT_KEY_DIR}, or $CHATBOTX_LICENSE_KEY_DIR).
Prints the public key block for packages/business/src/enterprise/license/public-keys.ts.`)
  process.exit(0)
}

const kid = values.kid ?? defaultKid
const keyDir = resolveKeyDir(values.dir)

try {
  const { privateKeyPath, publicKeyPem } = await writeKeypair({
    keyDir,
    force: values.force,
  })

  console.log(`key id:      ${kid}`)
  console.log(`private key: ${privateKeyPath} (mode 600, never commit)`)
  console.log(`key dir:     ${keyDir}`)
  console.log("")
  console.log("Add this entry to LICENSE_PUBLIC_KEYS in")
  console.log("packages/business/src/enterprise/license/public-keys.ts:")
  console.log("")
  console.log(`  "${kid}": [`)
  console.log(publicKeyLiteral(publicKeyPem))
  console.log('  ].join("\\n"),')
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err))
  process.exit(1)
}
