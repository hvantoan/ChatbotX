import type { AddressInfo } from "node:net"
import { afterEach, describe, expect, test, vi } from "vitest"
import { createGatewayServer } from "../src/server"
import { SessionNotConnectedError } from "../src/session-manager"

const TOKEN = "test-gateway-token-123456"
const servers: ReturnType<typeof createGatewayServer>[] = []

afterEach(async () => {
  for (const server of servers.splice(0)) {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

async function startServer(
  sendTyping = vi.fn(async () => ({ ok: true as const })),
) {
  const server = createGatewayServer({
    token: TOKEN,
    qrManager: {
      startSession: vi.fn(),
      getStatus: vi.fn(),
    },
    sessionManager: {
      getActiveCount: () => 1,
      getStatus: vi.fn(),
      startAccount: vi.fn(),
      stopAccount: vi.fn(),
      syncHistory: vi.fn(),
      listFriends: vi.fn(),
      listGroups: vi.fn(),
      listGroupMembers: vi.fn(),
      verifyCredentials: vi.fn(),
      sendMessage: vi.fn(),
      sendTyping,
    },
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const { port } = server.address() as AddressInfo
  return { baseUrl: `http://127.0.0.1:${port}`, sendTyping }
}

describe("POST /messages/typing", () => {
  test("forwards user and group typing events to sessionManager", async () => {
    const { baseUrl, sendTyping } = await startServer()

    const userRes = await fetch(`${baseUrl}/messages/typing`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        zaloUid: "owner-1",
        threadId: "u-1",
        threadType: "user",
      }),
    })
    expect(userRes.status).toBe(200)
    expect(await userRes.json()).toEqual({ ok: true })
    expect(sendTyping).toHaveBeenCalledWith({
      zaloUid: "owner-1",
      threadId: "u-1",
      threadType: "user",
    })

    const groupRes = await fetch(`${baseUrl}/messages/typing`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        zaloUid: "owner-1",
        threadId: "g-1",
        threadType: "group",
      }),
    })
    expect(groupRes.status).toBe(200)
    expect(await groupRes.json()).toEqual({ ok: true })
    expect(sendTyping).toHaveBeenCalledWith({
      zaloUid: "owner-1",
      threadId: "g-1",
      threadType: "group",
    })
  })

  test("returns 409 when session is not connected", async () => {
    const sendTyping = vi.fn(() =>
      Promise.reject(new SessionNotConnectedError("owner-1")),
    )
    const { baseUrl } = await startServer(sendTyping)

    const res = await fetch(`${baseUrl}/messages/typing`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        zaloUid: "owner-1",
        threadId: "u-1",
        threadType: "user",
      }),
    })

    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({ code: "session_not_connected" })
  })
})
