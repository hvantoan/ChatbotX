import { and, db, eq, isDatabaseError } from "@inboxos.io/database/client"
import {
  connectionModel,
  integrationModel,
  integrationOpenaiCompatibleModel,
} from "@inboxos.io/database/schema"
import {
  AuthType,
  type SecretTextAuthValue,
  secretTextAuthSchema,
} from "@inboxos.io/sdk"
import { createId } from "@inboxos.io/utils"
import { openaiCompatibleHealthKey } from "../ai-provider-health/rules"
import { clearProviderHealth } from "../ai-provider-health/store"
import { BaseService } from "../base.service"
import {
  encryptAiProviderAuth,
  resolveAiProviderAuth,
} from "../connection/store-bindings"
import {
  conflictException,
  connectionAlreadyConnectedException,
  connectionCredentialsRejectedException,
  InboxOSException,
  notFoundException,
  validationException,
} from "../errors"
import {
  normalizeOpenaiCompatibleBaseUrl,
  validateOpenaiCompatibleBaseUrlForEnvironment,
} from "./validate-base-url"
import { verifyOpenaiCompatibleProvider } from "./verify"

const PRESET_UNIQUE_INDEX = "IntegrationOpenaiCompatible_workspaceId_preset_key"
const CONNECTION_SOURCE_UNIQUE_INDEX =
  "Connection_workspaceId_provider_sourceId_key"

export class OpenaiCompatiblePresetAlreadyConnectedError extends InboxOSException {
  constructor() {
    super(
      "OpenAI-compatible preset is already connected",
      "presetAlreadyConnected",
      409,
    )
    this.name = "OpenaiCompatiblePresetAlreadyConnectedError"
  }
}

export const isOpenaiCompatiblePresetAlreadyConnectedError = (
  error: unknown,
): error is OpenaiCompatiblePresetAlreadyConnectedError =>
  error instanceof OpenaiCompatiblePresetAlreadyConnectedError ||
  (error instanceof InboxOSException && error.code === "presetAlreadyConnected")

/**
 * An endpoint the connect/update probe could not reach. Keeps the public
 * `invalidBaseUrl` code (the API contract does not distinguish it from a
 * malformed URL), while the builder forms detect the class to show their own
 * `providerUnreachable` message. Carries no `data` so the public error message
 * stays byte-identical to a plain `invalidBaseUrl` rejection.
 */
export class OpenaiCompatibleProviderUnreachableError extends InboxOSException {
  constructor() {
    super(
      "OpenAI-compatible base URL could not be verified.",
      "invalidBaseUrl",
      400,
    )
    this.name = "OpenaiCompatibleProviderUnreachableError"
  }
}

export const isOpenaiCompatibleProviderUnreachableError = (
  error: unknown,
): error is OpenaiCompatibleProviderUnreachableError =>
  error instanceof OpenaiCompatibleProviderUnreachableError ||
  (error instanceof InboxOSException &&
    error.name === "OpenaiCompatibleProviderUnreachableError")

const isUniqueConstraintViolation = (
  error: unknown,
  constraint: string,
): boolean =>
  isDatabaseError(error) &&
  error.cause.code === "23505" &&
  "constraint" in error.cause &&
  error.cause.constraint === constraint

const isPresetUniqueViolation = (error: unknown): boolean =>
  isUniqueConstraintViolation(error, PRESET_UNIQUE_INDEX)

const isConnectionSourceUniqueViolation = (error: unknown): boolean =>
  isUniqueConstraintViolation(error, CONNECTION_SOURCE_UNIQUE_INDEX)

export type ConnectOpenaiCompatibleInput = {
  workspaceId: string
  name: string
  preset: string
  baseURL: string
  defaultModel: string
  apiKey: string
  autoReply?: boolean
  enabled?: boolean
}

export type UpdateOpenaiCompatibleInput = Partial<
  Omit<ConnectOpenaiCompatibleInput, "workspaceId">
>

export type UpdateOpenaiCompatibleWithVerificationInput =
  UpdateOpenaiCompatibleInput & {
    resolveDefaultModel?: (preset: string) => string
  }

class IntegrationOpenaiCompatibleService extends BaseService {
  listByWorkspaceId(workspaceId: string) {
    return db.query.integrationOpenaiCompatibleModel.findMany({
      where: { workspaceId },
      orderBy: (table, { asc }) => [asc(table.createdAt)],
    })
  }

  /**
   * The row embeddings fall back to. `packages/ai`'s embedding resolver and the
   * AI-file gate both read this, so "an embedding provider is configured" means
   * the same thing in both places. Auth is left encrypted here: callers that
   * need the key decrypt it themselves.
   */
  findEnabledEmbeddingIntegration(workspaceId: string) {
    return db.query.integrationOpenaiCompatibleModel.findFirst({
      where: { enabled: true, workspaceId },
      orderBy: (table, { asc }) => [asc(table.createdAt)],
    })
  }

  async findByWorkspaceIdAndId(props: { workspaceId: string; id: string }) {
    const row = await db.query.integrationOpenaiCompatibleModel.findFirst({
      where: { workspaceId: props.workspaceId, id: props.id },
    })
    return row ? await this.withDecryptedAuth(row) : row
  }

  async findByWorkspaceIdAndIntegrationId(props: {
    workspaceId: string
    integrationId: string
  }) {
    const row = await db.query.integrationOpenaiCompatibleModel.findFirst({
      where: {
        workspaceId: props.workspaceId,
        integrationId: props.integrationId,
      },
    })
    return row ? await this.withDecryptedAuth(row) : row
  }

  private async withDecryptedAuth<
    TRow extends {
      workspaceId: string
      auth: unknown
      encryptedAuth?: unknown
    },
  >(row: TRow) {
    if (row.encryptedAuth === null || row.encryptedAuth === undefined) {
      return row
    }
    return {
      ...row,
      auth: await resolveAiProviderAuth({
        provider: "openaiCompatible",
        workspaceId: row.workspaceId,
        auth: row.auth,
        encryptedAuth: row.encryptedAuth,
      }),
    }
  }

  async findByWorkspaceIdAndAnyId(props: { workspaceId: string; id: string }) {
    const bySatelliteId = await this.findByWorkspaceIdAndId(props)
    if (bySatelliteId) {
      return bySatelliteId
    }
    return await this.findByWorkspaceIdAndIntegrationId({
      workspaceId: props.workspaceId,
      integrationId: props.id,
    })
  }

  private async ensurePresetAvailable(props: {
    workspaceId: string
    preset?: string
    excludeId?: string
  }) {
    if (!props.preset || props.preset === "custom") {
      return
    }

    const existing = await db.query.integrationOpenaiCompatibleModel.findMany({
      where: {
        workspaceId: props.workspaceId,
        preset: props.preset,
      },
      columns: { id: true },
    })

    if (existing.some((row) => row.id !== props.excludeId)) {
      throw new OpenaiCompatiblePresetAlreadyConnectedError()
    }
  }

  async connect(props: ConnectOpenaiCompatibleInput) {
    const auth = this.createAuth(props.apiKey)
    const encryptedAuth = auth
      ? await encryptAiProviderAuth(
          { provider: "openaiCompatible", workspaceId: props.workspaceId },
          auth,
        )
      : null
    const baseURL = await validateOpenaiCompatibleBaseUrlForEnvironment(
      props.baseURL,
    )

    await this.ensurePresetAvailable({
      workspaceId: props.workspaceId,
      preset: props.preset,
    })

    try {
      await db.transaction(async (tx) => {
        const [integration] = await tx
          .insert(integrationModel)
          .values({
            id: createId(),
            workspaceId: props.workspaceId,
            integrationType: "openaiCompatible",
          })
          .returning()

        if (!integration) {
          throw new Error("Failed to create integration record")
        }

        await tx.insert(integrationOpenaiCompatibleModel).values({
          id: createId(),
          auth: auth ? {} : null,
          encryptedAuth,
          autoReply: props.autoReply ?? false,
          baseURL,
          defaultModel: props.defaultModel,
          enabled: props.enabled ?? true,
          integrationId: integration.id,
          name: props.name,
          preset: props.preset,
          workspaceId: props.workspaceId,
        })
      })
    } catch (error) {
      if (isPresetUniqueViolation(error)) {
        throw new OpenaiCompatiblePresetAlreadyConnectedError()
      }
      if (isConnectionSourceUniqueViolation(error)) {
        throw connectionAlreadyConnectedException()
      }
      throw error
    }

    await this.audit("connect", "connected a new OpenAI-compatible integration")
  }

  async update(
    workspaceId: string,
    id: string,
    data: UpdateOpenaiCompatibleInput,
    options?: {
      expectedBaseURL?: string
    },
  ) {
    const existing = await this.findByWorkspaceIdAndId({ workspaceId, id })
    if (!existing) {
      throw notFoundException("OpenAI-compatible integration not found")
    }

    await this.ensurePresetAvailable({
      workspaceId,
      preset: data.preset,
      excludeId: id,
    })

    const { apiKey, baseURL: rawBaseURL, ...rest } = data
    const trimmedApiKey = apiKey?.trim()
    const baseURL =
      rawBaseURL === undefined
        ? undefined
        : await validateOpenaiCompatibleBaseUrlForEnvironment(
            normalizeOpenaiCompatibleBaseUrl(rawBaseURL),
          )

    const nextAuth = trimmedApiKey ? this.createAuth(trimmedApiKey) : null
    const updateValues = {
      ...rest,
      ...(baseURL === undefined ? {} : { baseURL }),
      ...(nextAuth
        ? {
            auth: {},
            encryptedAuth: await encryptAiProviderAuth(
              { provider: "openaiCompatible", workspaceId },
              nextAuth,
            ),
          }
        : {}),
    }
    if (Object.values(updateValues).every((value) => value === undefined)) {
      return existing
    }

    const syncBaseUrl =
      baseURL !== undefined && baseURL !== existing.baseURL
        ? baseURL
        : undefined
    const syncDisplayName =
      rest.name !== undefined && rest.name !== existing.name
        ? rest.name
        : undefined

    let updatedRow: typeof existing | undefined
    try {
      updatedRow = await db.transaction(async (tx) => {
        const [row] = await tx
          .update(integrationOpenaiCompatibleModel)
          .set(updateValues)
          .where(
            and(
              eq(integrationOpenaiCompatibleModel.id, id),
              eq(integrationOpenaiCompatibleModel.workspaceId, workspaceId),
              ...(options?.expectedBaseURL === undefined
                ? []
                : [
                    eq(
                      integrationOpenaiCompatibleModel.baseURL,
                      options.expectedBaseURL,
                    ),
                  ]),
            ),
          )
          .returning()

        if (!row) {
          throw conflictException(
            "OpenAI-compatible integration was updated concurrently; retry the request.",
            "conflict",
          )
        }

        if (syncBaseUrl !== undefined || syncDisplayName !== undefined) {
          await tx
            .update(connectionModel)
            .set({
              ...(syncBaseUrl === undefined ? {} : { sourceId: syncBaseUrl }),
              ...(syncDisplayName === undefined
                ? {}
                : { displayName: syncDisplayName }),
            })
            .where(
              and(
                eq(connectionModel.workspaceId, workspaceId),
                eq(connectionModel.provider, "openaiCompatible"),
                eq(connectionModel.integrationId, existing.integrationId),
              ),
            )
        }

        return row
      })
    } catch (error) {
      if (isPresetUniqueViolation(error)) {
        throw new OpenaiCompatiblePresetAlreadyConnectedError()
      }
      if (isConnectionSourceUniqueViolation(error)) {
        throw connectionAlreadyConnectedException()
      }
      throw error
    }

    await this.audit(
      "update",
      "updated the OpenAI-compatible integration configuration",
    )

    /**
     * Lưu cấu hình là một trong ba cách xóa trạng thái hỏng của provider (CB-79).
     * `updateWithVerification` đi qua đây nên chỉ cần một điểm gọi.
     */
    await clearProviderHealth({
      workspaceId,
      providerKey: openaiCompatibleHealthKey(id),
    })

    return updatedRow ?? existing
  }

  async updateWithVerification(
    workspaceId: string,
    id: string,
    data: UpdateOpenaiCompatibleWithVerificationInput,
  ) {
    const existing = await this.findByWorkspaceIdAndId({ workspaceId, id })
    if (!existing) {
      throw notFoundException("OpenAI-compatible integration not found")
    }

    await this.ensurePresetAvailable({
      workspaceId,
      preset: data.preset,
      excludeId: id,
    })

    const { resolveDefaultModel, apiKey, baseURL: rawBaseURL, ...rest } = data
    const trimmedApiKey = apiKey?.trim()

    let validatedBaseUrl: string | undefined
    let baseUrlChanged = false
    if (rawBaseURL !== undefined) {
      const normalizedExistingBaseUrl = normalizeOpenaiCompatibleBaseUrl(
        existing.baseURL,
      )
      const normalizedCandidate = normalizeOpenaiCompatibleBaseUrl(rawBaseURL)
      const existingOrigin = new URL(normalizedExistingBaseUrl).origin
      const candidateOrigin = new URL(normalizedCandidate).origin
      if (candidateOrigin !== existingOrigin && !trimmedApiKey) {
        throw validationException(
          "apiKey",
          "Provide an API key when changing baseURL to a different origin.",
        )
      }
      baseUrlChanged = normalizedCandidate !== normalizedExistingBaseUrl
      validatedBaseUrl =
        await validateOpenaiCompatibleBaseUrlForEnvironment(normalizedCandidate)
    }

    const verifiedCredentialsOrEndpoint = Boolean(
      trimmedApiKey || baseUrlChanged,
    )
    if (verifiedCredentialsOrEndpoint) {
      const effectiveBaseUrl =
        validatedBaseUrl ??
        (await validateOpenaiCompatibleBaseUrlForEnvironment(existing.baseURL))
      const existingAuth = secretTextAuthSchema.safeParse(existing.auth)
      const verifyResult = await verifyOpenaiCompatibleProvider({
        apiKey:
          trimmedApiKey ||
          (existingAuth.success ? existingAuth.data.secretText : undefined),
        baseURL: effectiveBaseUrl,
      })

      if (!verifyResult.ok) {
        if (verifyResult.reason === "unsafe_base_url") {
          throw new InboxOSException(
            "OpenAI-compatible base URL is not allowed.",
            "ssrfBlocked",
            400,
          )
        }
        if (verifyResult.reason === "unreachable") {
          throw new OpenaiCompatibleProviderUnreachableError()
        }
        throw connectionCredentialsRejectedException(
          "OpenAI-compatible API key was rejected.",
        )
      }
    }

    const shouldResolveDefaultModel =
      rest.defaultModel === undefined &&
      rest.preset !== undefined &&
      rest.preset !== existing.preset &&
      resolveDefaultModel !== undefined

    return await this.update(
      workspaceId,
      id,
      {
        ...rest,
        ...(validatedBaseUrl === undefined
          ? {}
          : { baseURL: validatedBaseUrl }),
        ...(trimmedApiKey ? { apiKey: trimmedApiKey } : {}),
        ...(shouldResolveDefaultModel
          ? { defaultModel: resolveDefaultModel(rest.preset as string) }
          : {}),
      },
      verifiedCredentialsOrEndpoint || validatedBaseUrl !== undefined
        ? { expectedBaseURL: existing.baseURL }
        : undefined,
    )
  }

  async disconnect(workspaceId: string, id: string) {
    const existing = await this.findByWorkspaceIdAndId({ workspaceId, id })
    if (!existing) {
      return
    }
    await db
      .delete(integrationModel)
      .where(eq(integrationModel.id, existing.integrationId))

    await this.audit(
      "disconnect",
      "disconnected the OpenAI-compatible integration",
    )
  }

  private createAuth(apiKey?: string | null): SecretTextAuthValue | null {
    const secretText = apiKey?.trim()
    if (!secretText) {
      return null
    }
    return {
      authType: AuthType.secretText,
      secretText,
    }
  }
}

export const integrationOpenaiCompatibleService =
  new IntegrationOpenaiCompatibleService()
