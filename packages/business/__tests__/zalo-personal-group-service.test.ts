// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  returningResults: [] as unknown[][],
  insertCalls: [] as Array<{
    table: unknown
    values: unknown
    config: Record<string, unknown>
  }>,
  deleteCalls: [] as Array<{ table: unknown; condition: unknown }>,
  andCalls: [] as unknown[][],
  orCalls: [] as unknown[][],
  lteCalls: [] as unknown[][],
  isNullCalls: [] as unknown[][],
  notInArrayCalls: [] as unknown[][],
  eqCalls: [] as unknown[][],
  findFirst: vi.fn(),
  findMany: vi.fn(),
  selectWhere: vi.fn(),
  updateWhere: vi.fn(),
  updateSet: vi.fn(),
  txInsert: vi.fn(),
  txDelete: vi.fn(),
  dbInsert: vi.fn(),
}))

const tables = vi.hoisted(() => {
  const make = (name: string, columns: string[]) =>
    Object.fromEntries(
      columns.map((column) => [column, { table: name, column }]),
    )
  return {
    group: make("ZaloPersonalGroup", [
      "inboxId",
      "groupId",
      "workspaceId",
      "lastEventAt",
      "snapshotStartedAt",
    ]),
    member: make("ZaloPersonalGroupMember", [
      "inboxId",
      "groupId",
      "memberUid",
      "workspaceId",
      "lastEventAt",
    ]),
  }
})

vi.mock("@inboxos.io/database/schema", () => ({
  zaloPersonalGroupModel: tables.group,
  zaloPersonalGroupMemberModel: tables.member,
}))

vi.mock("@inboxos.io/database/client", () => {
  const makeInsert = (
    target: typeof mocks.insertCalls,
    record: ReturnType<typeof vi.fn>,
  ) =>
    vi.fn((table: unknown) => ({
      values: vi.fn((values: unknown) => ({
        onConflictDoUpdate: vi.fn((config: Record<string, unknown>) => {
          target.push({ table, values, config })
          record(table, values, config)
          return {
            returning: vi.fn(() => {
              if (mocks.returningResults.length > 0) {
                return mocks.returningResults.shift() ?? []
              }
              return [{ id: "applied-group" }]
            }),
          }
        }),
      })),
    }))
  mocks.txInsert = makeInsert(mocks.insertCalls, vi.fn())
  mocks.dbInsert = makeInsert(mocks.insertCalls, vi.fn())
  mocks.txDelete = vi.fn((table: unknown) => ({
    where: vi.fn((condition: unknown) => {
      mocks.deleteCalls.push({ table, condition })
      return Promise.resolve([])
    }),
  }))
  const db = {
    transaction: vi.fn(async (callback: (tx: unknown) => Promise<unknown>) =>
      callback({
        insert: mocks.txInsert,
        delete: mocks.txDelete,
      }),
    ),
    insert: mocks.dbInsert,
    update: vi.fn(() => ({
      set: vi.fn((values: unknown) => {
        mocks.updateSet(values)
        return {
          where: vi.fn((condition: unknown) => {
            mocks.updateWhere(condition)
            return Promise.resolve([])
          }),
        }
      }),
    })),
    query: {
      zaloPersonalGroupModel: {
        findFirst: mocks.findFirst,
        findMany: mocks.findMany,
      },
    },
    select: vi.fn(() => ({
      from: vi.fn(() => ({
        where: mocks.selectWhere,
      })),
    })),
  }
  return {
    db,
    and: vi.fn((...args: unknown[]) => {
      mocks.andCalls.push(args)
      return { op: "and", args }
    }),
    eq: vi.fn((...args: unknown[]) => {
      mocks.eqCalls.push(args)
      return { op: "eq", args }
    }),
    isNull: vi.fn((...args: unknown[]) => {
      mocks.isNullCalls.push(args)
      return { op: "isNull", args }
    }),
    lte: vi.fn((...args: unknown[]) => {
      mocks.lteCalls.push(args)
      return { op: "lte", args }
    }),
    notInArray: vi.fn((...args: unknown[]) => {
      mocks.notInArrayCalls.push(args)
      return { op: "notInArray", args }
    }),
    or: vi.fn((...args: unknown[]) => {
      mocks.orCalls.push(args)
      return { op: "or", args }
    }),
    sql: vi.fn((strings: unknown, ...values: unknown[]) => ({
      op: "sql",
      strings,
      values,
    })),
  }
})

vi.mock("@inboxos.io/utils", () => ({
  createId: vi.fn(() => `id-${Math.random().toString(36).slice(2)}`),
}))

const { zaloPersonalGroupService } = await import(
  "../src/zalo-personal-group/service"
)

const snapshot = {
  group: {
    groupId: "g-1",
    name: "Team",
    avatar: "http://group/a",
    totalMember: 3,
    returnedCount: 2,
    isTruncated: true,
    creatorId: "u-1",
    adminIds: ["u-1", "u-2"],
  },
  members: [
    {
      uid: "u-1",
      displayName: "Alice",
      zaloName: "Alice Nguyen",
      avatar: "http://a",
      role: "owner" as const,
    },
    {
      uid: "u-2",
      displayName: "Bob",
      zaloName: "Bob Tran",
      role: "admin" as const,
    },
  ],
}

describe("zaloPersonalGroupService", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.returningResults.length = 0
    mocks.insertCalls.length = 0
    mocks.deleteCalls.length = 0
    mocks.andCalls.length = 0
    mocks.orCalls.length = 0
    mocks.lteCalls.length = 0
    mocks.isNullCalls.length = 0
    mocks.notInArrayCalls.length = 0
    mocks.eqCalls.length = 0
  })

  test("applyGroupSnapshot upserts the group and members explicitly with write guards and keeps omitted members on truncated snapshots", async () => {
    const snapshotStartedAt = new Date("2026-12-15T08:00:00.000Z")
    const syncedAt = new Date("2026-12-15T08:00:05.000Z")

    await zaloPersonalGroupService.applyGroupSnapshot({
      workspaceId: "ws-1",
      inboxId: "inbox-1",
      snapshot,
      snapshotStartedAt,
      syncedAt,
    })

    expect(mocks.insertCalls).toHaveLength(2)
    const [groupCall, memberCall] = mocks.insertCalls
    expect(groupCall?.table).toBe(tables.group)
    expect(groupCall?.values).toMatchObject({
      workspaceId: "ws-1",
      inboxId: "inbox-1",
      groupId: "g-1",
      name: "Team",
      avatar: "http://group/a",
      totalMember: 3,
      returnedCount: 2,
      isTruncated: true,
      creatorId: "u-1",
      adminIds: ["u-1", "u-2"],
      membershipStatus: "active",
      needsReconcile: false,
      syncedAt,
      lastEventAt: null,
      snapshotStartedAt,
    })
    expect(groupCall?.config.target).toEqual([
      tables.group.inboxId,
      tables.group.groupId,
    ])
    expect(groupCall?.config.setWhere).toMatchObject({
      values: expect.arrayContaining([
        tables.group.snapshotStartedAt,
        snapshotStartedAt,
      ]),
    })

    expect(memberCall?.table).toBe(tables.member)
    expect(memberCall?.values).toEqual([
      expect.objectContaining({
        workspaceId: "ws-1",
        inboxId: "inbox-1",
        groupId: "g-1",
        memberUid: "u-1",
        displayName: "Alice",
        zaloName: "Alice Nguyen",
        avatar: "http://a",
        role: "owner",
        syncedAt,
        lastEventAt: null,
      }),
      expect.objectContaining({
        memberUid: "u-2",
        role: "admin",
        avatar: null,
        lastEventAt: null,
      }),
    ])
    expect(memberCall?.config.setWhere).toBeDefined()
    expect(memberCall?.config.target).toEqual([
      tables.member.inboxId,
      tables.member.groupId,
      tables.member.memberUid,
    ])

    expect(mocks.deleteCalls).toHaveLength(0)
  })

  test("applyGroupSnapshot deletes absent members for a complete snapshot under the event guard", async () => {
    await zaloPersonalGroupService.applyGroupSnapshot({
      workspaceId: "ws-1",
      inboxId: "inbox-1",
      snapshot: {
        ...snapshot,
        group: { ...snapshot.group, isTruncated: false },
      },
      snapshotStartedAt: new Date("2026-12-15T08:00:00.000Z"),
    })

    expect(mocks.deleteCalls).toHaveLength(1)
    expect(mocks.deleteCalls[0]?.table).toBe(tables.member)
    expect(mocks.isNullCalls).toContainEqual([tables.member.lastEventAt])
    expect(mocks.lteCalls).toContainEqual([
      tables.member.lastEventAt,
      expect.any(Date),
    ])
    expect(mocks.orCalls).toHaveLength(1)
    expect(mocks.notInArrayCalls).toContainEqual([
      tables.member.memberUid,
      ["u-1", "u-2"],
    ])
    const guard = { op: "or", args: mocks.orCalls[0] }
    const lastAnd = mocks.andCalls.at(-1) ?? []
    expect(lastAnd).toContainEqual(guard)
  })

  test("applyGroupSnapshot rejects an older snapshot before touching members", async () => {
    mocks.returningResults.push([])

    await zaloPersonalGroupService.applyGroupSnapshot({
      workspaceId: "ws-1",
      inboxId: "inbox-1",
      snapshot: {
        ...snapshot,
        group: { ...snapshot.group, isTruncated: false },
      },
      snapshotStartedAt: new Date("2026-12-15T07:00:00.000Z"),
    })

    expect(mocks.insertCalls).toHaveLength(1)
    expect(mocks.insertCalls[0]?.table).toBe(tables.group)
    expect(mocks.deleteCalls).toHaveLength(0)
  })

  test("applyGroupSnapshot deletes every absent member for an empty snapshot under the same guard", async () => {
    await zaloPersonalGroupService.applyGroupSnapshot({
      workspaceId: "ws-1",
      inboxId: "inbox-1",
      snapshot: {
        ...snapshot,
        group: { ...snapshot.group, isTruncated: false },
        members: [],
      },
      snapshotStartedAt: new Date("2026-12-15T08:00:00.000Z"),
    })

    expect(mocks.deleteCalls).toHaveLength(1)
    expect(mocks.notInArrayCalls).toHaveLength(0)
    expect(mocks.orCalls).toHaveLength(1)
  })

  test("upsertSyncedGroups writes all not-null columns explicitly and keeps snapshot state", async () => {
    await zaloPersonalGroupService.upsertSyncedGroups({
      workspaceId: "ws-1",
      inboxId: "inbox-1",
      groups: [
        { groupId: "g-1", name: "Team", avatar: "http://a" },
        { groupId: "g-2", name: "Group g-2" },
      ],
    })

    expect(mocks.insertCalls).toHaveLength(1)
    const call = mocks.insertCalls[0]
    expect(call?.table).toBe(tables.group)
    expect(call?.values).toEqual([
      expect.objectContaining({
        groupId: "g-1",
        name: "Team",
        avatar: "http://a",
        totalMember: 0,
        returnedCount: 0,
        isTruncated: false,
        creatorId: null,
        adminIds: [],
        membershipStatus: "active",
        needsReconcile: false,
        syncedAt: null,
        lastEventAt: null,
        snapshotStartedAt: null,
      }),
      expect.objectContaining({
        groupId: "g-2",
        name: "Group g-2",
        avatar: null,
      }),
    ])
    expect(call?.config.target).toEqual([
      tables.group.inboxId,
      tables.group.groupId,
    ])
    expect(call?.config.set).toMatchObject({
      membershipStatus: "active",
    })
  })

  test("getGroupWithMembers returns members sorted owner, admin, member then displayName", async () => {
    mocks.findFirst.mockResolvedValue({
      ...snapshot.group,
      id: "zg-1",
      syncedAt: new Date(0),
      lastEventAt: null,
      snapshotStartedAt: null,
      needsReconcile: false,
      membershipStatus: "active",
    })
    mocks.selectWhere.mockResolvedValue([
      {
        memberUid: "u-member-b",
        displayName: "Bình",
        zaloName: "Binh",
        avatar: null,
        role: "member",
        syncedAt: new Date(0),
      },
      {
        memberUid: "u-owner",
        displayName: "Zed",
        zaloName: "Zed",
        avatar: "http://a/owner",
        role: "owner",
        syncedAt: new Date(0),
      },
      {
        memberUid: "u-admin",
        displayName: "An",
        zaloName: "An",
        avatar: null,
        role: "admin",
        syncedAt: new Date(0),
      },
      {
        memberUid: "u-member-a",
        displayName: "Ánh",
        zaloName: "Anh",
        avatar: null,
        role: "member",
        syncedAt: new Date(0),
      },
    ])

    const result = await zaloPersonalGroupService.getGroupWithMembers({
      workspaceId: "ws-1",
      inboxId: "inbox-1",
      groupId: "g-1",
    })

    expect(mocks.findFirst).toHaveBeenCalledWith({
      where: {
        workspaceId: "ws-1",
        inboxId: "inbox-1",
        groupId: "g-1",
      },
    })
    expect(result?.members.map((member) => member.uid)).toEqual([
      "u-owner",
      "u-admin",
      "u-member-a",
      "u-member-b",
    ])
  })

  test("getGroupWithMembers returns null when the group is not stored", async () => {
    mocks.findFirst.mockResolvedValue(undefined)

    await expect(
      zaloPersonalGroupService.getGroupWithMembers({
        workspaceId: "ws-1",
        inboxId: "inbox-1",
        groupId: "missing",
      }),
    ).resolves.toBeNull()
    expect(mocks.selectWhere).not.toHaveBeenCalled()
  })

  test("markGroupNotFound updates only the scoped group row", async () => {
    await zaloPersonalGroupService.markGroupNotFound({
      workspaceId: "ws-1",
      inboxId: "inbox-1",
      groupId: "g-1",
    })

    expect(mocks.updateSet).toHaveBeenCalledWith(
      expect.objectContaining({ membershipStatus: "not_found" }),
    )
    expect(mocks.updateWhere).toHaveBeenCalled()
  })
})
