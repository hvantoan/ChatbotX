import { afterEach, describe, expect, test, vi } from "vitest"
import {
  AI_TURN_STATUS_TTL_MS,
  createChatStore,
} from "../src/features/chat/store/chat-store"

describe("chat-store aiTurnStatuses", () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  test("records started status, clears on finished, and expires after 60s TTL", () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-12-28T14:00:00.000Z"))
    const store = createChatStore()

    store.getState().setAiTurnStatus("conv-1", {
      status: "started",
      startedAt: "2026-12-28T14:00:00.000Z",
      triggerMessageId: "msg-1",
      agentId: "agent-1",
    })

    expect(store.getState().aiTurnStatuses["conv-1"]).toMatchObject({
      status: "started",
      triggerMessageId: "msg-1",
      agentId: "agent-1",
    })

    vi.advanceTimersByTime(AI_TURN_STATUS_TTL_MS - 1)
    store.getState().clearExpiredAiTurnStatuses()
    expect(store.getState().aiTurnStatuses["conv-1"]).toBeDefined()

    vi.advanceTimersByTime(1)
    store.getState().clearExpiredAiTurnStatuses()
    expect(store.getState().aiTurnStatuses["conv-1"]).toBeUndefined()

    store.getState().setAiTurnStatus("conv-2", {
      status: "started",
      startedAt: new Date().toISOString(),
    })
    expect(store.getState().aiTurnStatuses["conv-2"]).toBeDefined()

    store.getState().setAiTurnStatus("conv-2", {
      status: "finished",
      startedAt: new Date().toISOString(),
    })
    expect(store.getState().aiTurnStatuses["conv-2"]).toBeUndefined()
  })
})
