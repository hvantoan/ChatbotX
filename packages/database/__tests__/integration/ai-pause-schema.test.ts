// @vitest-environment node

/**
 * The AI pause tables against a real Postgres: the draft unique key, the
 * channel "NULL means inherit" storage and the workspace-only kill switch. All
 * three are constraints/indexes the mock-level tests cannot prove.
 *
 * Skipped unless `DATABASE_URL` points at a reachable database; run it with
 * `pnpm --filter @inboxos.io/database test:db`.
 */

import { and, eq } from "drizzle-orm"
import { drizzle } from "drizzle-orm/node-postgres"
import { Client } from "pg"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import { ROOT_TENANT_ID } from "../../src/partials/shared"
import { relations } from "../../src/relations"
import { aiDraftRepository } from "../../src/repositories/ai-draft/repository"
import { aiPauseSettingsRepository } from "../../src/repositories/ai-pause-settings/repository"
// biome-ignore lint/performance/noNamespaceImport: mirrors how src/client.ts builds the db
import * as schema from "../../src/schema"
import { realDatabaseUrl } from "./database-url"

const databaseUrl = realDatabaseUrl()

const createDatabase = (client: Client) =>
  drizzle({ client, schema, relations })

describe.skipIf(!databaseUrl)("AI pause schema against Postgres", () => {
  let client: Client
  let db: ReturnType<typeof createDatabase>
  let ownerId: string
  let workspaceId: string
  let otherWorkspaceId: string
  let conversationId: string

  beforeAll(async () => {
    client = new Client({ connectionString: databaseUrl as string })
    await client.connect()
    db = createDatabase(client)
    // A real database always carries the seeded root tenant (it is defaulted on
    // every user); a fresh schema-only fixture has none.
    await db
      .insert(schema.tenantModel)
      .values({ id: ROOT_TENANT_ID, status: "active" })
      .onConflictDoNothing()
    const stamp = `${Date.now()}-${Math.random()}`
    const [owner] = await db
      .insert(schema.userModel)
      .values({ email: `ai-pause-owner-${stamp}@example.test` })
      .returning({ id: schema.userModel.id })
    ownerId = owner.id
    const [workspace] = await db
      .insert(schema.workspaceModel)
      .values({ name: "ai-pause-a", ownerId })
      .returning({ id: schema.workspaceModel.id })
    workspaceId = workspace.id
    const [other] = await db
      .insert(schema.workspaceModel)
      .values({ name: "ai-pause-b", ownerId })
      .returning({ id: schema.workspaceModel.id })
    otherWorkspaceId = other.id
  })

  afterAll(async () => {
    await db
      .delete(schema.workspaceModel)
      .where(eq(schema.workspaceModel.id, workspaceId))
    await db
      .delete(schema.workspaceModel)
      .where(eq(schema.workspaceModel.id, otherWorkspaceId))
    await db.delete(schema.userModel).where(eq(schema.userModel.id, ownerId))
    await client.end()
  })

  const newConversation = async (): Promise<string> => {
    const [contact] = await db
      .insert(schema.contactModel)
      .values({ workspaceId })
      .returning({ id: schema.contactModel.id })
    const [conversation] = await db
      .insert(schema.conversationModel)
      .values({ workspaceId, contactId: contact.id })
      .returning({ id: schema.conversationModel.id })
    return conversation.id
  }

  test("a retried draft keeps one row per customer turn and never rewrites a resolved one", async () => {
    conversationId = await newConversation()
    const turn = {
      workspaceId,
      conversationId,
      triggerMessageId: "900001",
      reason: "ai_paused" as const,
    }

    const first = await aiDraftRepository.upsert(
      { ...turn, content: "first attempt" },
      db,
    )
    const retried = await aiDraftRepository.upsert(
      { ...turn, content: "second attempt" },
      db,
    )

    const rows = await db
      .select()
      .from(schema.aiDraftModel)
      .where(
        and(
          eq(schema.aiDraftModel.workspaceId, workspaceId),
          eq(schema.aiDraftModel.conversationId, conversationId),
        ),
      )
    // The unique key turned the retry into an update, not a second row.
    expect(rows).toHaveLength(1)
    expect(retried?.id).toBe(first?.id)
    expect(rows[0]?.content).toBe("second attempt")
    expect(rows[0]?.status).toBe("pending")

    await aiDraftRepository.markStatus(
      {
        workspaceId,
        draftId: rows[0].id,
        status: "used",
        sentMessageId: "900002",
      },
      db,
    )
    const afterResolution = await aiDraftRepository.upsert(
      { ...turn, content: "late retry" },
      db,
    )
    const [resolved] = await db
      .select()
      .from(schema.aiDraftModel)
      .where(eq(schema.aiDraftModel.id, rows[0].id))
    expect(afterResolution).toBeNull()
    expect(resolved?.content).toBe("second attempt")
    expect(resolved?.status).toBe("used")
    expect(resolved?.sentMessageId).toBe("900002")
    expect(resolved?.resolvedAt).not.toBeNull()
  })

  test("a channel row stores NULL for every field it inherits", async () => {
    const [inbox] = await db
      .insert(schema.inboxModel)
      .values({
        workspaceId,
        name: "ai-pause-inbox",
        channel: "messenger",
        sourceId: `ai-pause-inbox-${workspaceId}`,
      })
      .returning({ id: schema.inboxModel.id })

    await aiPauseSettingsRepository.upsertWorkspace(
      {
        workspaceId,
        staffReplyAutoPauseEnabled: true,
        staffReplyAutoPauseMinutes: 45,
        workingHoursId: null,
        scheduleDirection: "pause_outside_hours",
        defaultMode: "paused",
      },
      db,
    )
    await aiPauseSettingsRepository.upsertChannel(
      {
        workspaceId,
        inboxId: inbox.id,
        staffReplyAutoPauseEnabled: null,
        staffReplyAutoPauseMinutes: null,
        workingHoursId: null,
        scheduleDirection: null,
        defaultMode: null,
      },
      db,
    )

    const channel = await aiPauseSettingsRepository.findChannel(
      { workspaceId, inboxId: inbox.id },
      db,
    )
    // Inherit is a stored NULL, not a copied workspace value.
    expect(channel).toMatchObject({
      staffReplyAutoPauseEnabled: null,
      staffReplyAutoPauseMinutes: null,
      workingHoursId: null,
      scheduleDirection: null,
      defaultMode: null,
    })
    const workspace = await aiPauseSettingsRepository.findWorkspace(
      workspaceId,
      db,
    )
    expect(workspace).toMatchObject({
      staffReplyAutoPauseMinutes: 45,
      scheduleDirection: "pause_outside_hours",
      defaultMode: "paused",
    })

    // A partial override keeps the other fields inherited.
    await aiPauseSettingsRepository.upsertChannel(
      {
        workspaceId,
        inboxId: inbox.id,
        staffReplyAutoPauseEnabled: false,
        staffReplyAutoPauseMinutes: null,
        workingHoursId: null,
        scheduleDirection: null,
        defaultMode: null,
      },
      db,
    )
    const partial = await aiPauseSettingsRepository.findChannel(
      { workspaceId, inboxId: inbox.id },
      db,
    )
    expect(partial).toMatchObject({
      staffReplyAutoPauseEnabled: false,
      staffReplyAutoPauseMinutes: null,
    })

    // Clearing puts every field back to inherited.
    await aiPauseSettingsRepository.clearChannelOverrides(
      { workspaceId, inboxId: inbox.id },
      db,
    )
    const cleared = await aiPauseSettingsRepository.findChannel(
      { workspaceId, inboxId: inbox.id },
      db,
    )
    expect(cleared?.staffReplyAutoPauseEnabled).toBeNull()

    const [workspaceRows] = await db
      .select({ id: schema.aiPauseSettingsModel.id })
      .from(schema.aiPauseSettingsModel)
      .where(
        and(
          eq(schema.aiPauseSettingsModel.workspaceId, workspaceId),
          eq(schema.aiPauseSettingsModel.id, workspace.id),
        ),
      )
    // The workspace row was replaced, not duplicated.
    expect(workspaceRows?.id).toBe(workspace.id)
  })

  test("disjoint partial channel writes both survive the upsert conflict", async () => {
    const [inbox] = await db
      .insert(schema.inboxModel)
      .values({
        workspaceId,
        name: "ai-pause-partial-inbox",
        channel: "messenger",
        sourceId: `ai-pause-partial-inbox-${workspaceId}`,
      })
      .returning({ id: schema.inboxModel.id })

    await aiPauseSettingsRepository.upsertChannel(
      { workspaceId, inboxId: inbox.id, defaultMode: "paused" },
      db,
    )
    await aiPauseSettingsRepository.upsertChannel(
      { workspaceId, inboxId: inbox.id, staffReplyAutoPauseMinutes: 30 },
      db,
    )

    const row = await aiPauseSettingsRepository.findChannel(
      { workspaceId, inboxId: inbox.id },
      db,
    )
    expect(row).toMatchObject({
      defaultMode: "paused",
      staffReplyAutoPauseMinutes: 30,
      workingHoursId: null,
    })
  })

  test("the kill switch lives on the workspace row and creates it when missing", async () => {
    const enabledAt = new Date("2026-12-08T09:00:00.000Z")

    await aiPauseSettingsRepository.setKillSwitch(
      {
        workspaceId: otherWorkspaceId,
        enabled: true,
        enabledAt,
        enabledByUserId: ownerId,
        reason: "incident",
      },
      db,
    )
    const enabled = await aiPauseSettingsRepository.findWorkspace(
      otherWorkspaceId,
      db,
    )
    expect(enabled).toMatchObject({
      killSwitchEnabled: true,
      killSwitchEnabledByUserId: ownerId,
      killSwitchReason: "incident",
      staffReplyAutoPauseMinutes: null,
    })
    expect(enabled?.killSwitchEnabledAt?.getTime()).toBe(enabledAt.getTime())

    await aiPauseSettingsRepository.setKillSwitch(
      { workspaceId: otherWorkspaceId, enabled: false },
      db,
    )
    const disabled = await aiPauseSettingsRepository.findWorkspace(
      otherWorkspaceId,
      db,
    )
    expect(disabled).toMatchObject({
      killSwitchEnabled: false,
      killSwitchEnabledAt: null,
      killSwitchEnabledByUserId: null,
      killSwitchReason: null,
    })
  })
})
