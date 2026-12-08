#!/usr/bin/env node
/**
 * Sign a self-hosted enterprise license with a local Ed25519 key.
 *
 *   node scripts/license/sign-license.mjs \
 *     --customer "Ha Bom" --license-id lic_habom_2026 \
 *     --days 365 [--features all] [--max-seats 50] [--kid <key-id>] [--dir <path>]
 *
 * Prints the compact JWS token on stdout — paste it into LICENSE_KEY. Nothing
 * is written inside the repository: use `> /path/outside/repo/token.jws` if you
 * want a file. The token is a bearer entitlement, treat it like a secret.
 */

import { parseArgs } from "node:util"
import {
  buildLicensePayload,
  DEFAULT_KEY_DIR,
  parsePositiveInt,
  readPrivateKey,
  resolveKeyDir,
  signJws,
} from "./lib.mjs"

const { values } = parseArgs({
  options: {
    customer: { type: "string" },
    days: { type: "string" },
    dir: { type: "string" },
    features: { type: "string" },
    help: { type: "boolean", default: false },
    kid: { type: "string" },
    "license-id": { type: "string" },
    "max-channels": { type: "string" },
    "max-seats": { type: "string" },
    "max-workspaces": { type: "string" },
    sub: { type: "string" },
    tier: { type: "string" },
  },
})

if (values.help) {
  console.log(`Usage: sign-license.mjs --customer <name> --license-id <id> [options]

Required:
  --customer <name>        customerName claim
  --license-id <id>        licenseId claim (also the default sub)

Optional:
  --kid <key-id>           JWS header kid (required unless the key dir has a note)
  --dir <path>             key dir (default: ${DEFAULT_KEY_DIR})
  --days <n>               lifetime in days (default: 365)
  --tier enterprise|cloud  (default: enterprise)
  --features all|a,b,c     default: all
  --max-workspaces <n>     default: null (unlimited)
  --max-seats <n>          default: null (unlimited)
  --max-channels <n>       default: null (unlimited)
  --sub <subject>          default: the license id`)
  process.exit(0)
}

if (!values.kid) {
  console.error(
    "--kid is required: it must match the key id the deployment's LICENSE_PUBLIC_KEYS entry uses.",
  )
  process.exit(1)
}

const keyDir = resolveKeyDir(values.dir)

try {
  const privateKey = await readPrivateKey(keyDir)
  const payload = buildLicensePayload({
    customerName: values.customer,
    licenseId: values["license-id"],
    tier: values.tier,
    features: values.features,
    days: Number(values.days ?? 365),
    maxWorkspaces: parsePositiveInt(
      values["max-workspaces"],
      "--max-workspaces",
    ),
    maxSeats: parsePositiveInt(values["max-seats"], "--max-seats"),
    maxChannels: parsePositiveInt(values["max-channels"], "--max-channels"),
    sub: values.sub,
  })

  console.log(signJws({ privateKey, kid: values.kid, payload }))
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err))
  process.exit(1)
}
