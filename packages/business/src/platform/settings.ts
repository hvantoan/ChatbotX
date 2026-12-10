import type { DatabaseClient } from "@inboxos.io/database/client"
import { ROOT_TENANT_ID } from "@inboxos.io/database/schema"
import type {
  TenantHelpItemModel,
  TenantModel,
} from "@inboxos.io/database/types"
import { parseEnvBool } from "@inboxos.io/utils"
import { customDomainService } from "../enterprise/custom-domain/service"
import { tenantService } from "../enterprise/tenant/service"
import { tenantHelpItemService } from "../enterprise/tenant-help-item/service"
import { integrationContextEnv } from "../integration-context/keys"
import { hasEnterpriseFeatures } from "../user/entitlements"
import { workspaceService } from "../workspace/service"
import { deriveUrls } from "./derive-urls"

const TRAILING_SLASH_RE = /\/$/

export type EmailTemplate = { subject?: string; body?: string }

export type TenantSettings = {
  appUrl: string
  publicRealtimeUrl: string
  storageUrl: string
  name: string
  /** Who operates the deployment; `PLATFORM_OPERATOR_NAME` wins over `name`. */
  operatorName: string
  /** Public contact for legal/privacy requests; null when none is configured. */
  supportEmail: string | null
  logoLightUrl: string
  logoDarkUrl: string
  faviconUrl: string
  theme: string | null
  customJS: string | null
  customCSS: string | null
  policyUrl: string | null
  termsOfServiceUrl: string | null
  signupEmailTemplate: EmailTemplate | null
  forgotPasswordEmailTemplate: EmailTemplate | null
  magicLinkEmailTemplate: EmailTemplate | null
  accountCredentialsEmailTemplate: EmailTemplate | null
  helpItems: TenantHelpItemModel[]
}

/**
 * The operator display name: an explicit `PLATFORM_OPERATOR_NAME` wins over the
 * tenant brand, so a white-label domain can name its own legal operator while
 * a plain deployment falls back to the brand it already shows.
 */
const resolveOperatorName = (name: string): string =>
  integrationContextEnv().PLATFORM_OPERATOR_NAME?.trim() || name

const resolveSupportEmail = (): string | null => {
  const env = integrationContextEnv()
  return env.PLATFORM_SUPPORT_EMAIL ?? env.PLATFORM_ADMIN_EMAIL ?? null
}

/**
 * The branding form uses an empty string for "not set". Treat both that and
 * surrounding padding as absent so saving an unrelated branding field never
 * hides the legal links that the built-in pages now provide.
 */
const legalUrlOrDefault = (
  value: string | null | undefined,
  fallback: string | null,
): string | null => {
  const trimmed = value?.trim()
  return trimmed || fallback
}

const buildDefaults = (helpItems: TenantHelpItemModel[]): TenantSettings => {
  const env = integrationContextEnv()
  const derived = deriveUrls(
    env.NEXT_PUBLIC_BUILDER_URL,
    env.NEXT_PUBLIC_STORAGE_URL,
    { forceHttps: parseEnvBool(env.FORCE_PUBLIC_HTTPS) },
  )
  const name = "InboxOS"
  return {
    appUrl: derived.appUrl,
    publicRealtimeUrl: derived.publicRealtimeUrl,
    storageUrl: derived.storageUrl,
    name,
    operatorName: resolveOperatorName(name),
    supportEmail: resolveSupportEmail(),
    logoLightUrl: `${derived.appUrl}/brand/logo-full.svg`,
    logoDarkUrl: `${derived.appUrl}/brand/logo-full-dark.svg`,
    faviconUrl: `${derived.appUrl}/brand/logo-icon.svg`,
    theme: null,
    customJS: null,
    customCSS: null,
    // The builder serves both legal pages itself, so an unconfigured
    // deployment still has a privacy policy and terms to link to instead of
    // hiding the notice on the sign-in screen.
    policyUrl: legalUrlOrDefault(
      env.PLATFORM_PRIVACY_POLICY_URL,
      `${derived.appUrl}/privacy`,
    ),
    termsOfServiceUrl: legalUrlOrDefault(
      env.PLATFORM_TERMS_OF_SERVICE_URL,
      `${derived.appUrl}/terms`,
    ),
    signupEmailTemplate: null,
    forgotPasswordEmailTemplate: null,
    magicLinkEmailTemplate: null,
    accountCredentialsEmailTemplate: null,
    helpItems,
  }
}

const getDefaultSettings = async (
  tx?: DatabaseClient,
): Promise<TenantSettings> => {
  const helpItems = tx
    ? await tenantHelpItemService.listByTenant(ROOT_TENANT_ID, tx)
    : await tenantHelpItemService.listByTenant(ROOT_TENANT_ID)
  return buildDefaults(helpItems)
}

/**
 * Settings for the platform itself (root tenant), with no workspace, owner, or
 * hostname in context. Platform-administration flows must use this rather than
 * `resolveTenantSettingsByOwner`: a super admin may also own a reseller
 * `Tenant`, and a platform email must never pick up that reseller's branding.
 */
export const resolvePlatformSettings = async (
  tx?: DatabaseClient,
): Promise<TenantSettings> => await getDefaultSettings(tx)

/**
 * Re-anchor the URL-derived settings to a white-label custom domain.
 * The env defaults key every URL off `NEXT_PUBLIC_BUILDER_URL`; on a custom
 * domain those must instead point at the tenant's own host so that public
 * artifacts (inbox links, ws, fallback brand assets) resolve on the branded
 * domain. White-label domains are always served over HTTPS in production.
 */
const applyCustomDomain = (
  defaults: TenantSettings,
  domain: string,
  storageBaseUrl?: string,
): TenantSettings => {
  const derived = deriveUrls(`https://${domain}`, storageBaseUrl)
  const env = integrationContextEnv()
  return {
    ...defaults,
    appUrl: derived.appUrl,
    publicRealtimeUrl: derived.publicRealtimeUrl,
    storageUrl: derived.storageUrl,
    logoLightUrl: `${derived.appUrl}/brand/logo-full.svg`,
    logoDarkUrl: `${derived.appUrl}/brand/logo-full-dark.svg`,
    faviconUrl: `${derived.appUrl}/brand/logo-icon.svg`,
    // The built-in legal pages are served by whichever host runs the builder,
    // so a branded domain must point at its own copies rather than the
    // platform origin. An explicit env override, or the tenant's own URL
    // applied afterwards, still wins.
    policyUrl: legalUrlOrDefault(
      env.PLATFORM_PRIVACY_POLICY_URL,
      `${derived.appUrl}/privacy`,
    ),
    termsOfServiceUrl: legalUrlOrDefault(
      env.PLATFORM_TERMS_OF_SERVICE_URL,
      `${derived.appUrl}/terms`,
    ),
  }
}

const applyTenantSetting = (
  defaults: TenantSettings,
  setting: TenantModel,
  helpItems: TenantHelpItemModel[],
  enterpriseFeaturesEnabled: boolean,
): TenantSettings => {
  const storageUrl = setting.storageUrl
    ? `${setting.storageUrl.replace(TRAILING_SLASH_RE, "")}/`
    : defaults.storageUrl
  // Branding (name, logos, favicon, theme), custom JS/CSS, and email
  // templates are all gated to Enterprise/Cloud. Without a valid license the
  // stored values are ignored and defaults apply (mail falls back to the
  // built-in templates on null).
  const name = enterpriseFeaturesEnabled
    ? (setting.brandName ?? defaults.name)
    : defaults.name
  return {
    ...defaults,
    storageUrl,
    name,
    // Follows the brand unless the deployment pins its own operator name.
    operatorName: resolveOperatorName(name),
    logoLightUrl:
      enterpriseFeaturesEnabled && setting.logoLightPath
        ? new URL(setting.logoLightPath, storageUrl).toString()
        : defaults.logoLightUrl,
    logoDarkUrl:
      enterpriseFeaturesEnabled && setting.logoDarkPath
        ? new URL(setting.logoDarkPath, storageUrl).toString()
        : defaults.logoDarkUrl,
    faviconUrl:
      enterpriseFeaturesEnabled && setting.faviconPath
        ? new URL(setting.faviconPath, storageUrl).toString()
        : defaults.faviconUrl,
    theme: enterpriseFeaturesEnabled ? (setting.theme ?? null) : null,
    customJS: enterpriseFeaturesEnabled ? (setting.customJs ?? null) : null,
    customCSS: enterpriseFeaturesEnabled ? (setting.customCss ?? null) : null,
    policyUrl: legalUrlOrDefault(setting.policyUrl, defaults.policyUrl),
    termsOfServiceUrl: legalUrlOrDefault(
      setting.termsOfServiceUrl,
      defaults.termsOfServiceUrl,
    ),
    signupEmailTemplate: enterpriseFeaturesEnabled
      ? setting.signupEmailTemplate
      : null,
    forgotPasswordEmailTemplate: enterpriseFeaturesEnabled
      ? setting.forgotPasswordEmailTemplate
      : null,
    magicLinkEmailTemplate: enterpriseFeaturesEnabled
      ? setting.magicLinkEmailTemplate
      : null,
    accountCredentialsEmailTemplate: enterpriseFeaturesEnabled
      ? setting.accountCredentialsEmailTemplate
      : null,
    helpItems,
  }
}

/**
 * Resolve the public-facing tenant settings for a workspace.
 * Merges env-based defaults with the workspace's `Tenant` branding. The root
 * tenant carries null branding, so platform workspaces fall back to defaults.
 * A non-active tenant (suspended) also falls back to defaults.
 */
export const resolveTenantSettings = async (args: {
  workspaceId: string
  tx?: DatabaseClient
}): Promise<TenantSettings> => {
  const workspace = await workspaceService.findById({
    id: args.workspaceId,
    tx: args.tx,
  })
  const tenant = await tenantService.findById(workspace.tenantId)

  if (!tenant?.status || tenant.status !== "active") {
    return getDefaultSettings()
  }

  const [defaults, helpItems] = await Promise.all([
    getDefaultSettings(),
    tenantHelpItemService.listByTenant(tenant.id),
  ])
  return applyTenantSetting(
    defaults,
    tenant,
    helpItems,
    await hasEnterpriseFeatures(),
  )
}

/** Resolve the platform app URL without a workspace, owner, or hostname context. */
export const resolvePlatformAppUrl = (): string => {
  const env = integrationContextEnv()
  return deriveUrls(env.NEXT_PUBLIC_BUILDER_URL, undefined, {
    forceHttps: parseEnvBool(env.FORCE_PUBLIC_HTTPS),
  }).appUrl
}

/**
 * Resolve the tenant and app URL currently serving a tenant's workspaces.
 * A non-active tenant or one without an active custom domain falls back to
 * the platform host, matching request-domain tenant resolution.
 */
export const resolveServingHost = async (
  tenantId: string,
): Promise<{ tenantId: string; appUrl: string }> => {
  if (tenantId === ROOT_TENANT_ID) {
    return {
      tenantId: ROOT_TENANT_ID,
      appUrl: resolvePlatformAppUrl(),
    }
  }

  const tenant = await tenantService.findById(tenantId)
  if (tenant?.status !== "active") {
    return {
      tenantId: ROOT_TENANT_ID,
      appUrl: resolvePlatformAppUrl(),
    }
  }

  const customDomain = await customDomainService.findActiveByTenantId(tenantId)
  if (!customDomain) {
    return {
      tenantId: ROOT_TENANT_ID,
      appUrl: resolvePlatformAppUrl(),
    }
  }

  return {
    tenantId,
    appUrl: deriveUrls(`https://${customDomain.domain}`).appUrl,
  }
}

/**
 * Resolve the app URL that should be embedded in workspace-generated public
 * links. Unlike `resolveTenantSettings`, this applies an active custom domain
 * when the workspace belongs to a non-root tenant.
 */
export const resolveWorkspaceAppUrl = async (args: {
  workspaceId: string
  tx?: DatabaseClient
}): Promise<string> => {
  const workspace = await workspaceService.findById({
    id: args.workspaceId,
    tx: args.tx,
  })

  if (workspace.tenantId !== ROOT_TENANT_ID) {
    const customDomain = await customDomainService.findActiveByTenantId(
      workspace.tenantId,
    )
    if (customDomain) {
      return deriveUrls(`https://${customDomain.domain}`).appUrl
    }
  }

  return resolvePlatformAppUrl()
}

/**
 * Resolve the shared secret used for all realtime authentication.
 */
export const resolveBroadcastSecret = (): string =>
  integrationContextEnv().REALTIME_BROADCAST_SECRET

/**
 * Resolve the validated Redis endpoint used by realtime publishers, preferring
 * the optional dedicated REDIS_REALTIME_URL.
 */
export const resolveRealtimeRedisUrl = (): string => {
  const environment = integrationContextEnv()
  return environment.REDIS_REALTIME_URL ?? environment.REDIS_URL
}

/**
 * Resolve tenant settings for a reseller/owner directly, without a request
 * context. Used by out-of-band flows (e.g. provisioning a sub-account from an
 * admin action) where there is no hostname or workspace to key off. Falls back
 * to env defaults when the owner has no active tenant.
 */
export const resolveTenantSettingsByOwner = async (
  ownerId: string,
): Promise<TenantSettings> => {
  const tenant = await tenantService.findByOwner(ownerId)
  if (!tenant?.status || tenant.status !== "active") {
    return getDefaultSettings()
  }
  const [defaults, helpItems] = await Promise.all([
    getDefaultSettings(),
    tenantHelpItemService.listByTenant(tenant.id),
  ])
  return applyTenantSetting(
    defaults,
    tenant,
    helpItems,
    await hasEnterpriseFeatures(),
  )
}

/**
 * Resolve tenant settings by request hostname (from the `x-domain` header set by
 * the builder proxy). On enterprise/cloud, maps the active CustomDomain to its
 * `Tenant` and applies that tenant's branding. On community, returns env defaults.
 */
export const resolveTenantSettingsByDomain = async (
  domain: string | null | undefined,
): Promise<TenantSettings> => {
  if (!(domain && (await hasEnterpriseFeatures()))) {
    return getDefaultSettings()
  }

  const customDomain = await customDomainService.findActiveByDomain(domain)
  if (!customDomain) {
    return getDefaultSettings()
  }

  const tenant = await tenantService.findById(customDomain.tenantId)
  if (!tenant?.status || tenant.status !== "active") {
    return getDefaultSettings()
  }

  const [defaults, helpItems] = await Promise.all([
    getDefaultSettings(),
    tenantHelpItemService.listByTenant(tenant.id),
  ])
  const env = integrationContextEnv()
  return applyTenantSetting(
    applyCustomDomain(
      defaults,
      customDomain.domain,
      env.NEXT_PUBLIC_STORAGE_URL,
    ),
    tenant,
    helpItems,
    true,
  )
}
