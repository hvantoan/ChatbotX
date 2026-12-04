// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest"

// Sync imports the channel's whole friend list and group list as contacts, so
// groups Zalo returns no message history for still get a conversation. The
// dedupe itself lives in `bulkImportChannelContacts` (covered by its own
// suite); these cases pin the mapping each importer hands it — in particular
// that a group resolves to the same `group:<id>` sourceId an inbound message
// uses, which is what makes a repeated Sync idempotent instead of duplicating.

const mocks = vi.hoisted(() => ({
  findFirstIntegration: vi.fn(),
  findFirstInbox: vi.fn(),
  bulkImportChannelContacts: vi.fn(),
}))

vi.mock("@inboxos.io/database/client", () => ({
  db: {
    query: {
      integrationZaloPersonalModel: { findFirst: mocks.findFirstIntegration },
      inboxModel: { findFirst: mocks.findFirstInbox },
    },
  },
  eq: vi.fn((field: unknown, value: unknown) => ({ field, value })),
}))

vi.mock("@inboxos.io/database/partials", () => ({
  channelTypes: { enum: { zalo_personal: "zalo_personal" } },
}))

vi.mock("@inboxos.io/database/schema", () => ({
  integrationZaloPersonalModel: { id: "id", workspaceId: "workspaceId" },
}))

vi.mock("@inboxos.io/encryption", () => ({
  encryptUtils: { encryptObject: vi.fn(), decryptObject: vi.fn() },
}))

vi.mock("@inboxos.io/utils", () => ({ createId: () => "generated-id" }))

vi.mock("../src/contact/bulk-import-channel-contacts", () => ({
  bulkImportChannelContacts: mocks.bulkImportChannelContacts,
}))

vi.mock("../src/errors", () => ({
  channelDuplicatedException: () => new Error("duplicated"),
}))

vi.mock("../src/inbox", () => ({ inboxService: {} }))

const { integrationZaloPersonalService } = await import(
  "../src/integration-zalo-personal/service"
)

const inbox = { id: "inbox-1", workspaceId: "ws-1", channel: "zalo_personal" }

const callBulkImport = (callIndex: number) => {
  const call = mocks.bulkImportChannelContacts.mock.calls[callIndex]
  if (!call) {
    throw new Error(`expected bulkImportChannelContacts call ${callIndex}`)
  }
  return call[0] as {
    inbox: typeof inbox
    workspaceId: string
    contacts: Array<{
      sourceId: string
      firstName: string
      avatar?: string
      refreshableName?: boolean
    }>
    refreshExisting?: { firstName?: boolean; avatar?: boolean }
  }
}

describe("integrationZaloPersonalService.importGroups", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.findFirstIntegration.mockResolvedValue({ inboxId: inbox.id })
    mocks.findFirstInbox.mockResolvedValue(inbox)
    mocks.bulkImportChannelContacts.mockResolvedValue({
      importedContacts: 2,
      skippedContacts: 0,
      updatedContacts: 0,
      contactInboxIds: new Map(),
      newContactInboxIds: new Map(),
    })
  })

  test("imports every group on the channel's inbox under its sourceId", async () => {
    const result = await integrationZaloPersonalService.importGroups({
      id: "int-1",
      workspaceId: "ws-1",
      groups: [
        { sourceId: "group:g-1", name: "Team", avatar: "http://a" },
        { sourceId: "group:g-2", name: "Group g-2" },
      ],
    })

    expect(result).toEqual({ total: 2, imported: 2, updated: 0 })
    expect(callBulkImport(0).refreshExisting).toEqual({
      firstName: true,
      avatar: true,
    })
    expect(callBulkImport(0)).toEqual({
      inbox,
      workspaceId: "ws-1",
      refreshExisting: { firstName: true, avatar: true },
      contacts: [
        { sourceId: "group:g-1", firstName: "Team", avatar: "http://a" },
        {
          sourceId: "group:g-2",
          firstName: "Group g-2",
          refreshableName: false,
        },
      ],
    })
    expect(mocks.findFirstIntegration).toHaveBeenCalledWith({
      where: { id: "int-1", workspaceId: "ws-1" },
      columns: { inboxId: true },
    })
  })

  test("batches large group lists and sums the imported counts", async () => {
    const groups = Array.from({ length: 501 }, (_, i) => ({
      sourceId: `group:g-${i}`,
      name: `Group ${i}`,
    }))

    await integrationZaloPersonalService.importGroups({
      id: "int-1",
      workspaceId: "ws-1",
      groups,
    })

    expect(mocks.bulkImportChannelContacts).toHaveBeenCalledTimes(2)
    expect(callBulkImport(0).contacts).toHaveLength(500)
    expect(callBulkImport(1).contacts).toHaveLength(1)
  })

  test("flags the gateway's group-name placeholder so refresh keeps the stored name", async () => {
    await integrationZaloPersonalService.importGroups({
      id: "int-1",
      workspaceId: "ws-1",
      groups: [
        { sourceId: "group:g-1", name: "Team" },
        { sourceId: "group:g-2", name: "Group g-2" },
        { sourceId: "group:g-3", name: "Group g-3 — real name" },
      ],
    })

    expect(callBulkImport(0).contacts).toEqual([
      { sourceId: "group:g-1", firstName: "Team" },
      {
        sourceId: "group:g-2",
        firstName: "Group g-2",
        refreshableName: false,
      },
      { sourceId: "group:g-3", firstName: "Group g-3 — real name" },
    ])
  })

  test("sums the refresh count reported by every batch", async () => {
    mocks.bulkImportChannelContacts.mockResolvedValue({
      importedContacts: 0,
      skippedContacts: 0,
      updatedContacts: 2,
      contactInboxIds: new Map(),
      newContactInboxIds: new Map(),
    })

    const result = await integrationZaloPersonalService.importGroups({
      id: "int-1",
      workspaceId: "ws-1",
      groups: [{ sourceId: "group:g-1", name: "Team" }],
    })

    expect(result).toEqual({ total: 1, imported: 0, updated: 2 })
  })

  test("keeps the sourceIds stable across repeated syncs", async () => {
    const groups = [{ sourceId: "group:g-1", name: "Team" }]

    await integrationZaloPersonalService.importGroups({
      id: "int-1",
      workspaceId: "ws-1",
      groups,
    })
    await integrationZaloPersonalService.importGroups({
      id: "int-1",
      workspaceId: "ws-1",
      groups,
    })

    expect(mocks.bulkImportChannelContacts).toHaveBeenCalledTimes(2)
    expect(callBulkImport(0).contacts).toEqual(callBulkImport(1).contacts)
    expect(mocks.findFirstInbox).toHaveBeenCalledTimes(2)
  })

  test("returns null when the channel or its inbox is gone", async () => {
    mocks.findFirstIntegration.mockResolvedValue(undefined)
    await expect(
      integrationZaloPersonalService.importGroups({
        id: "int-1",
        workspaceId: "ws-1",
        groups: [{ sourceId: "group:g-1", name: "Team" }],
      }),
    ).resolves.toBeNull()

    mocks.findFirstIntegration.mockResolvedValue({ inboxId: inbox.id })
    mocks.findFirstInbox.mockResolvedValue(undefined)
    await expect(
      integrationZaloPersonalService.importGroups({
        id: "int-1",
        workspaceId: "ws-1",
        groups: [{ sourceId: "group:g-1", name: "Team" }],
      }),
    ).resolves.toBeNull()

    expect(mocks.bulkImportChannelContacts).not.toHaveBeenCalled()
  })
})

describe("integrationZaloPersonalService.importFriends", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.findFirstIntegration.mockResolvedValue({ inboxId: inbox.id })
    mocks.findFirstInbox.mockResolvedValue(inbox)
    mocks.bulkImportChannelContacts.mockResolvedValue({
      importedContacts: 1,
      skippedContacts: 0,
      updatedContacts: 0,
      contactInboxIds: new Map(),
      newContactInboxIds: new Map(),
    })
  })

  test("flags a friend whose display name is just the user id", async () => {
    await integrationZaloPersonalService.importFriends({
      id: "int-1",
      workspaceId: "ws-1",
      friends: [
        { userId: "friend-1", displayName: "Alice" },
        { userId: "friend-2", displayName: "friend-2" },
      ],
    })

    expect(callBulkImport(0).contacts).toEqual([
      { sourceId: "friend-1", firstName: "Alice" },
      { sourceId: "friend-2", firstName: "friend-2", refreshableName: false },
    ])
  })

  test("still maps a friend's user id to its contact sourceId", async () => {
    await integrationZaloPersonalService.importFriends({
      id: "int-1",
      workspaceId: "ws-1",
      friends: [
        {
          userId: "friend-1",
          displayName: "Alice",
          avatar: "http://a",
          phoneNumber: "84900000001",
        },
      ],
    })

    expect(callBulkImport(0).contacts).toEqual([
      {
        sourceId: "friend-1",
        firstName: "Alice",
        avatar: "http://a",
        phoneNumber: "84900000001",
      },
    ])
    expect(callBulkImport(0).refreshExisting).toEqual({
      firstName: true,
      avatar: true,
    })
  })
})
