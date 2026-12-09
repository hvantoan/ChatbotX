import { licenseRepository } from "@inboxos.io/database/repositories"
import { z } from "zod"
import {
  isCloud,
  isEnterprise,
  keys,
  resolveLicenseRefreshUrl,
} from "../../keys"
import { logger } from "../../logger"
import { LICENSE_PUBLIC_KEYS } from "./public-keys"
import type { LicenseState } from "./service"
import {
  getLicenseStatus,
  invalidateLicenseCache,
  isNewerLicense,
  resolveAllowedTiers,
  verifyLicenseToken,
} from "./service"

/** The vendor server is remote; never let a hung request wedge the cron. */
const REFRESH_TIMEOUT_MS = 10_000

const refreshResponseSchema = z.object({ token: z.string().min(1) })

export type LicenseRefreshOutcome =
  | {
      status: "skipped"
      reason: "community" | "disabled" | LicenseState
    }
  | {
      status: "failed"
      reason: "requestFailed" | `http_${number}` | "badBody" | "rejectedToken"
    }
  | {
      status: "refreshed" | "unchanged"
      expiresAt: string
    }

export const refreshLicense = async (): Promise<LicenseRefreshOutcome> => {
  if (!(isEnterprise() || isCloud())) {
    return { status: "skipped", reason: "community" }
  }

  // Fully offline by default: no endpoint (or the flag off) means no request.
  // The scheduler in the worker is gated on the same rule, so this is the
  // second line of defence for licenses already persisted in Redis.
  const refreshUrl = resolveLicenseRefreshUrl()
  if (!refreshUrl) {
    return { status: "skipped", reason: "disabled" }
  }

  const { LICENSE_KEY, NEXT_PUBLIC_EDITION } = keys()

  const current = await getLicenseStatus()
  if (!(current.licenseId && LICENSE_KEY)) {
    return { status: "skipped", reason: current.state }
  }

  if (current.state === "grace") {
    logger.warn(
      {
        licenseId: current.licenseId,
        expiresAt: current.expiresAt,
        graceEndsAt: current.graceEndsAt,
      },
      "license: expired and running on its grace window; enterprise features stop at graceEndsAt unless a renewal arrives",
    )
  } else if (current.state === "expired") {
    logger.warn(
      { licenseId: current.licenseId, expiresAt: current.expiresAt },
      "license: grace window elapsed; enterprise features are disabled until a renewal is issued",
    )
  }

  let response: Response
  try {
    response = await fetch(refreshUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        token: LICENSE_KEY.trim(),
        licenseId: current.licenseId,
        edition: NEXT_PUBLIC_EDITION,
      }),
      signal: AbortSignal.timeout(REFRESH_TIMEOUT_MS),
    })
  } catch (err) {
    logger.error(
      { err, licenseId: current.licenseId },
      "license: refresh request failed",
    )
    return { status: "failed", reason: "requestFailed" }
  }

  if (!response.ok) {
    logger.error(
      { licenseId: current.licenseId, status: response.status },
      "license: refresh returned a non-OK status",
    )
    try {
      await response.body?.cancel()
    } catch (err) {
      logger.warn(
        { err, licenseId: current.licenseId, status: response.status },
        "license: could not cancel the refresh response body",
      )
    }
    return { status: "failed", reason: `http_${response.status}` }
  }

  const parsed = refreshResponseSchema.safeParse(
    await response.json().catch(() => null),
  )
  if (!parsed.success) {
    logger.error(
      { licenseId: current.licenseId },
      "license: refresh returned an unreadable body",
    )
    return { status: "failed", reason: "badBody" }
  }

  const next = await verifyLicenseToken(
    parsed.data.token,
    LICENSE_PUBLIC_KEYS,
    { allowedTiers: resolveAllowedTiers() },
  )
  if (
    next.state !== "valid" ||
    next.licenseId !== current.licenseId ||
    !next.expiresAt
  ) {
    logger.error(
      { licenseId: current.licenseId, state: next.state },
      "license: refresh returned a token this deployment cannot use",
    )
    return { status: "failed", reason: "rejectedToken" }
  }

  if (!isNewerLicense(next, current)) {
    return {
      status: "unchanged",
      expiresAt: current.expiresAt ?? next.expiresAt,
    }
  }

  await licenseRepository.upsert({
    licenseId: current.licenseId,
    token: parsed.data.token,
    expiresAt: new Date(next.expiresAt),
  })
  invalidateLicenseCache()
  logger.info(
    {
      licenseId: current.licenseId,
      expiresAt: next.expiresAt,
      daysRemaining: next.daysRemaining,
    },
    "license: refreshed",
  )

  return { status: "refreshed", expiresAt: next.expiresAt }
}
