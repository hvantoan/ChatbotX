// @vitest-environment node
import { describe, expect, test } from "vitest"
import {
  planZaloPersonalGroupEvent,
  type ZaloPersonalGroupEventCurrentGroup,
  type ZaloPersonalGroupEventCurrentMember,
  type ZaloPersonalGroupEventInput,
} from "../src/zalo-personal-group/group-event"

const EVENT_TIME = new Date("2026-12-16T02:00:00.000Z")
const EARLIER = new Date("2026-12-16T01:00:00.000Z")

const group = (
  overrides?: Partial<ZaloPersonalGroupEventCurrentGroup>,
): ZaloPersonalGroupEventCurrentGroup => ({
  name: "Nhóm A",
  avatar: null,
  creatorId: "u-owner",
  adminIds: ["u-admin"],
  membershipStatus: "active",
  totalMember: 3,
  isTruncated: false,
  needsReconcile: false,
  lastEventAt: EARLIER,
  metadataEventAt: null,
  snapshotStartedAt: null,
  ...overrides,
})

const member = (
  uid: string,
  overrides?: Partial<ZaloPersonalGroupEventCurrentMember>,
): ZaloPersonalGroupEventCurrentMember => ({
  uid,
  displayName: uid,
  zaloName: uid,
  avatar: null,
  role: "member",
  syncedAt: null,
  ...overrides,
})

const baseMembers = (): ZaloPersonalGroupEventCurrentMember[] => [
  member("u-owner", { role: "owner" }),
  member("u-admin", { role: "admin" }),
  member("u-3"),
]

const event = (
  overrides: Partial<ZaloPersonalGroupEventInput> & {
    type: ZaloPersonalGroupEventInput["type"]
  },
): ZaloPersonalGroupEventInput => ({
  groupId: "g-1",
  updateMembers: [],
  time: EVENT_TIME,
  ...overrides,
})

const plan = (
  input: ZaloPersonalGroupEventInput,
  options?: {
    group?: Partial<ZaloPersonalGroupEventCurrentGroup>
    members?: ZaloPersonalGroupEventCurrentMember[]
    accountUid?: string
  },
) =>
  planZaloPersonalGroupEvent({
    event: input,
    accountUid: options?.accountUid ?? "u-owner",
    group: group(options?.group),
    members: options?.members ?? baseMembers(),
  })

describe("planZaloPersonalGroupEvent", () => {
  test("JOIN adds a new member as member and raises totalMember", () => {
    const result = plan(
      event({
        type: "join",
        updateMembers: [{ uid: "u-9", displayName: "Mai", avatar: "a" }],
      }),
    )

    expect(result.status).toBe("applied")
    expect(result.upsertMembers).toEqual([
      {
        uid: "u-9",
        displayName: "Mai",
        zaloName: "Mai",
        avatar: "a",
        role: "member",
      },
    ])
    expect(result.group.totalMember).toBe(4)
    expect(result.group.returnedCount).toBe(4)
    expect(result.group.needsReconcile).toBe(false)
  })

  test("JOIN of an existing member preserves the role and only patches the name", () => {
    const result = plan(
      event({
        type: "join",
        updateMembers: [{ uid: "u-admin", displayName: "Admin mới" }],
      }),
    )

    expect(result.upsertMembers).toEqual([
      {
        uid: "u-admin",
        displayName: "Admin mới",
        zaloName: "Admin mới",
        avatar: null,
        role: "admin",
      },
    ])
    expect(result.group.totalMember).toBe(3)
  })

  test("JOIN without a profile keeps the uid placeholder and flags reconcile", () => {
    const result = plan(
      event({ type: "join", updateMembers: [{ uid: "u-9" }] }),
    )

    expect(result.upsertMembers[0]?.displayName).toBe("u-9")
    expect(result.group.needsReconcile).toBe(true)
  })

  test("replaying the same JOIN is idempotent", () => {
    const first = plan(
      event({
        type: "join",
        updateMembers: [{ uid: "u-9", displayName: "Mai" }],
      }),
    )
    const second = plan(
      event({
        type: "join",
        updateMembers: [{ uid: "u-9", displayName: "Mai" }],
      }),
    )
    expect(second).toEqual(first)
  })

  test("LEAVE deletes the member and prunes admins", () => {
    const result = plan(
      event({ type: "leave", updateMembers: [{ uid: "u-admin" }] }),
    )

    expect(result.deleteMembers).toEqual(["u-admin"])
    expect(result.group.adminIds).toEqual([])
    expect(result.group.totalMember).toBe(2)
    expect(result.group.returnedCount).toBe(2)
  })

  test("REMOVE_MEMBER of an unknown uid never lowers totalMember below the roster", () => {
    const result = plan(
      event({ type: "remove_member", updateMembers: [{ uid: "u-unknown" }] }),
    )

    expect(result.deleteMembers).toEqual([])
    expect(result.group.totalMember).toBe(3)
    expect(result.group.returnedCount).toBe(3)
  })

  test("BLOCK_MEMBER decrements a truncated totalMember by exactly one", () => {
    const result = plan(
      event({ type: "block_member", updateMembers: [{ uid: "u-3" }] }),
      { group: { totalMember: 850 } },
    )

    expect(result.group.returnedCount).toBe(2)
    expect(result.group.totalMember).toBe(849)
  })

  test("the account leaves the group: membershipStatus becomes left", () => {
    const result = plan(
      event({ type: "leave", updateMembers: [{ uid: "u-owner" }] }),
    )

    expect(result.group.membershipStatus).toBe("left")
    expect(result.group.needsReconcile).toBe(false)
  })

  test("creator left with a new creator promotes the new owner", () => {
    const result = plan(
      event({
        type: "remove_member",
        creatorId: "u-3",
        updateMembers: [{ uid: "u-owner" }],
      }),
    )

    expect(result.group.creatorId).toBe("u-3")
    expect(
      result.upsertMembers.find((member) => member.uid === "u-3")?.role,
    ).toBe("owner")
    expect(result.group.needsReconcile).toBe(false)
  })

  test("creator left without a replacement flags reconcile", () => {
    const result = plan(
      event({ type: "remove_member", updateMembers: [{ uid: "u-owner" }] }),
      { accountUid: "u-3" },
    )

    expect(result.group.membershipStatus).toBe("active")
    expect(result.group.creatorId).toBeNull()
    expect(result.group.needsReconcile).toBe(true)
  })

  test("the account itself leaving clears needsReconcile", () => {
    const result = plan(
      event({ type: "remove_member", updateMembers: [{ uid: "u-owner" }] }),
    )

    expect(result.group.membershipStatus).toBe("left")
    expect(result.group.creatorId).toBeNull()
    expect(result.group.needsReconcile).toBe(false)
  })

  test("ADD_ADMIN promotes and upserts a placeholder when the member is unknown", () => {
    const result = plan(
      event({ type: "add_admin", updateMembers: [{ uid: "u-9" }] }),
    )

    expect(result.group.adminIds).toContain("u-9")
    expect(result.upsertMembers).toEqual([
      {
        uid: "u-9",
        displayName: "u-9",
        zaloName: "u-9",
        avatar: null,
        role: "admin",
      },
    ])
    expect(result.group.needsReconcile).toBe(true)
  })

  test("REMOVE_ADMIN demotes back to member and drops the id", () => {
    const result = plan(
      event({ type: "remove_admin", updateMembers: [{ uid: "u-admin" }] }),
    )

    expect(result.group.adminIds).toEqual([])
    expect(result.upsertMembers).toEqual([
      {
        uid: "u-admin",
        displayName: "u-admin",
        zaloName: "u-admin",
        avatar: null,
        role: "member",
      },
    ])
  })

  test("UPDATE patches the group name and the group contact name", () => {
    const result = plan(event({ type: "update", groupName: "  Nhóm B  " }))

    expect(result.group.name).toBe("Nhóm B")
    expect(result.contact).toEqual({ firstName: "Nhóm B" })
  })

  test("UPDATE never clears a name with an empty value", () => {
    const result = plan(event({ type: "update", groupName: "   " }))

    expect(result.group.name).toBe("Nhóm A")
    expect(result.contact).toEqual({})
  })

  test("UPDATE_AVATAR patches the avatar and the contact avatar", () => {
    const result = plan(
      event({ type: "update_avatar", avatar: "https://a/new" }),
    )

    expect(result.group.avatar).toBe("https://a/new")
    expect(result.contact).toEqual({ avatar: "https://a/new" })
  })

  test("UPDATE_AVATAR with an empty avatar keeps the stored one", () => {
    const result = plan(event({ type: "update_avatar", avatar: "" }), {
      group: { avatar: "https://a/old" },
    })

    expect(result.group.avatar).toBe("https://a/old")
    expect(result.contact).toEqual({})
  })

  test("JOIN_REQUEST and unknown events are ignored without writes", () => {
    for (const type of ["join_request", "other"] as const) {
      const result = plan(event({ type, updateMembers: [{ uid: "u-9" }] }))
      expect(result.status).toBe("ignored")
      expect(result.upsertMembers).toEqual([])
      expect(result.deleteMembers).toEqual([])
    }
  })

  test("an event older than the stored lastEventAt is out of order", () => {
    const result = plan(
      event({
        type: "join",
        updateMembers: [{ uid: "u-9" }],
        time: EARLIER,
      }),
      { group: { lastEventAt: EVENT_TIME } },
    )

    expect(result.status).toBe("out_of_order")
    expect(result.upsertMembers).toEqual([])
  })

  test("a join that re-adds the account reactivates a left group", () => {
    const result = plan(
      event({ type: "join", updateMembers: [{ uid: "u-owner" }] }),
      { group: { membershipStatus: "left" } },
    )

    expect(result.status).toBe("applied")
    expect(result.group.membershipStatus).toBe("active")
    expect(result.group.needsReconcile).toBe(true)
  })

  test("a group that is already left or not found is ignored", () => {
    for (const membershipStatus of ["left", "not_found"] as const) {
      const result = plan(
        event({ type: "join", updateMembers: [{ uid: "u-9" }] }),
        {
          group: { membershipStatus },
        },
      )
      expect(result.status).toBe("ignored")
      expect(result.reason).toBe("membership_status")
    }
  })

  test("a join older than a completed snapshot does not resurrect the member", () => {
    const result = plan(
      event({
        type: "join",
        updateMembers: [{ uid: "u-mai", displayName: "Mai" }],
        time: EARLIER,
      }),
      { group: { snapshotStartedAt: EVENT_TIME } },
    )

    expect(result.status).toBe("ignored")
    expect(result.reason).toBe("superseded_by_snapshot")
    expect(result.upsertMembers).toEqual([])
    expect(result.group.needsReconcile).toBe(false)
  })

  test("a superseded roster delta on a truncated roster still asks for reconcile", () => {
    const result = plan(
      event({
        type: "remove_member",
        updateMembers: [{ uid: "u-mai" }],
        time: EARLIER,
      }),
      { group: { snapshotStartedAt: EVENT_TIME, isTruncated: true } },
    )

    expect(result.status).toBe("ignored")
    expect(result.group.needsReconcile).toBe(true)
  })

  test("a superseded rename still reaches the group contact", () => {
    const result = plan(
      event({ type: "update", groupName: "Tên mới", time: EARLIER }),
      { group: { snapshotStartedAt: EVENT_TIME } },
    )

    expect(result.status).toBe("ignored")
    expect(result.contact).toEqual({ firstName: "Tên mới" })
    expect(result.group.metadataEventAt?.getTime()).toBe(EARLIER.getTime())
    expect(result.group.name).toBe("Nhóm A")
  })

  test("a rename does not make an older departure stale", () => {
    const renamed = plan(
      event({ type: "update", groupName: "Nhóm B", time: EVENT_TIME }),
      { group: { lastEventAt: null } },
    )
    expect(renamed.status).toBe("applied")
    expect(renamed.group.lastEventAt).toBeNull()
    expect(renamed.group.metadataEventAt?.getTime()).toBe(EVENT_TIME.getTime())

    const departure = plan(
      event({ type: "leave", updateMembers: [{ uid: "u-3" }], time: EARLIER }),
      {
        group: {
          lastEventAt: renamed.group.lastEventAt,
          metadataEventAt: renamed.group.metadataEventAt,
        },
      },
    )

    expect(departure.status).toBe("applied")
    expect(departure.deleteMembers).toEqual(["u-3"])
    expect(departure.group.lastEventAt?.getTime()).toBe(EARLIER.getTime())
  })

  test("two independent roster events keep their relative ordering", () => {
    const joined = plan(
      event({
        type: "join",
        updateMembers: [{ uid: "u-9", displayName: "Mai" }],
        time: EVENT_TIME,
      }),
      { group: { lastEventAt: null } },
    )
    const lateLeave = plan(
      event({ type: "leave", updateMembers: [{ uid: "u-3" }], time: EARLIER }),
      { group: { lastEventAt: joined.group.lastEventAt } },
    )

    expect(lateLeave.status).toBe("out_of_order")
    expect(lateLeave.deleteMembers).toEqual([])
    expect(lateLeave.group.needsReconcile).toBe(true)
  })

  test("a truncated snapshot leaves carried-forward rows removable by an older departure", () => {
    const members = baseMembers().map((row) =>
      row.uid === "u-3"
        ? { ...row, syncedAt: EVENT_TIME }
        : { ...row, syncedAt: new Date("2026-12-15T00:00:00.000Z") },
    )
    const result = plan(
      event({
        type: "remove_member",
        updateMembers: [{ uid: "u-admin" }, { uid: "u-3" }],
        time: EARLIER,
      }),
      {
        group: { snapshotStartedAt: EVENT_TIME, isTruncated: true },
        members,
      },
    )

    expect(result.status).toBe("applied")
    expect(result.deleteMembers).toEqual(["u-admin"])
    expect(result.group.returnedCount).toBe(2)
    expect(result.group.totalMember).toBe(3)
    expect(result.group.needsReconcile).toBe(false)
  })

  test("a member confirmed by the snapshot is not removed by an older event", () => {
    const members = baseMembers().map((row) =>
      row.uid === "u-3" ? { ...row, syncedAt: EVENT_TIME } : row,
    )
    const result = plan(
      event({
        type: "remove_member",
        updateMembers: [{ uid: "u-3" }],
        time: EARLIER,
      }),
      {
        group: { snapshotStartedAt: EVENT_TIME, isTruncated: true },
        members,
      },
    )

    expect(result.status).toBe("ignored")
    expect(result.reason).toBe("superseded_by_snapshot")
    expect(result.deleteMembers).toEqual([])
    expect(result.group.needsReconcile).toBe(false)
  })

  test("a carried-forward row confirmed after the event is not removed", () => {
    const members = baseMembers().map((row) =>
      row.uid === "u-admin"
        ? { ...row, syncedAt: new Date("2026-12-16T01:30:00.000Z") }
        : row,
    )
    const result = plan(
      event({
        type: "remove_member",
        updateMembers: [{ uid: "u-admin" }],
        time: EARLIER,
      }),
      {
        group: { snapshotStartedAt: EVENT_TIME, isTruncated: true },
        members,
      },
    )

    expect(result.status).toBe("ignored")
    expect(result.deleteMembers).toEqual([])
  })

  test("two out-of-order renames leave the contact with the newer name", () => {
    const laterTime = new Date("2026-12-16T02:01:00.000Z")
    const newer = plan(
      event({ type: "update", groupName: "Sales East", time: laterTime }),
      { group: { metadataEventAt: null, snapshotStartedAt: null } },
    )
    expect(newer.status).toBe("applied")
    expect(newer.contact).toEqual({ firstName: "Sales East" })

    const older = plan(
      event({ type: "update", groupName: "Sales", time: EVENT_TIME }),
      {
        group: {
          metadataEventAt: newer.group.metadataEventAt,
          snapshotStartedAt: null,
        },
      },
    )

    expect(older.status).toBe("out_of_order")
    expect(older.contact).toEqual({})
  })

  test("a rename older than a newer applied rename is ignored for the contact", () => {
    const snapshotAt = new Date("2026-12-16T02:02:00.000Z")
    const laterTime = new Date("2026-12-16T02:01:00.000Z")
    const newer = plan(
      event({ type: "update", groupName: "Sales East", time: laterTime }),
      { group: { metadataEventAt: null, snapshotStartedAt: snapshotAt } },
    )
    expect(newer.contact).toEqual({ firstName: "Sales East" })

    const older = plan(
      event({ type: "update", groupName: "Sales", time: EVENT_TIME }),
      {
        group: {
          metadataEventAt: newer.group.metadataEventAt,
          snapshotStartedAt: snapshotAt,
        },
      },
    )

    expect(older.status).toBe("out_of_order")
    expect(older.contact).toEqual({})
  })

  test("a delayed rename cannot restore a departed owner or regress the roster watermark", () => {
    const snapshotAt = new Date("2026-12-16T00:50:00.000Z")
    const departure = plan(
      event({
        type: "remove_member",
        updateMembers: [{ uid: "u-owner" }],
        creatorId: "u-3",
        time: EVENT_TIME,
      }),
      {
        accountUid: "u-me",
        group: { snapshotStartedAt: snapshotAt, lastEventAt: null },
      },
    )
    expect(departure.status).toBe("applied")
    expect(departure.group.creatorId).toBe("u-3")
    expect(departure.group.lastEventAt?.getTime()).toBe(EVENT_TIME.getTime())

    const delayed = plan(
      event({
        type: "update",
        groupName: "Nhóm B",
        creatorId: "u-owner",
        time: EARLIER,
      }),
      {
        accountUid: "u-me",
        group: {
          creatorId: departure.group.creatorId,
          adminIds: departure.group.adminIds,
          lastEventAt: departure.group.lastEventAt,
          metadataEventAt: departure.group.metadataEventAt,
          snapshotStartedAt: snapshotAt,
        },
        members: [
          member("u-admin", { role: "admin" }),
          member("u-3", { role: "owner" }),
        ],
      },
    )

    expect(delayed.status).toBe("applied")
    expect(delayed.group.creatorId).toBe("u-3")
    expect(delayed.group.name).toBe("Nhóm B")
    expect(delayed.contact).toEqual({ firstName: "Nhóm B" })
    expect(delayed.group.metadataEventAt?.getTime()).toBe(EARLIER.getTime())
    expect(delayed.group.lastEventAt?.getTime()).toBe(EVENT_TIME.getTime())
    expect(delayed.group.needsReconcile).toBe(true)
    expect(delayed.upsertMembers).toEqual([])
  })

  test("a superseded rename never restores an old owner", () => {
    const result = plan(
      event({
        type: "update",
        groupName: "Tên mới",
        creatorId: "u-owner",
        time: EARLIER,
      }),
      {
        group: { creatorId: "u-3", snapshotStartedAt: EVENT_TIME },
      },
    )

    expect(result.status).toBe("ignored")
    expect(result.group.creatorId).toBe("u-3")
    expect(result.upsertMembers).toEqual([])
    expect(result.group.needsReconcile).toBe(true)
    expect(result.contact).toEqual({ firstName: "Tên mới" })
    expect(result.group.lastEventAt?.getTime()).toBe(EARLIER.getTime())
  })

  test("a rename newer than the roster watermark applies its ownership change", () => {
    const result = plan(
      event({
        type: "update",
        creatorId: "u-3",
        time: EVENT_TIME,
      }),
      { group: { lastEventAt: EARLIER, snapshotStartedAt: null } },
    )

    expect(result.status).toBe("applied")
    expect(result.group.creatorId).toBe("u-3")
    expect(result.group.lastEventAt?.getTime()).toBe(EVENT_TIME.getTime())
    expect(result.upsertMembers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ uid: "u-3", role: "owner" }),
        expect.objectContaining({ uid: "u-owner", role: "member" }),
      ]),
    )
  })

  test("a superseded departure keeps the refreshed provider total", () => {
    const members = baseMembers().map((row) =>
      row.uid === "u-3"
        ? { ...row, syncedAt: EVENT_TIME }
        : { ...row, syncedAt: new Date("2026-12-15T00:00:00.000Z") },
    )
    const result = plan(
      event({
        type: "remove_member",
        updateMembers: [{ uid: "u-admin" }],
        time: EARLIER,
      }),
      {
        group: {
          snapshotStartedAt: EVENT_TIME,
          isTruncated: true,
          totalMember: 849,
        },
        members,
      },
    )

    expect(result.status).toBe("applied")
    expect(result.deleteMembers).toEqual(["u-admin"])
    expect(result.group.totalMember).toBe(849)
  })

  test("a superseded departure cannot change the snapshot owner or inflate the total", () => {
    const members = baseMembers().map((row) =>
      row.uid === "u-owner"
        ? { ...row, syncedAt: new Date("2026-12-15T00:00:00.000Z") }
        : { ...row, syncedAt: EVENT_TIME },
    )
    const result = plan(
      event({
        type: "remove_member",
        updateMembers: [{ uid: "u-owner" }],
        creatorId: "u-9",
        time: EARLIER,
      }),
      {
        accountUid: "u-me",
        group: {
          creatorId: "u-owner",
          snapshotStartedAt: EVENT_TIME,
          isTruncated: true,
          totalMember: 849,
        },
        members,
      },
    )

    expect(result.status).toBe("applied")
    expect(result.deleteMembers).toEqual(["u-owner"])
    expect(result.group.creatorId).toBe("u-owner")
    expect(result.group.totalMember).toBe(849)
    expect(result.upsertMembers).toEqual([])
  })

  test("real events after a partial snapshot still adjust the provider total", () => {
    const joined = plan(
      event({
        type: "join",
        updateMembers: [{ uid: "u-10", displayName: "Mai" }],
        time: EVENT_TIME,
      }),
      {
        group: {
          snapshotStartedAt: EARLIER,
          isTruncated: true,
          totalMember: 849,
          lastEventAt: null,
        },
      },
    )
    expect(joined.status).toBe("applied")
    expect(joined.group.totalMember).toBe(850)

    const left = plan(
      event({
        type: "remove_member",
        updateMembers: [{ uid: "u-3" }],
        time: EVENT_TIME,
      }),
      {
        group: {
          snapshotStartedAt: EARLIER,
          isTruncated: true,
          totalMember: 849,
          lastEventAt: null,
        },
      },
    )
    expect(left.status).toBe("applied")
    expect(left.group.totalMember).toBe(848)
  })

  test("a departure older than a newer event for the same member is discarded", () => {
    const removal = plan(
      event({
        type: "remove_member",
        updateMembers: [{ uid: "u-9" }],
        time: EARLIER,
      }),
      { group: { lastEventAt: EVENT_TIME } },
    )

    expect(removal.status).toBe("out_of_order")
    expect(removal.group.needsReconcile).toBe(true)
  })

  test("a departure prunes an admin that the stored roster does not list", () => {
    const result = plan(
      event({ type: "remove_member", updateMembers: [{ uid: "u-ghost" }] }),
      { group: { adminIds: ["u-admin", "u-ghost"], isTruncated: true } },
    )

    expect(result.group.adminIds).toEqual(["u-admin"])
    expect(result.group.needsReconcile).toBe(true)
  })

  test("a creator without a member row still loses ownership on departure", () => {
    const result = plan(
      event({ type: "remove_member", updateMembers: [{ uid: "u-owner" }] }),
      {
        accountUid: "u-3",
        members: baseMembers().filter((member) => member.uid !== "u-owner"),
        group: { creatorId: "u-owner" },
      },
    )

    expect(result.group.creatorId).toBeNull()
    expect(result.group.needsReconcile).toBe(true)
  })

  test("a join planned after a removal sees the resulting roster", () => {
    const joined = plan(
      event({
        type: "join",
        updateMembers: [{ uid: "u-mai", displayName: "Mai" }],
      }),
    )
    const rosterAfterJoin: ZaloPersonalGroupEventCurrentMember[] = [
      ...baseMembers(),
      ...joined.upsertMembers,
    ]
    const removal = plan(
      event({ type: "remove_member", updateMembers: [{ uid: "u-mai" }] }),
      { members: rosterAfterJoin },
    )

    expect(removal.deleteMembers).toEqual(["u-mai"])
    expect(removal.group.returnedCount).toBe(3)
  })

  test("two independent joins accumulate on the roster they read", () => {
    const first = plan(
      event({
        type: "join",
        updateMembers: [{ uid: "u-a", displayName: "A" }],
      }),
    )
    const second = plan(
      event({
        type: "join",
        updateMembers: [{ uid: "u-b", displayName: "B" }],
      }),
      {
        members: [...baseMembers(), ...first.upsertMembers],
        group: { totalMember: first.group.totalMember },
      },
    )

    expect(first.upsertMembers.map((member) => member.uid)).toEqual(["u-a"])
    expect(second.upsertMembers.map((member) => member.uid)).toEqual(["u-b"])
    expect(second.group.returnedCount).toBe(5)
  })

  test("ADD_ADMIN never demotes the creator to admin", () => {
    const result = plan(
      event({ type: "add_admin", updateMembers: [{ uid: "u-owner" }] }),
    )

    expect(result.group.adminIds).not.toContain("u-owner")
    expect(result.upsertMembers[0]?.role).toBe("owner")
  })
})
