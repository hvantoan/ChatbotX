export const LICENSE_ISSUER = "https://chatbotx.io/licenses"

/**
 * Map of `kid` (key id, from the JWS header) -> SPKI PEM public key.
 *
 * These are **public** verification keys and are safe to commit — they can only
 * verify a signature, never sign or forge one. The matching **private** signing
 * keys live outside this repository: vendor keys in the private
 * `../aha.chat-enterprise` repo, self-signed keys on the operator's signing
 * machine (`scripts/license/`). Only the public half is ever shipped here
 * (GitLab-EE model: public key in source, fully offline verification, no
 * phone-home).
 *
 * Multiple entries allow key rotation: an old license keeps verifying under its
 * original `kid` while new licenses are signed with a fresh one.
 *
 * NOTE: `LICENSE_ISSUER` must match the `iss` claim set by whichever signer
 * minted the token (`../aha.chat-enterprise` or `scripts/license/lib.mjs`),
 * or every token fails verification.
 */
export type LicensePublicKeys = Record<string, string>

export const LICENSE_PUBLIC_KEYS: LicensePublicKeys = {
  "inboxos-license-ed25519-2026-08": [
    "-----BEGIN PUBLIC KEY-----",
    "MCowBQYDK2VwAyEAo+li4bBUyYNnGoOrXm2NLHrUP14S4MTH3lw4Z6C8pl4=",
    "-----END PUBLIC KEY-----",
  ].join("\n"),
  // Dev/test signing key — the matching private key is shared inside the
  // private enterprise repo so developers can mint local licenses.
  "inboxos-license-ed25519-dev": [
    "-----BEGIN PUBLIC KEY-----",
    "MCowBQYDK2VwAyEAO5V5i1yZkhjX6pdurY1+S1WPOb7lGVYzxndIfsBSkvk=",
    "-----END PUBLIC KEY-----",
  ].join("\n"),
  // Ha Bom self-signed key (2026-12). The private half lives only on the
  // signing operator's machine (`node scripts/license/generate-keypair.mjs`,
  // default ~/.config/chatbotx/license/) and is never committed. Tokens are
  // minted offline with `node scripts/license/sign-license.mjs`.
  "habom-license-ed25519-2026-12": [
    "-----BEGIN PUBLIC KEY-----",
    "MCowBQYDK2VwAyEAG6mSNPqi0lnbMZUATeGW4B6HboUQqCCO1bD2jsM4mi0=",
    "-----END PUBLIC KEY-----",
  ].join("\n"),
}
