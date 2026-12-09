import { chmod, mkdtemp, rm, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { importSPKI } from "jose"
import { afterEach, describe, expect, test } from "vitest"
import {
  buildLicensePayload,
  licenseKeyIdForPublicKey,
  PRIVATE_KEY_FILE,
  readPrivateKey,
  LICENSE_ISSUER as SIGNER_ISSUER,
  LICENSE_FEATURES as SIGNER_LICENSE_FEATURES,
  signJws,
  writeKeypair,
} from "../../../scripts/license/lib.mjs"
import {
  LICENSE_ISSUER,
  LICENSE_PUBLIC_KEYS,
} from "../src/enterprise/license/public-keys"
import { LICENSE_FEATURES as VERIFIER_LICENSE_FEATURES } from "../src/enterprise/license/schema"
import { verifyLicenseToken } from "../src/enterprise/license/service"

const KID = "test-self-signed-key"
const HABOM_KID = "habom-license-ed25519-2026-12"
const FINGERPRINT_KID_PATTERN = /^habom-license-ed25519-[0-9a-f]{12}$/

const keyDirs: string[] = []

/** An ephemeral keypair, exactly as `scripts/license/generate-keypair.mjs` writes it. */
const createTestKeypair = async () => {
  const keyDir = await mkdtemp(join(tmpdir(), "inboxos-license-"))
  keyDirs.push(keyDir)
  const { publicKeyPem } = await writeKeypair({ keyDir })

  return { keyDir, publicKeyPem, privateKey: await readPrivateKey(keyDir) }
}

afterEach(async () => {
  await Promise.all(
    keyDirs.splice(0).map((dir) => rm(dir, { force: true, recursive: true })),
  )
})

describe("self-signed license tooling", () => {
  // The tool's `iss` must equal LICENSE_ISSUER or every minted token fails
  // `jwtVerify` in production — cheap guard against a silent drift.
  test("signs with the issuer the verifier requires", () => {
    expect(SIGNER_ISSUER).toBe(LICENSE_ISSUER)
  })

  test("the signer feature list matches the verifier schema", () => {
    expect([...SIGNER_LICENSE_FEATURES]).toEqual([...VERIFIER_LICENSE_FEATURES])
  })

  test("derives distinct stable default key ids from public key fingerprints", async () => {
    const first = await createTestKeypair()
    const second = await createTestKeypair()

    const firstKid = licenseKeyIdForPublicKey(first.publicKeyPem)
    expect(firstKid).toBe(licenseKeyIdForPublicKey(first.publicKeyPem))
    expect(firstKid).toMatch(FINGERPRINT_KID_PATTERN)
    expect(firstKid).not.toBe(licenseKeyIdForPublicKey(second.publicKeyPem))
  })

  test("force rotation restores private key permissions", async () => {
    const { keyDir } = await createTestKeypair()
    const privatePath = join(keyDir, PRIVATE_KEY_FILE)
    await chmod(privatePath, 0o644)

    await writeKeypair({ keyDir, force: true })

    expect((await stat(privatePath)).mode % 0o1000).toBe(0o600)
  })

  test("a token minted by the tooling verifies under its own kid", async () => {
    const { publicKeyPem, privateKey } = await createTestKeypair()
    const payload = buildLicensePayload({
      customerName: "Ha Bom",
      licenseId: "lic_habom_test",
      days: 30,
      maxSeats: 25,
    })
    const token = signJws({ privateKey, kid: KID, payload })

    const status = await verifyLicenseToken(token, { [KID]: publicKeyPem })

    expect(status).toMatchObject({
      state: "valid",
      licenseId: "lic_habom_test",
      customerName: "Ha Bom",
      tier: "enterprise",
      features: [...SIGNER_LICENSE_FEATURES],
      limits: {
        maxWorkspaces: null,
        maxSeats: 25,
        maxChannels: null,
      },
      keyId: KID,
      error: null,
    })
    expect(status.daysRemaining).toBe(30)
  })

  test("a subset of features and an expiry are carried into the payload", async () => {
    const { publicKeyPem, privateKey } = await createTestKeypair()
    const payload = buildLicensePayload({
      customerName: "Ha Bom",
      licenseId: "lic_habom_sso",
      features: "sso,auditLog",
      days: 1,
    })
    const token = signJws({ privateKey, kid: KID, payload })

    const status = await verifyLicenseToken(token, { [KID]: publicKeyPem })

    expect(status).toMatchObject({
      state: "valid",
      features: ["sso", "auditLog"],
      daysRemaining: 1,
    })
  })

  // The committed public key is what production verifies with. It must import
  // as Ed25519 (not a placeholder) and must not match a freshly generated key.
  test("the committed habom key is a usable Ed25519 key and not the test key", async () => {
    const committed = LICENSE_PUBLIC_KEYS[HABOM_KID]
    expect(committed).toBeTruthy()

    const imported = await importSPKI(committed, "EdDSA")
    expect(imported.type).toBe("public")

    const { privateKey } = await createTestKeypair()
    const token = signJws({
      privateKey,
      kid: HABOM_KID,
      payload: buildLicensePayload({
        customerName: "Impostor",
        licenseId: "lic_impostor",
      }),
    })

    const status = await verifyLicenseToken(token, LICENSE_PUBLIC_KEYS)
    expect(status.state).toBe("invalid")
    expect(status.licenseId).toBeNull()
  })

  test("rejects an unknown kid", async () => {
    const { privateKey } = await createTestKeypair()
    const token = signJws({
      privateKey,
      kid: "not-a-configured-kid",
      payload: buildLicensePayload({
        customerName: "Ha Bom",
        licenseId: "lic_habom_test",
      }),
    })

    const status = await verifyLicenseToken(token, LICENSE_PUBLIC_KEYS)

    expect(status).toMatchObject({
      state: "invalid",
      keyId: "not-a-configured-kid",
    })
  })
})
