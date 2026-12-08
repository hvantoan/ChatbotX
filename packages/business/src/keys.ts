import { createEnv } from "@t3-oss/env-core"
import { z } from "zod"

export const keys = () =>
  createEnv({
    server: {
      NEXT_PUBLIC_EDITION: z
        .enum(["community", "enterprise", "cloud"])
        .default("community"),
      NEXT_PUBLIC_BUILDER_URL: z.url().default("http://localhost:3123"),
      PLATFORM_ADMIN_EMAIL: z.email().optional(),
      LICENSE_KEY: z.string().optional(),
      // No default endpoint on purpose: this edition must never call a vendor
      // server unless the operator names one explicitly.
      LICENSE_REFRESH_URL: z.url().optional(),
      LICENSE_REFRESH_ENABLED: z.stringbool().default(false),
      OPENAI_COMPATIBLE_ALLOW_PRIVATE_URLS: z.stringbool().default(false),
      SUPPORT_ACCESS_REQUIRE_CONSENT: z.stringbool().default(true),
    },
    runtimeEnv: process.env,
    emptyStringAsUndefined: true,
  })

export const env = keys()

export const isCommunity = () => keys().NEXT_PUBLIC_EDITION === "community"
export const isEnterprise = () => keys().NEXT_PUBLIC_EDITION === "enterprise"
export const isCloud = () => keys().NEXT_PUBLIC_EDITION === "cloud"
export const allowPrivateOpenaiCompatibleUrls = () =>
  keys().OPENAI_COMPATIBLE_ALLOW_PRIVATE_URLS

/**
 * The endpoint online renewal may call, or `undefined` when it must not.
 * Renewal is opt-in: it needs an explicit enable flag *and* an explicit
 * endpoint, so anything less keeps every license check fully offline.
 */
export const resolveLicenseRefreshUrl = (): string | undefined => {
  const { LICENSE_REFRESH_ENABLED, LICENSE_REFRESH_URL } = keys()
  return LICENSE_REFRESH_ENABLED ? LICENSE_REFRESH_URL : undefined
}
