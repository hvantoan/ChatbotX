import {
  McpTokenVerificationUnavailableError,
  verifyMcpAccessToken,
} from "@inboxos.io/auth/mcp-resource"
import { isMobileAccessTokenCandidate } from "@inboxos.io/auth/mobile-resource-candidate"
import {
  isWorkspaceScheduledForDeletion,
  mcpOAuthService,
  workspaceApiTokenService,
} from "@inboxos.io/business"
import { withAuditContext } from "@inboxos.io/business/audit"
import { InboxOSException } from "@inboxos.io/business/errors"
import {
  MASTER_AGENT_CREDENTIAL_PREFIX,
  verifyMasterAgentCredential,
} from "@inboxos.io/business/master-agent/internal-credential"
import { hashToken } from "@inboxos.io/business/workspace-api-token/credentials"
import type {
  WorkspaceApiTokenModel,
  WorkspaceModel,
} from "@inboxos.io/database/types"
import { ORPCError } from "@orpc/server"
import { env } from "@/env"
import { logger } from "@/lib/log"
import {
  type MasterAgentWorkspacePrincipal,
  resolveMasterAgentWorkspacePrincipal,
} from "@/lib/master-agent/resolve-master-agent-principal"
import { isMobileMemberRoute } from "@/lib/mobile-auth/member-route-allowlist"
import { mobileCredentialId } from "@/lib/mobile-auth/mobile-credential-id"
import {
  type MobileWorkspacePrincipal,
  resolveMobileWorkspacePrincipal,
} from "@/lib/mobile-auth/resolve-mobile-workspace-principal"
import { assertApiNotRateLimited } from "@/lib/rate-limit/api-rate-limit"
import { getGuestClientIp } from "@/lib/rate-limit/guest-rate-limit"
import {
  assertWorkspaceOwnerAccessForMethod,
  isReadOnlyTokenAllowedMethod,
} from "@/lib/workspace/authorize-workspace-access"
import { type BaseContext, base, type RequestApiToken } from "./context"

const assertNotRateLimited = (
  workspaceId: string,
  resHeaders?: Headers,
): Promise<void> =>
  assertApiNotRateLimited({
    scope: "workspace-token-rate-limit",
    key: workspaceId,
    resHeaders,
  })

// Generous ceiling: this bucket aggregates every workspace behind one egress
// IP, so it must sit well above the per-workspace limit — it only exists to
// stop unauthenticated token-guessing floods, which the per-workspace
// limiter below can never see (an invalid token resolves to no workspace).
const PREAUTH_REQUEST_LIMIT = 600

export const assertPreAuthNotRateLimited = (
  headers: Headers,
  resHeaders?: Headers,
): Promise<void> =>
  assertApiNotRateLimited({
    scope: "workspace-token-preauth-rate-limit",
    key: getGuestClientIp(headers),
    limit: PREAUTH_REQUEST_LIMIT,
    resHeaders,
  })

const JWT_SEGMENT_COUNT = 3

export const extractBearer = (headers: Headers): string | null => {
  const authorization = headers.get("Authorization")
  return authorization?.startsWith("Bearer ") ? authorization.slice(7) : null
}

const invalidTokenError = () =>
  new ORPCError("INVALID_CHATBOT_TOKEN", {
    status: 401,
    message: "Invalid or missing workspace API token",
  })

export const workspaceTokenAuthMidddleware = base.middleware(
  async ({ context, next, procedure }) => {
    // Read before any membership lookup so a permission change racing this
    // request is detected by the realtime gateway (see realtime connect token).
    const requestIssuedAtMs = Date.now()
    const bearerToken = extractBearer(context.headers)
    // Deprecated: accepting the token as a query param leaks it into access
    // logs and browser history. Kept temporarily for existing integrations;
    // logged below so we can see when it's safe to remove.
    const url = context.url ? new URL(context.url) : null
    const apiKeyToken = url?.searchParams.get("token") ?? null
    const token = bearerToken ?? apiKeyToken
    const requestedWorkspaceId =
      context.headers.get("x-workspace-id")?.trim() || undefined
    if (!token) {
      throw invalidTokenError()
    }
    if (!bearerToken && apiKeyToken) {
      logger.warn(
        { path: url?.pathname },
        "Workspace token authenticated via deprecated ?token= query param",
      )
    }

    const isJwtShaped =
      bearerToken !== null &&
      bearerToken.split(".").length === JWT_SEGMENT_COUNT
    const isMasterAgentCandidate =
      isJwtShaped &&
      bearerToken !== null &&
      !isMobileAccessTokenCandidate(bearerToken) &&
      bearerToken.startsWith(MASTER_AGENT_CREDENTIAL_PREFIX)
    // A master-agent credential is verified with an in-process HMAC (no DB
    // or Redis), so verifying it before the IP gate costs nothing. A valid
    // one skips that gate: the worker calls this API without client-IP
    // headers, so every workspace's agent turns would share one IP bucket.
    // The per-workspace limiter below still applies to them.
    const masterAgentPayload =
      isMasterAgentCandidate && bearerToken
        ? await verifyMasterAgentCredential(bearerToken, env.BETTER_AUTH_SECRET)
        : null

    // The IP-keyed gate must run BEFORE hashing/looking up the token: it
    // exists to stop unauthenticated token-guessing floods, and a request
    // already over the ceiling must not pay for a hash + DB/Redis lookup.
    if (!masterAgentPayload) {
      await assertPreAuthNotRateLimited(context.headers, context.resHeaders)
    }

    let mobile: MobileWorkspacePrincipal | undefined
    let workspaceTokenAuth:
      | { workspace: WorkspaceModel; apiToken: WorkspaceApiTokenModel }
      | undefined

    let masterAgent: MasterAgentWorkspacePrincipal | undefined
    if (bearerToken && isJwtShaped) {
      // A mobile access token is tried first — its verifier is equally
      // cheap. Failing both, the master-agent credential (HS256, purpose
      // "master-agent") is verified with WebCrypto; wrong-signature or
      // wrong-purpose tokens fall through to API-token / MCP resolution
      // exactly as before, so this adds no observable behavior for them.
      if (isMobileAccessTokenCandidate(bearerToken)) {
        mobile = await resolveMobileWorkspacePrincipal({
          bearerToken,
          requestedWorkspaceId,
          method: procedure["~orpc"].route.method,
          path: procedure["~orpc"].route.path,
        })
      } else if (isMasterAgentCandidate) {
        // Prefixed master-agent credentials never fall through: an expired or
        // tampered one is a hard 401, not an API-token lookup.
        if (!masterAgentPayload) {
          throw invalidTokenError()
        }
        masterAgent = await resolveMasterAgentWorkspacePrincipal({
          payload: masterAgentPayload,
          requestedWorkspaceId,
        })
      }
    }
    if (!(mobile || masterAgent)) {
      const tokenHash = await hashToken(token)
      try {
        workspaceTokenAuth =
          await workspaceApiTokenService.findWorkspaceByTokenHash({
            tokenHash,
          })
      } catch (error) {
        // The token-row cache (up to 300s TTL) can outlive the workspace it
        // points at if a purge runs before the tag is invalidated — the
        // service's findById then throws notFound instead of returning. That's
        // an auth failure from the caller's perspective, not a server error.
        if (error instanceof InboxOSException && error.code === "notFound") {
          logger.warn(
            { err: error, tokenHash },
            "Workspace token cache pointed at a purged workspace",
          )
          throw invalidTokenError()
        }
        throw error
      }
    }

    let resolved: {
      workspace: WorkspaceModel
      apiToken: RequestApiToken
      audit: { userId: string; source: string }
    }
    if (workspaceTokenAuth) {
      resolved = {
        workspace: workspaceTokenAuth.workspace,
        apiToken: {
          id: workspaceTokenAuth.apiToken.id,
          workspaceId: workspaceTokenAuth.apiToken.workspaceId,
          permission: workspaceTokenAuth.apiToken.permission,
          scopes: workspaceTokenAuth.apiToken.scopes,
          isDefault: workspaceTokenAuth.apiToken.isDefault,
        },
        // API-token calls are attributed to the workspace owner because an
        // opaque token has no individual user identity to audit.
        audit: {
          userId: workspaceTokenAuth.workspace.ownerId,
          source: `api-token:${workspaceTokenAuth.apiToken.id}`,
        },
      }
    } else if (masterAgent) {
      resolved = {
        workspace: masterAgent.workspace,
        apiToken: masterAgent.apiToken,
        audit: masterAgent.audit,
      }
    } else if (mobile) {
      resolved = {
        workspace: mobile.workspace,
        apiToken: mobile.apiToken,
        audit: {
          userId: mobile.user.id,
          source: `mobile:${mobile.deviceId ?? "unknown"}`,
        },
      }
    } else {
      if (!bearerToken || bearerToken.split(".").length !== JWT_SEGMENT_COUNT) {
        throw invalidTokenError()
      }

      // OAuth access tokens are JWTs. Mobile-token candidates were resolved
      // before hashing, so this fallback verifies only MCP OAuth credentials.
      const { auth } = await import("@/lib/auth/auth")
      const mcpAccessToken = await verifyMcpAccessToken(
        auth,
        bearerToken,
      ).catch((error: unknown) => {
        if (error instanceof McpTokenVerificationUnavailableError) {
          throw new ORPCError("SERVICE_UNAVAILABLE", {
            message: "Token verification is temporarily unavailable",
          })
        }
        throw error
      })
      if (!mcpAccessToken) {
        throw invalidTokenError()
      }

      // OAuth calls retain the real user identity and OAuth client source.
      const oauth = await mcpOAuthService.resolvePrincipal({
        clientId: mcpAccessToken.clientId,
        userId: mcpAccessToken.userId,
        workspaceId: requestedWorkspaceId,
      })

      if (oauth.kind === "invalidToken") {
        throw invalidTokenError()
      }
      if (oauth.kind === "forbidden") {
        throw new ORPCError("FORBIDDEN", {
          message: "Account has no access to this workspace",
        })
      }
      if (oauth.kind === "workspaceSelectionRequired") {
        const workspaces = oauth.workspaces
          .map((workspace) => `${workspace.id} (${workspace.name})`)
          .join(", ")
        throw new ORPCError("WORKSPACE_SELECTION_REQUIRED", {
          status: 400,
          message: `This account has access to ${oauth.workspaces.length} workspaces. Disconnect and reconnect this MCP client to choose one on the consent screen, or add ?workspace_id=<id> to the MCP server URL (or send the x-workspace-id header). Available: ${workspaces}`,
        })
      }

      resolved = {
        workspace: oauth.principal.workspace,
        apiToken: {
          id: `oauth:${oauth.principal.clientId}:${oauth.principal.user.id}`,
          workspaceId: oauth.principal.workspace.id,
          permission: "full",
          scopes: null,
          isDefault: false,
        },
        audit: {
          userId: oauth.principal.user.id,
          source: `mcp-oauth:${oauth.principal.clientId}`,
        },
      }
    }
    const { workspace, apiToken } = resolved

    // A mobile principal is limited per user, not through the workspace
    // bucket shared by every API token and integration of the workspace.
    await (mobile
      ? assertApiNotRateLimited({
          scope: "mobile-user-rate-limit",
          key: mobile.user.id,
          resHeaders: context.resHeaders,
        })
      : assertNotRateLimited(workspace.id, context.resHeaders))

    if (isWorkspaceScheduledForDeletion(workspace)) {
      throw new ORPCError("FORBIDDEN", {
        message: "Workspace deletion scheduled",
      })
    }

    const method = procedure["~orpc"].route.method
    const path = procedure["~orpc"].route.path

    // A non-superAdmin member credential shares the mobile allowlist: the
    // public router's hundreds of operations are written for workspace-level
    // tokens, and only the reviewed routes apply member scoping in their
    // handler (`lib/public-api/member-scope.ts`); everything else is closed
    // (403) so `contacts.bulkDelete` or the export cannot act with the
    // derived broad scope where the member's granular flags would deny it.
    if (
      masterAgent?.member &&
      masterAgent.member.permissions.superAdmin !== true &&
      !isMobileMemberRoute(method, path)
    ) {
      throw new ORPCError("FORBIDDEN", {
        message: "This operation is not available to member principals",
      })
    }

    // Read-only tokens may only GET/HEAD (plus a narrow, explicit allowlist
    // of POST-for-read routes — see `READ_ONLY_TOKEN_ALLOWED_POST_PATHS`) —
    // unlike the owner-quota gate below, DELETE is not exempt here: a
    // read_only token must not be able to delete data. Checked before the
    // owner-quota gate — no DB call needed to enforce this.
    if (
      apiToken.permission === "read_only" &&
      !isReadOnlyTokenAllowedMethod(method, path)
    ) {
      throw new ORPCError("FORBIDDEN", {
        message: "Read-only token cannot perform this operation",
      })
    }

    // Owner-quota/trial gate — mirrors workspaceActionClient in safe-action.ts.
    // Reads and deletes stay open (invariant #14).
    await assertWorkspaceOwnerAccessForMethod({
      method,
      path,
      ownerId: workspace.ownerId,
    })

    let apiCredentialId = resolved.audit.source
    if (workspaceTokenAuth) {
      apiCredentialId = `api-token:${apiToken.id}`
    }
    if (mobile) {
      apiCredentialId = mobileCredentialId(mobile)
    }

    return await withAuditContext(
      {
        userId: resolved.audit.userId,
        workspaceId: workspace.id,
        ipAddress: getGuestClientIp(context.headers),
        userAgent: context.headers.get("user-agent") ?? undefined,
        source: resolved.audit.source,
      },
      () =>
        next({
          context: {
            workspace,
            apiToken,
            apiCredentialId,
            ...(mobile && {
              user: mobile.user,
              member: mobile.member,
              mobileDeviceId: mobile.deviceId ?? undefined,
              requestIssuedAtMs,
            }),
            ...(masterAgent?.member && {
              user: masterAgent.user as NonNullable<
                MasterAgentWorkspacePrincipal["user"]
              >,
              member: masterAgent.member,
              requestIssuedAtMs,
            }),
          } satisfies Partial<BaseContext>,
        }),
    )
  },
)
