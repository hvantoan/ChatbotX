import type { DatabaseClient } from "@inboxos.io/database/client"
import { ROOT_TENANT_ID } from "@inboxos.io/database/partials"
import { userRepository } from "@inboxos.io/database/repositories"
import {
  DEFAULT_ACCOUNT_CREDENTIALS_SUBJECT,
  sendAccountCredentials,
} from "@inboxos.io/mail"
import { isPlaceholderEmail } from "@inboxos.io/utils/placeholder-email"
import {
  accountCredentialsEmailFailedException,
  InboxOSException,
} from "../errors"
import { logger } from "../logger"
import { resolvePlatformSettings } from "../platform/settings"
import { resolvePlatformSmtpTransport } from "../platform/smtp"
import { userQuotaService } from "../user-quota/service"
import { generateTemporaryPassword } from "./temporary-password"

/**
 * Finds a root-tenant user by email, or provisions a fresh one with a mailed
 * temporary password — the "add by email" flow `PlatformAdminService.add`
 * originally inlined, now shared with `adminWorkspaceService.createWithMembers`.
 * Root tenant only: a reseller sub-account email must be looked up directly
 * against its own tenant instead (auto-provisioning there would create a
 * second, unrelated root-tenant account for the same address).
 */
export type FindOrProvisionRootUserOptions = {
  /**
   * Optional display name for a freshly provisioned user, also used as the
   * greeting name in the credentials mail. Ignored when the account already
   * exists (an existing user's own name is never overwritten).
   */
  name?: string
}

/**
 * Display name for an email-only account: the local part (`alice@x.com` →
 * `alice`), so a member added by email is not shown as an empty row in the
 * roster and the credentials mail greets them by something readable.
 */
const emailLocalPart = (email: string): string =>
  email.slice(0, email.indexOf("@")) || email

export async function findOrProvisionRootUser(
  email: string,
  options: FindOrProvisionRootUserOptions = {},
  tx?: DatabaseClient,
): Promise<{ userId: string; created: boolean }> {
  const userLookup = { email, tenantId: ROOT_TENANT_ID }
  const existing = tx
    ? await userRepository.findIdByEmail(userLookup, tx)
    : await userRepository.findIdByEmail(userLookup)
  if (existing) {
    return { userId: existing.id, created: false }
  }

  if (isPlaceholderEmail(email)) {
    throw new InboxOSException(
      "Email address is reserved and cannot be provisioned",
      "invalidEmail",
      400,
    )
  }

  const name = options.name?.trim() || emailLocalPart(email)
  const { initialPassword, hashedPassword } = await generateTemporaryPassword()
  const settings = tx
    ? await resolvePlatformSettings(tx)
    : await resolvePlatformSettings()
  const signInUrl = new URL("/auth/sign-in", settings.appUrl).toString()

  const transport = tx
    ? await resolvePlatformSmtpTransport(tx)
    : await resolvePlatformSmtpTransport()
  // Ranked last, right before the insert: a transport failure must surface as
  // the typed "no account was created" error instead of a raw SMTP error, and
  // must leave no `User` row behind (the insert below never runs).
  try {
    await sendAccountCredentials(
      email,
      {
        brandName: settings.name,
        brandLogoUrl: settings.logoDarkUrl,
        brandUrl: settings.appUrl,
        subject: DEFAULT_ACCOUNT_CREDENTIALS_SUBJECT,
        customTemplate: settings.accountCredentialsEmailTemplate,
        userName: name,
        loginEmail: email,
        initialPassword,
        signInUrl,
      },
      transport,
    )
  } catch (error) {
    logger.error(
      { err: error },
      "root user provisioning: credentials email failed",
    )
    throw accountCredentialsEmailFailedException(email)
  }

  const credential = {
    email,
    name,
    hashedPassword,
    tenantId: ROOT_TENANT_ID,
  }
  const provisioned = tx
    ? await userRepository.insertWithCredential(credential, tx)
    : await userRepository.insertWithCredential(credential)
  await userQuotaService.ensureBootstrapPlan({
    userId: provisioned.userId,
    tenantId: ROOT_TENANT_ID,
    ...(tx ? { tx } : {}),
  })

  return provisioned
}
