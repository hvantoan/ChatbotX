import { beforeEach, describe, expect, test, vi } from "vitest"

const findManyMock = vi.hoisted(() => vi.fn())
const setValuesMock = vi.hoisted(() =>
  vi.fn(async () => [
    {
      customFieldId: "field-email",
      customFieldName: "Email",
      oldValue: null,
      newValue: "customer@example.com",
    },
  ]),
)

vi.mock("@inboxos.io/database/client", () => ({
  db: {
    query: {
      aiFunctionModel: {
        findMany: findManyMock,
      },
    },
  },
}))

vi.mock("@inboxos.io/business", () => ({
  contactCustomFieldService: {
    setValues: setValuesMock,
  },
}))

vi.mock("../src/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}))

const { getAIFunctionTools } = await import("../src/server/tools/functions")

describe("getAIFunctionTools data writes", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    findManyMock.mockResolvedValue([
      {
        name: "collect_email",
        purpose: "Collect an email address",
        outputMessage: "Thanks",
        triggerFlowId: null,
        dataCollect: [{ from: "email", to: "field-email" }],
      },
    ])
  })

  test("records the write before saving collected contact fields", async () => {
    const recordDataWrite = vi.fn()
    const tools = await getAIFunctionTools("ws-1", ["fn-1"], async () => ({
      workspaceId: "ws-1",
      conversationId: "conv-1",
      contactId: "contact-1",
      recordDataWrite,
    }))

    await (
      tools.collect_email as unknown as {
        execute: (args: Record<string, string>) => Promise<string>
      }
    ).execute({ email: "customer@example.com" })

    expect(recordDataWrite).toHaveBeenCalledOnce()
    expect(setValuesMock).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      contactId: "contact-1",
      fields: [{ customFieldId: "field-email", value: "customer@example.com" }],
    })
    expect(recordDataWrite.mock.invocationCallOrder[0]).toBeLessThan(
      setValuesMock.mock.invocationCallOrder[0] ?? 0,
    )
  })

  test("discards the ambiguous marker when the write is confirmed unchanged", async () => {
    setValuesMock.mockResolvedValueOnce([])
    const discardDataWrite = vi.fn()
    const recordDataWrite = vi.fn()
    const tools = await getAIFunctionTools("ws-1", ["fn-1"], async () => ({
      workspaceId: "ws-1",
      conversationId: "conv-1",
      contactId: "contact-1",
      discardDataWrite,
      recordDataWrite,
    }))

    await (
      tools.collect_email as unknown as {
        execute: (args: Record<string, string>) => Promise<string>
      }
    ).execute({ email: "customer@example.com" })

    expect(recordDataWrite).toHaveBeenCalledOnce()
    expect(discardDataWrite).toHaveBeenCalledOnce()
  })
})
