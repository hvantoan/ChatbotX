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
      // Public legal pages shown on the sign-in/sign-up screens. Unset means
      // the links are hidden — there is no vendor default any more.
      PLATFORM_PRIVACY_POLICY_URL: z.url().optional(),
      PLATFORM_TERMS_OF_SERVICE_URL: z.url().optional(),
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
