// @vitest-environment node

/**
 * `listSessions` keyword search against a real database: the keyword narrows
 * the caller's own sessions (never another principal's) and keeps the keyset
 * pages consistent. Commits for real, so each test deletes what it created.
 */

import { db, eq } from "@inboxos.io/database/client"
import {
  masterAgentMessageModel,
  userModel,
  workspaceModel,
} from "@inboxos.io/database/schema"
import { createId } from "@inboxos.io/utils"
import { afterEach, describe, expect, test, vi } from "vitest"
import { masterAgentService } from "../../src/master-agent/service"

// No audit recorder is registered in a test process.
vi.mock("../../src/audit/dispatcher", () => ({
  dispatchAuditRecord: vi.fn(),
}))

/** The shared Vitest preset uses a non-routable port so DB suites self-skip. */
const realDatabaseUrl = (): string | null => {
  const url = process.env.DATABASE_URL
  if (!url) {
    return null
  }
  try {
    return new URL(url).port === "1" ? null : url
  } catch {
    return null
  }
}

describe.skipIf(!realDatabaseUrl())("listSessions keyword search", () => {
  const cleanup: { workspaceIds: string[]; userIds: string[] } = {
    workspaceIds: [],
    userIds: [],
  }

  afterEach(async () => {
    for (const id of cleanup.workspaceIds.splice(0)) {
      await db.delete(workspaceModel).where(eq(workspaceModel.id, id))
    }
    for (const id of cleanup.userIds.splice(0)) {
      await db.delete(userModel).where(eq(userModel.id, id))
    }
  })

  const newWorkspace = async (): Promise<{
    workspaceId: string
    ownerId: string
  }> => {
    const owner = await newUser()
    const [workspace] = await db
      .insert(workspaceModel)
      .values({ name: `cb39-${createId()}`, ownerId: owner })
      .returning({ id: workspaceModel.id })
    cleanup.workspaceIds.push(workspace.id)
    return { workspaceId: workspace.id, ownerId: owner }
  }

  const newUser = async (): Promise<string> => {
    const [user] = await db
      .insert(userModel)
      .values({ email: `cb39-${createId()}@example.test` })
      .returning({ id: userModel.id })
    cleanup.userIds.push(user.id)
    return user.id
  }

  const addMessage = async (input: {
    workspaceId: string
    sessionId: string
    createdById: string
    content: string
    createdAt: Date
  }) => {
    await db.insert(masterAgentMessageModel).values({
      workspaceId: input.workspaceId,
      sessionId: input.sessionId,
      role: "user",
      content: input.content,
      status: "completed",
      createdById: input.createdById,
      createdAt: input.createdAt,
    })
  }

  const sessionIds = async (
    input: Parameters<typeof masterAgentService.listSessions>[0],
  ) => {
    const page = await masterAgentService.listSessions(input)
    return page.sessions.map((session) => session.sessionId)
  }

  test("a keyword never leaves the caller's own sessions", async () => {
    const { workspaceId, ownerId } = await newWorkspace()
    const otherUserId = await newUser()
    const base = new Date("2026-12-03T09:00:00.000Z")

    await addMessage({
      workspaceId,
      sessionId: "s-own-match",
      createdById: ownerId,
      content: "Paste the zoom summary into the group",
      createdAt: base,
    })
    await addMessage({
      workspaceId,
      sessionId: "s-own-plain",
      createdById: ownerId,
      content: "Send the weekly report",
      createdAt: new Date(base.getTime() + 1000),
    })
    await addMessage({
      workspaceId,
      sessionId: "s-other-match",
      createdById: otherUserId,
      content: "zoom summary of the other user's call",
      createdAt: new Date(base.getTime() + 2000),
    })

    expect(
      await sessionIds({ workspaceId, memberId: ownerId, q: "zoom" }),
    ).toEqual(["s-own-match"])
    // Without a keyword the caller still sees both of their sessions, and the
    // other principal's session stays invisible.
    expect(await sessionIds({ workspaceId, memberId: ownerId })).toEqual([
      "s-own-plain",
      "s-own-match",
    ])
    // A superAdmin reviews every session in the workspace, keyword included.
    expect(
      await sessionIds({
        workspaceId,
        memberId: ownerId,
        viewerIsSuperAdmin: true,
        q: "zoom",
      }),
    ).toEqual(["s-other-match", "s-own-match"])
  })

  test("the keyword matches the agent's replies too", async () => {
    const { workspaceId, ownerId } = await newWorkspace()
    const base = new Date("2026-12-03T09:00:00.000Z")

    await db.insert(masterAgentMessageModel).values([
      {
        workspaceId,
        sessionId: "s-reply",
        role: "user",
        content: "do it",
        status: "completed",
        createdById: ownerId,
        createdAt: base,
      },
      {
        workspaceId,
        sessionId: "s-reply",
        role: "assistant",
        content: "Scheduled the webinar reminder",
        status: "completed",
        createdById: ownerId,
        createdAt: new Date(base.getTime() + 500),
      },
    ])

    expect(
      await sessionIds({ workspaceId, memberId: ownerId, q: "webinar" }),
    ).toEqual(["s-reply"])
  })

  test("a member's session is searchable by the superAdmin's own turn", async () => {
    const { workspaceId, ownerId } = await newWorkspace()
    const otherMemberId = await newUser()
    const superAdminId = await newUser()
    const base = new Date("2026-12-03T09:00:00.000Z")

    await addMessage({
      workspaceId,
      sessionId: "s-supervised",
      createdById: ownerId,
      content: "book the room",
      createdAt: base,
    })
    // The superAdmin continued the member's session, so this row is theirs.
    await addMessage({
      workspaceId,
      sessionId: "s-supervised",
      createdById: superAdminId,
      content: "Booked the webinar room",
      createdAt: new Date(base.getTime() + 500),
    })

    // The owner reads this message via getSession, so the keyword must match it.
    expect(
      await sessionIds({ workspaceId, memberId: ownerId, q: "webinar" }),
    ).toEqual(["s-supervised"])

    // Ordering and preview come from the session's newest message, whoever
    // wrote it — the same rows getSession shows the owner.
    const ownerPage = await masterAgentService.listSessions({
      workspaceId,
      memberId: ownerId,
      q: "webinar",
    })
    expect(ownerPage.sessions[0]?.preview).toBe("Booked the webinar room")
    expect(ownerPage.sessions[0]?.lastMessageAt.getTime()).toBe(
      base.getTime() + 500,
    )
    // A member who never took part in the session still cannot see it.
    expect(
      await sessionIds({ workspaceId, memberId: otherMemberId, q: "webinar" }),
    ).toEqual([])
    // A superAdmin sees every session in the workspace.
    expect(
      await sessionIds({
        workspaceId,
        memberId: superAdminId,
        viewerIsSuperAdmin: true,
        q: "webinar",
      }),
    ).toEqual(["s-supervised"])
  })

  test("keyset paging stays consistent under a keyword", async () => {
    const { workspaceId, ownerId } = await newWorkspace()
    const base = new Date("2026-12-03T09:00:00.000Z")

    for (const [index, sessionId] of [
      "s-oldest",
      "s-middle",
      "s-newest",
    ].entries()) {
      await addMessage({
        workspaceId,
        sessionId,
        createdById: ownerId,
        content: `launch step ${index}`,
        createdAt: new Date(base.getTime() + index * 1000),
      })
    }
    // Out of the keyword's reach: it must not occupy a page slot.
    await addMessage({
      workspaceId,
      sessionId: "s-unrelated-newest",
      createdById: ownerId,
      content: "something else entirely",
      createdAt: new Date(base.getTime() + 60_000),
    })

    const first = await masterAgentService.listSessions({
      workspaceId,
      memberId: ownerId,
      q: "launch",
      limit: 2,
    })
    expect(first.sessions.map((session) => session.sessionId)).toEqual([
      "s-newest",
      "s-middle",
    ])
    expect(first.nextCursor).not.toBeNull()

    const second = await masterAgentService.listSessions({
      workspaceId,
      memberId: ownerId,
      q: "launch",
      limit: 2,
      cursor: first.nextCursor,
    })
    expect(second.sessions.map((session) => session.sessionId)).toEqual([
      "s-oldest",
    ])
    expect(second.nextCursor).toBeNull()
  })

  test("a keyword keeps the session's newest activity and preview", async () => {
    const { workspaceId, ownerId } = await newWorkspace()
    const base = new Date("2026-12-03T09:00:00.000Z")

    await addMessage({
      workspaceId,
      sessionId: "s-timed",
      createdById: ownerId,
      content: "the zoom summary match",
      createdAt: base,
    })
    await addMessage({
      workspaceId,
      sessionId: "s-timed",
      createdById: ownerId,
      content: "the follow-up without the keyword",
      createdAt: new Date(base.getTime() + 5000),
    })

    const page = await masterAgentService.listSessions({
      workspaceId,
      memberId: ownerId,
      q: "zoom",
    })

    expect(page.sessions).toHaveLength(1)
    expect(page.sessions[0].preview).toBe("the follow-up without the keyword")
    expect(page.sessions[0].lastMessageAt.getTime()).toBe(base.getTime() + 5000)
  })
})
