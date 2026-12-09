/**
 * Shared Ed25519 license helpers for the self-hosted enterprise edition.
 *
 * Built-in `node:crypto` only — no dependency, no network, no vendor server.
 * These files are the *issuer* side: they produce the compact JWS that
 * `packages/business/src/enterprise/license/` verifies offline. The matching
 * private key never enters this repository.
 */

import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
} from "node:crypto"
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"

/** Payload `iss` must equal LICENSE_ISSUER in public-keys.ts. */
export const LICENSE_ISSUER = "https://chatbotx.io/licenses"

/** Every feature the verifier understands (schema.ts -> LICENSE_FEATURES). */
export const LICENSE_FEATURES = [
  "sso",
  "customBranding",
  "customDomain",
  "auditLog",
  "prioritySupport",
]

export const DEFAULT_KEY_DIR = join(homedir(), ".config", "chatbotx", "license")
export const PRIVATE_KEY_FILE = "license-private.pem"
export const PUBLIC_KEY_FILE = "license-public.pem"

export const resolveKeyDir = (input) =>
  input ?? process.env.CHATBOTX_LICENSE_KEY_DIR ?? DEFAULT_KEY_DIR

export const privateKeyPath = (keyDir) => join(keyDir, PRIVATE_KEY_FILE)
export const publicKeyPath = (keyDir) => join(keyDir, PUBLIC_KEY_FILE)

const toBase64Url = (value) => Buffer.from(value).toString("base64url")

/** One compact JWS, exactly what `jose`'s `jwtVerify` consumes. */
export const signJws = ({
  privateKey,
  kid,
  payload,
  alg = "EdDSA",
  typ = "JWT",
}) => {
  const header = toBase64Url(JSON.stringify({ alg, kid, typ }))
  const body = toBase64Url(JSON.stringify(payload))
  const signingInput = `${header}.${body}`
  const signature = sign(null, Buffer.from(signingInput), privateKey)

  return `${signingInput}.${toBase64Url(signature)}`
}

/** SPKI PEM — the exact text that goes into LICENSE_PUBLIC_KEYS. */
export const exportPublicKeyPem = (privateKey) =>
  createPublicKey(privateKey).export({ format: "pem", type: "spki" }).toString()

/** A key id unique to the public key, so two keypairs cannot silently collide. */
export const licenseKeyIdForPublicKey = (publicKeyPem) => {
  const fingerprint = createHash("sha256")
    .update(publicKeyPem)
    .digest("hex")
    .slice(0, 12)

  return `habom-license-ed25519-${fingerprint}`
}

/**
 * Generate a keypair and write it under `keyDir` (private key mode 600).
 * Refuses to overwrite unless `force` is set, so a second run cannot silently
 * invalidate every license already issued under the first key.
 */
export const writeKeypair = async ({ keyDir, force = false }) => {
  await mkdir(keyDir, { mode: 0o700, recursive: true })

  if (!force) {
    for (const path of [privateKeyPath(keyDir), publicKeyPath(keyDir)]) {
      try {
        await readFile(path)
        throw new Error(
          `Refusing to overwrite ${path} (pass --force to rotate)`,
        )
      } catch (err) {
        if (err.code !== "ENOENT") {
          throw err
        }
      }
    }
  }

  const { privateKey, publicKey } = generateKeyPairSync("ed25519", {
    privateKeyEncoding: { format: "pem", type: "pkcs8" },
    publicKeyEncoding: { format: "pem", type: "spki" },
  })

  await writeFile(privateKeyPath(keyDir), privateKey, { mode: 0o600 })
  await writeFile(publicKeyPath(keyDir), publicKey, { mode: 0o644 })
  // `writeFile` does not apply `mode` when --force replaces an existing file.
  await chmod(privateKeyPath(keyDir), 0o600)
  await chmod(publicKeyPath(keyDir), 0o644)

  return { privateKeyPath: privateKeyPath(keyDir), publicKeyPem: publicKey }
}

export const readPrivateKey = async (keyDir) =>
  createPrivateKey(await readFile(privateKeyPath(keyDir)))

/** Convert a public SPKI PEM into the array-of-lines form public-keys.ts uses. */
export const publicKeyLiteral = (pem) =>
  pem
    .trim()
    .split("\n")
    .map((line) => `    "${line}",`)
    .join("\n")

const parseLimit = (value, flag) => {
  if (value === undefined || value === "null") {
    return null
  }

  const parsed = Number(value)
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`${flag} must be a positive integer or "null"`)
  }

  return parsed
}

const parseFeatures = (value) => {
  if (!value || value === "all") {
    return [...LICENSE_FEATURES]
  }

  const features = value
    .split(",")
    .map((feature) => feature.trim())
    .filter(Boolean)
  for (const feature of features) {
    if (!LICENSE_FEATURES.includes(feature)) {
      throw new Error(
        `Unknown feature "${feature}" (known: ${LICENSE_FEATURES.join(", ")})`,
      )
    }
  }

  return features
}

/**
 * Build the payload the verifier expects
 * (`packages/business/src/enterprise/license/schema.ts`).
 */
export const buildLicensePayload = ({
  customerName,
  licenseId,
  tier = "enterprise",
  features,
  maxWorkspaces = null,
  maxSeats = null,
  maxChannels = null,
  days = 365,
  sub = licenseId,
  issuer = LICENSE_ISSUER,
  now = Date.now(),
}) => {
  if (!(customerName && licenseId)) {
    throw new Error("--customer and --license-id are required")
  }

  if (!(Number.isInteger(days) && days > 0)) {
    throw new Error("--days must be a positive integer")
  }

  if (tier !== "enterprise" && tier !== "cloud") {
    throw new Error('--tier must be "enterprise" or "cloud"')
  }

  const issuedAt = Math.floor(now / 1000)

  return {
    iss: issuer,
    sub,
    iat: issuedAt,
    exp: issuedAt + days * 24 * 60 * 60,
    customerName,
    tier,
    features: parseFeatures(features),
    limits: {
      maxWorkspaces,
      maxSeats,
      maxChannels,
    },
    licenseId,
  }
}

export const parsePositiveInt = parseLimit
