import { createEnv } from "@t3-oss/env-core"
import { z } from "zod"

export const integrationContextEnv = () =>
  createEnv({
    server: {
      NEXT_PUBLIC_EDITION: z
        .enum(["community", "enterprise", "cloud"])
        .default("community"),
      NEXT_PUBLIC_BUILDER_URL: z.url().default("http://localhost:3123"),
      NEXT_PUBLIC_STORAGE_URL: z.url().optional(),
      FORCE_PUBLIC_HTTPS: z.stringbool().optional().default(false),
      // Overrides for the built-in `/privacy` and `/terms` pages. Unset means
      // the page on this deployment's own app URL is used, which is what the
      // sign-in/sign-up notice links to.
      PLATFORM_PRIVACY_POLICY_URL: z.url().optional(),
      PLATFORM_TERMS_OF_SERVICE_URL: z.url().optional(),
      // Display name and contact shown on those pages. The operator name
      // defaults to the tenant brand; the support email falls back to the
      // platform admin address so a deployment only has to set one of them.
      PLATFORM_OPERATOR_NAME: z.string().optional(),
      PLATFORM_SUPPORT_EMAIL: z.email().optional(),
      // Validated by `business/src/keys.ts` for admin provisioning; read here
      // too so legal settings resolve their contact from one env source.
      PLATFORM_ADMIN_EMAIL: z.email().optional(),
      REALTIME_BROADCAST_SECRET: z.string().min(32),
      REDIS_REALTIME_URL: z.url().optional(),
      REDIS_URL: z.url(),
    },
    runtimeEnv: process.env,
    // Docker Compose renders `${VAR:-}` as "" (not unset), which would fail
    // `z.url().optional()`. Treat blank as absent, like apps/builder/src/env.ts.
    emptyStringAsUndefined: true,
    skipValidation: process.env.SKIP_ENV_CHECK === "true",
  })
