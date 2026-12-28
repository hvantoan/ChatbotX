import { db, sql } from "@inboxos.io/database/client"
import { messageModel } from "@inboxos.io/database/schema"
import { BaseService } from "../base.service"

/** A workspace that has the CB-76 sweep switched on. */
export type AutoReplyUnrepliedWorkspace = {
  id: string
  windowHours: number
}

/**
 * One conversation whose latest non-activity message is a contact message that
 * nothing has answered. `messageId` is that message; `createdAt` is its
 * timestamp (the sweep's ordering key).
 */
export type AutoReplyUnrepliedCandidate = {
  conversationId: string
  contactInboxId: string
  messageId: string
  createdAt: Date
  /** The conversation's bot switch, read from the joined row so the sweep can count skips. */
  botEnabled: boolean
  /** `false` for a bare photo/voice note/file: mirrors `enqueueMessage`'s media-only rule. */
  hasAnswerableContent: boolean
}

export type FindAutoReplyUnrepliedCandidatesInput = {
  workspaceId: string
  /** Oldest message the sweep may answer (`now - windowHours`). */
  windowStart: Date
  /** Newest message the sweep may answer (`now - the 2-minute floor`). */
  olderThan: Date
  /** Keyset cursor of the previous page: the last `(createdAt, messageId)` read. */
  cursor?: { createdAt: Date; messageId: string }
  limit: number
}

/**
 * The keyset predicate for the page after `cursor`, or an empty fragment for
 * the first page.
 *
 * `(createdAt, id) < (cursor.createdAt, cursor.id)` is a row comparison, which
 * is exactly the lexicographic order of the query's
 * `ORDER BY "createdAt" DESC, "id" DESC`: every row after the cursor is
 * strictly older, or equally old with a smaller id. That is what keeps paging
 * correct when several messages share a `createdAt` — the id breaks the tie, so
 * no row is skipped and none is returned twice. Exported so its shape is
 * pinned by a test.
 */
export const autoReplyUnrepliedCursorCondition = (
  cursor: FindAutoReplyUnrepliedCandidatesInput["cursor"],
) =>
  cursor
    ? sql`AND (m."createdAt", m."id") < (${cursor.createdAt.toISOString()}::timestamptz, ${cursor.messageId}::int8)`
    : sql``

class AutoReplyUnrepliedService extends BaseService {
  /**
   * Workspaces with the sweep switched on, read uncached: the switch is
   * expected to take effect on the next tick, not after a cache TTL.
   */
  async listEnabledWorkspaces(): Promise<AutoReplyUnrepliedWorkspace[]> {
    const result = await db.execute<{ id: string; windowHours: number }>(sql`
      SELECT w."id"::text AS "id",
             w."autoReplyUnrepliedWindowHours" AS "windowHours"
      FROM "Workspace" w
      WHERE w."autoReplyUnrepliedEnabled" = true
        AND w."scheduledDeletionAt" IS NULL
      ORDER BY w."id"
    `)

    return result.rows.map((row) => ({
      id: row.id,
      windowHours: Number(row.windowHours),
    }))
  }

  /**
   * The workspace's unanswered conversations, newest first.
   *
   * A row is the conversation's own latest non-activity, non-deleted message,
   * and it is a contact (`incoming`) message: nothing has answered it. The
   * `NOT EXISTS` above it is what makes "latest" true at read time, so an
   * outgoing `bot`/`user`/`api` message after the contact message excludes the
   * conversation by construction, and a newer contact message simply becomes the
   * row instead. It must also be older than the live path's floor and newer
   * than the lookback window, in a conversation that is not archived. A
   * workspace scheduled for deletion never reaches this query because
   * `listEnabledWorkspaces` already drops it.
   *
   * Index-friendly by design: the driving scan is the
   * `Message_workspace_created_idx` range (`workspaceId`, `createdAt` DESC)
   * with `ORDER BY "createdAt" DESC, "id" DESC` matching it, the `NOT EXISTS`
   * probe per row rides `Message_conversation_history_idx`
   * (`conversationId`, `createdAt` DESC, `id` DESC), and the join reads
   * `Conversation` by primary key. No new index is required.
   */
  async findCandidates(
    input: FindAutoReplyUnrepliedCandidatesInput,
  ): Promise<AutoReplyUnrepliedCandidate[]> {
    const result = await db.execute<{
      messageId: string
      conversationId: string
      contactInboxId: string
      createdAt: string | Date
      botEnabled: boolean
      hasAnswerableContent: boolean
    }>(sql`
      SELECT m."id"::text AS "messageId",
             m."conversationId"::text AS "conversationId",
             m."contactInboxId"::text AS "contactInboxId",
             m."createdAt" AS "createdAt",
             c."botEnabled" AS "botEnabled",
             (COALESCE(btrim(m."text"), '') <> ''
               OR m."contentType" = 'refLink') AS "hasAnswerableContent"
      FROM ${messageModel} m
      INNER JOIN "Conversation" c
        ON c."id" = m."conversationId"
       AND c."workspaceId" = m."workspaceId"
      WHERE m."workspaceId" = ${input.workspaceId}::int8
        AND m."createdAt" > ${input.windowStart.toISOString()}::timestamptz
        AND m."createdAt" <= ${input.olderThan.toISOString()}::timestamptz
        AND m."messageType" = 'incoming'
        AND m."senderType" = 'contact'
        AND m."deletedAt" IS NULL
        AND c."archivedAt" IS NULL
        ${autoReplyUnrepliedCursorCondition(input.cursor)}
        AND NOT EXISTS (
          SELECT 1
          FROM ${messageModel} newer
          WHERE newer."conversationId" = m."conversationId"
            AND newer."messageType" <> 'activity'
            AND newer."deletedAt" IS NULL
            AND (newer."createdAt", newer."id") > (m."createdAt", m."id")
        )
      ORDER BY m."createdAt" DESC, m."id" DESC
      LIMIT ${input.limit}
    `)

    return result.rows.map((row) => ({
      conversationId: row.conversationId,
      contactInboxId: row.contactInboxId,
      messageId: row.messageId,
      createdAt:
        row.createdAt instanceof Date ? row.createdAt : new Date(row.createdAt),
      botEnabled: row.botEnabled,
      hasAnswerableContent: row.hasAnswerableContent,
    }))
  }

  /**
   * Tìm tin nhắn mới nhất chưa được phản hồi trong một hội thoại chưa lưu trữ.
   * Trả về `null` nếu tin nhắn mới nhất không phải từ khách hàng.
   */
  async findLatestUnrepliedForConversation(input: {
    workspaceId: string
    conversationId: string
  }): Promise<AutoReplyUnrepliedCandidate | null> {
    const result = await db.execute<{
      messageId: string
      conversationId: string
      contactInboxId: string
      createdAt: string | Date
      botEnabled: boolean
      messageType: string
      senderType: string
      hasAnswerableContent: boolean
    }>(sql`
      SELECT m."id"::text AS "messageId",
             m."conversationId"::text AS "conversationId",
             m."contactInboxId"::text AS "contactInboxId",
             m."createdAt" AS "createdAt",
             c."botEnabled" AS "botEnabled",
             m."messageType" AS "messageType",
             m."senderType" AS "senderType",
             (COALESCE(btrim(m."text"), '') <> ''
               OR m."contentType" = 'refLink') AS "hasAnswerableContent"
      FROM ${messageModel} m
      INNER JOIN "Conversation" c
        ON c."id" = m."conversationId"
       AND c."workspaceId" = m."workspaceId"
      WHERE m."workspaceId" = ${input.workspaceId}::int8
        AND m."conversationId" = ${input.conversationId}::int8
        AND m."messageType" <> 'activity'
        AND m."deletedAt" IS NULL
        AND c."archivedAt" IS NULL
      ORDER BY m."createdAt" DESC, m."id" DESC
      LIMIT 1
    `)

    const row = result.rows[0]
    if (row?.messageType !== "incoming" || row.senderType !== "contact") {
      return null
    }

    return {
      conversationId: row.conversationId,
      contactInboxId: row.contactInboxId,
      messageId: row.messageId,
      createdAt:
        row.createdAt instanceof Date ? row.createdAt : new Date(row.createdAt),
      botEnabled: row.botEnabled,
      hasAnswerableContent: row.hasAnswerableContent,
    }
  }

  /**
   * Tìm tin nhắn đến mới nhất của khách hàng trong hội thoại (kể cả khi sau đó
   * hệ thống đã gửi tin nhắn chờ fallback), phục vụ tạo nháp AI thủ công.
   */
  async findLatestIncomingForConversation(input: {
    workspaceId: string
    conversationId: string
    messageId?: string
  }): Promise<AutoReplyUnrepliedCandidate | null> {
    const messageFilter = input.messageId
      ? sql`AND m."id" = ${input.messageId}::int8`
      : sql``
    const result = await db.execute<{
      messageId: string
      conversationId: string
      contactInboxId: string
      createdAt: string | Date
      botEnabled: boolean
      hasAnswerableContent: boolean
    }>(sql`
      SELECT m."id"::text AS "messageId",
             m."conversationId"::text AS "conversationId",
             m."contactInboxId"::text AS "contactInboxId",
             m."createdAt" AS "createdAt",
             c."botEnabled" AS "botEnabled",
             (COALESCE(btrim(m."text"), '') <> ''
               OR m."contentType" = 'refLink') AS "hasAnswerableContent"
      FROM ${messageModel} m
      INNER JOIN "Conversation" c
        ON c."id" = m."conversationId"
       AND c."workspaceId" = m."workspaceId"
      WHERE m."workspaceId" = ${input.workspaceId}::int8
        AND m."conversationId" = ${input.conversationId}::int8
        AND m."messageType" = 'incoming'
        AND m."senderType" = 'contact'
        AND m."deletedAt" IS NULL
        ${messageFilter}
      ORDER BY m."createdAt" DESC, m."id" DESC
      LIMIT 1
    `)

    const row = result.rows[0]
    if (!row) {
      return null
    }

    return {
      conversationId: row.conversationId,
      contactInboxId: row.contactInboxId,
      messageId: row.messageId,
      createdAt:
        row.createdAt instanceof Date ? row.createdAt : new Date(row.createdAt),
      botEnabled: row.botEnabled,
      hasAnswerableContent: row.hasAnswerableContent,
    }
  }
}

export const autoReplyUnrepliedService = new AutoReplyUnrepliedService()
