import { env } from "@/env"

export type AppVersion = {
  /** `2.5.1` for a release image, `2.5.0+b1aeb2a` for a `main` build made after
   * 2.5.0, `dev` when the process was not started from a stamped image. */
  version: string
  /** Short commit SHA the image was built from; `null` when not stamped. */
  commit: string | null
}

export const DEV_VERSION = "dev"

export function getAppVersion(): AppVersion {
  return {
    version: env.APP_VERSION ?? DEV_VERSION,
    commit: env.APP_COMMIT ?? null,
  }
}
