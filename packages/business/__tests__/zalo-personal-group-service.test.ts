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
  txSelect: vi.fn(),
  txSelectResults: [] as unknown[][],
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
      "metadataEventAt",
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
  type TxSelectChain = Promise<unknown[]> & {
    from: () => TxSelectChain
    where: () => TxSelectChain
    limit: () => TxSelectChain
    for: () => TxSelectChain
  }
  const makeTxSelect = (rows: unknown[]): TxSelectChain => {
    const result = Promise.resolve(rows) as TxSelectChain
    result.from = () => result
    result.where = () => result
    result.limit = () => result
    result.for = () => result
    return result
  }
  mocks.txSelect = vi.fn(() =>
    makeTxSelect(mocks.txSelectResults.shift() ?? []),
  )
  const makeUpdate = () =>
    vi.fn(() => ({
      set: vi.fn((values: unknown) => {
        mocks.updateSet(values)
        return {
          where: vi.fn((condition: unknown) => {
            mocks.updateWhere(condition)
            return Promise.resolve([])
          }),
        }
      }),
    }))
  const db = {
    transaction: vi.fn(async (callback: (tx: unknown) => Promise<unknown>) =>
      callback({
        insert: mocks.txInsert,
        delete: mocks.txDelete,
        select: mocks.txSelect,
        update: makeUpdate(),
      }),
    ),
    insert: mocks.dbInsert,
    update: makeUpdate(),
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
    mocks.txSelectResults.length = 0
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
      metadataEventAt: null,
    })
    expect(groupCall?.config.set.needsReconcile).not.toBe(false)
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
    expect(mocks.insertCalls[0]?.config.set.needsReconcile).toBe(false)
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
    expect(mocks.lteCalls).toHaveLength(0)
  })

  test("applyGroupEvent reads and writes inside the row-locked transaction", async () => {
    mocks.txSelectResults.push(
      [
        {
          id: "grp-1",
          workspaceId: "ws-1",
          inboxId: "inbox-1",
          groupId: "g-1",
          name: "Team",
          avatar: null,
          totalMember: 1,
          returnedCount: 1,
          isTruncated: false,
          creatorId: "u-owner",
          adminIds: [],
          membershipStatus: "active",
          needsReconcile: false,
          syncedAt: null,
          lastEventAt: null,
          snapshotStartedAt: null,
          metadataEventAt: null,
        },
      ],
      [],
    )

    const result = await zaloPersonalGroupService.applyGroupEvent({
      workspaceId: "ws-1",
      inboxId: "inbox-1",
      accountUid: "u-owner",
      event: {
        type: "join",
        groupId: "g-1",
        updateMembers: [{ uid: "u-mai", displayName: "Mai" }],
        time: new Date("2026-12-16T02:00:00.000Z"),
      },
    })

    expect(result.status).toBe("applied")
    expect(result.needsReconcile).toBe(false)
    expect(mocks.findFirst).not.toHaveBeenCalled()
    expect(mocks.selectWhere).not.toHaveBeenCalled()
    expect(mocks.txSelect).toHaveBeenCalledTimes(2)
    expect(mocks.updateWhere).toHaveBeenCalledTimes(1)
    expect(mocks.insertCalls).toHaveLength(1)
    expect(mocks.insertCalls[0]?.table).toBe(tables.member)
  })

  test("applyGroupEvent persists needsReconcile for an out-of-order roster event", async () => {
    mocks.txSelectResults.push(
      [
        {
          id: "grp-1",
          workspaceId: "ws-1",
          inboxId: "inbox-1",
          groupId: "g-1",
          name: "Team",
          avatar: null,
          totalMember: 3,
          returnedCount: 3,
          isTruncated: false,
          creatorId: "u-owner",
          adminIds: [],
          membershipStatus: "active",
          needsReconcile: false,
          syncedAt: new Date("2026-12-16T01:00:00.000Z"),
          lastEventAt: new Date("2026-12-16T03:00:00.000Z"),
          snapshotStartedAt: null,
          metadataEventAt: null,
        },
      ],
      [],
    )

    const result = await zaloPersonalGroupService.applyGroupEvent({
      workspaceId: "ws-1",
      inboxId: "inbox-1",
      accountUid: "u-owner",
      event: {
        type: "remove_member",
        groupId: "g-1",
        updateMembers: [{ uid: "u-mai" }],
        time: new Date("2026-12-16T02:00:00.000Z"),
      },
    })

    expect(result.status).toBe("out_of_order")
    expect(result.needsReconcile).toBe(true)
    const patch = mocks.updateSet.mock.calls.at(-1)?.[0] as Record<
      string,
      unknown
    >
    expect(patch.needsReconcile).toBe(true)
    expect(patch).not.toHaveProperty("lastEventAt")
    expect(patch).not.toHaveProperty("metadataEventAt")
    expect(mocks.deleteCalls).toHaveLength(0)
    expect(mocks.insertCalls).toHaveLength(0)
  })

  test("applyGroupEvent persists needsReconcile for a superseded truncated-roster event", async () => {
    mocks.txSelectResults.push(
      [
        {
          id: "grp-1",
          workspaceId: "ws-1",
          inboxId: "inbox-1",
          groupId: "g-1",
          name: "Team",
          avatar: null,
          totalMember: 850,
          returnedCount: 200,
          isTruncated: true,
          creatorId: "u-owner",
          adminIds: [],
          membershipStatus: "active",
          needsReconcile: false,
          syncedAt: new Date("2026-12-16T02:30:00.000Z"),
          lastEventAt: null,
          snapshotStartedAt: new Date("2026-12-16T02:30:00.000Z"),
          metadataEventAt: null,
        },
      ],
      [],
    )

    const result = await zaloPersonalGroupService.applyGroupEvent({
      workspaceId: "ws-1",
      inboxId: "inbox-1",
      accountUid: "u-owner",
      event: {
        type: "remove_member",
        groupId: "g-1",
        updateMembers: [{ uid: "u-mai" }],
        time: new Date("2026-12-16T02:00:00.000Z"),
      },
    })

    expect(result.status).toBe("ignored")
    expect(result.reason).toBe("superseded_by_snapshot")
    expect(result.needsReconcile).toBe(true)
    const patch = mocks.updateSet.mock.calls.at(-1)?.[0] as Record<
      string,
      unknown
    >
    expect(patch.needsReconcile).toBe(true)
    expect(patch).not.toHaveProperty("lastEventAt")
    expect(mocks.deleteCalls).toHaveLength(0)
    expect(mocks.insertCalls).toHaveLength(0)
  })

  test("applyGroupEvent persists the metadata watermark for a superseded rename", async () => {
    const eventAt = new Date("2026-12-16T02:00:00.000Z")
    mocks.txSelectResults.push(
      [
        {
          id: "grp-1",
          workspaceId: "ws-1",
          inboxId: "inbox-1",
          groupId: "g-1",
          name: "Team",
          avatar: null,
          totalMember: 3,
          returnedCount: 3,
          isTruncated: false,
          creatorId: "u-owner",
          adminIds: [],
          membershipStatus: "active",
          needsReconcile: false,
          syncedAt: new Date("2026-12-16T02:30:00.000Z"),
          lastEventAt: new Date("2026-12-16T01:00:00.000Z"),
          snapshotStartedAt: new Date("2026-12-16T02:30:00.000Z"),
          metadataEventAt: null,
        },
      ],
      [],
    )

    const result = await zaloPersonalGroupService.applyGroupEvent({
      workspaceId: "ws-1",
      inboxId: "inbox-1",
      accountUid: "u-owner",
      event: {
        type: "update",
        groupId: "g-1",
        groupName: "   ",
        updateMembers: [],
        time: eventAt,
      },
    })

    expect(result.status).toBe("ignored")
    expect(result.reason).toBe("superseded_by_snapshot")
    const patch = mocks.updateSet.mock.calls.at(-1)?.[0] as Record<
      string,
      unknown
    >
    expect(patch.metadataEventAt).toEqual(eventAt)
    expect(patch).not.toHaveProperty("lastEventAt")
    expect(patch).not.toHaveProperty("name")
    expect(mocks.insertCalls).toHaveLength(0)
    expect(mocks.deleteCalls).toHaveLength(0)
  })

  test("applyGroupEvent ignores an unknown group without writing", async () => {
    mocks.txSelectResults.push([])

    const result = await zaloPersonalGroupService.applyGroupEvent({
      workspaceId: "ws-1",
      inboxId: "inbox-1",
      accountUid: "u-owner",
      event: {
        type: "join",
        groupId: "g-unknown",
        updateMembers: [{ uid: "u-mai" }],
        time: new Date("2026-12-16T02:00:00.000Z"),
      },
    })

    expect(result.status).toBe("ignored")
    expect(result.reason).toBe("group_unknown")
    expect(mocks.updateWhere).not.toHaveBeenCalled()
    expect(mocks.insertCalls).toHaveLength(0)
    expect(mocks.deleteCalls).toHaveLength(0)
  })

  test("markGroupNotFound with a lookup time is guarded by both watermarks", async () => {
    const lookupAt = new Date("2026-12-16T03:00:00.000Z")

    await zaloPersonalGroupService.markGroupNotFound({
      workspaceId: "ws-1",
      inboxId: "inbox-1",
      groupId: "g-1",
      snapshotStartedAt: lookupAt,
    })

    expect(mocks.lteCalls).toHaveLength(3)
    expect(mocks.lteCalls[0]?.[1]).toBe(lookupAt)
    expect(mocks.lteCalls[1]?.[1]).toBe(lookupAt)
    expect(mocks.lteCalls[2]?.[1]).toBe(lookupAt)
    expect(mocks.orCalls).toHaveLength(3)
    expect(mocks.isNullCalls).toHaveLength(3)
  })
})
