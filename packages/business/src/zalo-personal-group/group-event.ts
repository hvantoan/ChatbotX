import type {
  ZaloPersonalGroupMembershipStatus,
  ZaloPersonalGroupRole,
} from "@inboxos.io/database/partials"

export type ZaloPersonalGroupEventKind =
  | "join"
  | "leave"
  | "remove_member"
  | "block_member"
  | "add_admin"
  | "remove_admin"
  | "update"
  | "update_avatar"
  | "join_request"
  | "reconnect"
  | "other"

export type ZaloPersonalGroupEventMemberInput = {
  uid: string
  displayName?: string
  avatar?: string
}

/**
 * Một sự kiện nhóm đã chuẩn hoá. Thời gian là milisecond theo Zalo; dùng để
 * chặn sự kiện cũ/đến sai thứ tự và để snapshot cũ không ghi đè.
 */
export type ZaloPersonalGroupEventInput = {
  type: ZaloPersonalGroupEventKind
  groupId: string
  groupName?: string
  avatar?: string
  creatorId?: string
  updateMembers: ZaloPersonalGroupEventMemberInput[]
  time: Date
}

export type ZaloPersonalGroupEventCurrentGroup = {
  name: string | null
  avatar: string | null
  creatorId: string | null
  adminIds: string[]
  membershipStatus: ZaloPersonalGroupMembershipStatus
  totalMember: number
  isTruncated: boolean
  needsReconcile: boolean
  lastEventAt: Date | null
  /** Mốc bắt đầu snapshot gần nhất; snapshot mới hơn sự kiện thì sự kiện đã cũ. */
  snapshotStartedAt: Date | null
}

export type ZaloPersonalGroupEventCurrentMember = {
  uid: string
  displayName: string
  zaloName: string
  avatar: string | null
  role: ZaloPersonalGroupRole
}

export type ZaloPersonalGroupEventPlannedMember = {
  uid: string
  displayName: string
  zaloName: string
  avatar: string | null
  role: ZaloPersonalGroupRole
}

export type ZaloPersonalGroupEventPlan = {
  status: "applied" | "ignored" | "out_of_order"
  reason?: string
  group: {
    name: string | null
    avatar: string | null
    creatorId: string | null
    adminIds: string[]
    totalMember: number
    returnedCount: number
    needsReconcile: boolean
    membershipStatus: ZaloPersonalGroupMembershipStatus
  }
  upsertMembers: ZaloPersonalGroupEventPlannedMember[]
  deleteMembers: string[]
  contact: { firstName?: string; avatar?: string }
}

/**
 * Sự kiện thay đổi roster. Khi một sự kiện như vậy bị bỏ (cũ hơn mốc đã lưu),
 * dữ liệu có thể đã lệch nên phải xếp reconcile thay vì lặng lẽ bỏ qua.
 */
const ROSTER_EVENT_KINDS = new Set<ZaloPersonalGroupEventKind>([
  "join",
  "leave",
  "remove_member",
  "block_member",
  "add_admin",
  "remove_admin",
])

const trimmed = (value: string | undefined): string | undefined => {
  if (typeof value !== "string") {
    return
  }
  const next = value.trim()
  return next.length > 0 ? next : undefined
}

/**
 * Tính trạng thái kế tiếp của một nhóm và roster từ một sự kiện nhóm, không
 * chạm DB. Hàm thuần để test được toàn bộ ánh xạ sự kiện (idempotent replay,
 * event cũ, placeholder, creator rời nhóm, kẹp `totalMember`).
 */
export const planZaloPersonalGroupEvent = (input: {
  event: ZaloPersonalGroupEventInput
  accountUid: string
  group: ZaloPersonalGroupEventCurrentGroup
  members: ZaloPersonalGroupEventCurrentMember[]
}): ZaloPersonalGroupEventPlan => {
  const { event, accountUid, group } = input
  const rosterEvent = ROSTER_EVENT_KINDS.has(event.type)
  const ignored = (
    reason: string,
    options?: {
      needsReconcile?: boolean
      contact?: { firstName?: string; avatar?: string }
    },
  ): ZaloPersonalGroupEventPlan => ({
    status: "ignored",
    reason,
    group: {
      name: group.name,
      avatar: group.avatar,
      creatorId: group.creatorId,
      adminIds: group.adminIds,
      totalMember: group.totalMember,
      returnedCount: input.members.length,
      needsReconcile: options?.needsReconcile ?? group.needsReconcile,
      membershipStatus: group.membershipStatus,
    },
    upsertMembers: [],
    deleteMembers: [],
    contact: options?.contact ?? {},
  })

  /**
   * Nhóm đã rời/không tìm thấy thì đứng yên, trừ khi chính tài khoản được thêm
   * lại vào nhóm: lúc đó roster cũ không còn đúng nên kích hoạt lại và đánh dấu
   * cần reconcile.
   */
  const rejoined =
    group.membershipStatus !== "active" &&
    event.type === "join" &&
    event.updateMembers.some((member) => member.uid === accountUid)
  if (group.membershipStatus !== "active" && !rejoined) {
    return ignored("membership_status")
  }
  /**
   * Sự kiện cũ hơn mốc đã lưu: không áp dụng (một thay đổi cũ sẽ đè dữ liệu
   * mới), nhưng roster có thể đã lệch nên xếp reconcile.
   */
  if (group.lastEventAt && event.time.getTime() < group.lastEventAt.getTime()) {
    return {
      ...ignored("out_of_order", {
        needsReconcile: rosterEvent || group.needsReconcile,
      }),
      status: "out_of_order",
    }
  }
  /**
   * Snapshot hoàn tất sau thời điểm sự kiện thì dữ liệu snapshot đã mới hơn
   * roster delta này (ví dụ join 10:01, snapshot 10:03 không còn người đó):
   * bỏ phần roster, nhưng Contact không do snapshot ghi nên tên/ảnh vẫn áp.
   */
  if (
    group.snapshotStartedAt &&
    event.time.getTime() < group.snapshotStartedAt.getTime()
  ) {
    const staleContact: { firstName?: string; avatar?: string } = {}
    if (event.type === "update" && trimmed(event.groupName)) {
      staleContact.firstName = trimmed(event.groupName)
    }
    if (
      (event.type === "update" || event.type === "update_avatar") &&
      trimmed(event.avatar)
    ) {
      staleContact.avatar = trimmed(event.avatar)
    }
    return ignored("superseded_by_snapshot", {
      needsReconcile:
        group.needsReconcile || (rosterEvent && group.isTruncated),
      contact: staleContact,
    })
  }

  const membersByUid = new Map(
    input.members.map((member) => [member.uid, { ...member }]),
  )
  const touched = new Set<string>()
  const deleted = new Set<string>()
  const contact: { firstName?: string; avatar?: string } = {}
  let name = group.name
  let avatar = group.avatar
  let creatorId = group.creatorId
  let adminIds = [...group.adminIds]
  let membershipStatus: ZaloPersonalGroupMembershipStatus = "active"
  let needsReconcile = group.needsReconcile || rejoined
  let added = 0
  let removed = 0

  const resolveRole = (uid: string, fallback: ZaloPersonalGroupRole) => {
    if (creatorId && uid === creatorId) {
      return "owner" as const
    }
    if (adminIds.includes(uid)) {
      return "admin" as const
    }
    return fallback
  }

  const upsertMember = (
    member: ZaloPersonalGroupEventMemberInput,
    newRole: ZaloPersonalGroupRole,
  ) => {
    const existing = membersByUid.get(member.uid)
    const displayName = trimmed(member.displayName)
    const memberAvatar = trimmed(member.avatar)
    if (!existing) {
      const resolvedName = displayName ?? member.uid
      if (!displayName) {
        needsReconcile = true
      }
      membersByUid.set(member.uid, {
        uid: member.uid,
        displayName: resolvedName,
        zaloName: resolvedName,
        avatar: memberAvatar ?? null,
        role: resolveRole(member.uid, newRole),
      })
      added += 1
      touched.add(member.uid)
      return
    }
    if (displayName) {
      existing.displayName = displayName
      existing.zaloName = displayName
    }
    if (memberAvatar) {
      existing.avatar = memberAvatar
    }
    existing.role = resolveRole(member.uid, existing.role)
    touched.add(member.uid)
  }

  const removeMember = (uid: string) => {
    const existing = membersByUid.get(uid)
    if (!existing) {
      return
    }
    membersByUid.delete(uid)
    touched.delete(uid)
    deleted.add(uid)
    removed += 1
  }

  const applyCreatorChange = (nextCreatorId: string | undefined) => {
    if (!nextCreatorId || nextCreatorId === creatorId) {
      return
    }
    const previous = creatorId
    creatorId = nextCreatorId
    if (previous) {
      const previousMember = membersByUid.get(previous)
      if (previousMember) {
        previousMember.role = adminIds.includes(previous) ? "admin" : "member"
        touched.add(previous)
      }
    }
    upsertMember({ uid: nextCreatorId }, "owner")
    const nextMember = membersByUid.get(nextCreatorId)
    if (nextMember) {
      nextMember.role = "owner"
    }
  }

  const listedUids = event.updateMembers.map((member) => member.uid)

  switch (event.type) {
    case "join": {
      for (const member of event.updateMembers) {
        upsertMember(member, "member")
      }
      break
    }
    case "leave":
    case "remove_member":
    case "block_member": {
      const unknownDepartures = listedUids.filter(
        (uid) => !membersByUid.has(uid),
      )
      for (const uid of listedUids) {
        removeMember(uid)
      }
      /** Roster từng phần có thể không có dòng của người rời: vẫn phải gỡ admin. */
      adminIds = adminIds.filter((uid) => !listedUids.includes(uid))
      if (listedUids.includes(accountUid)) {
        membershipStatus = "left"
      }
      if (unknownDepartures.length > 0) {
        needsReconcile = true
      }
      if (creatorId && listedUids.includes(creatorId)) {
        const nextCreatorId = trimmed(event.creatorId)
        if (nextCreatorId && nextCreatorId !== creatorId) {
          applyCreatorChange(nextCreatorId)
        } else {
          creatorId = null
          needsReconcile = true
        }
      }
      break
    }
    case "add_admin": {
      for (const uid of listedUids) {
        if (uid !== creatorId && !adminIds.includes(uid)) {
          adminIds.push(uid)
        }
        upsertMember({ uid, displayName: undefined }, "admin")
        const member = membersByUid.get(uid)
        if (member) {
          member.role = resolveRole(uid, "admin")
        }
      }
      break
    }
    case "remove_admin": {
      for (const uid of listedUids) {
        adminIds = adminIds.filter((adminId) => adminId !== uid)
        const member = membersByUid.get(uid)
        if (member) {
          member.role = resolveRole(uid, "member")
          touched.add(uid)
        }
      }
      break
    }
    case "update": {
      const nextName = trimmed(event.groupName)
      if (nextName && nextName !== name) {
        name = nextName
        contact.firstName = nextName
      }
      const nextAvatar = trimmed(event.avatar)
      if (nextAvatar && nextAvatar !== avatar) {
        avatar = nextAvatar
        contact.avatar = nextAvatar
      }
      applyCreatorChange(trimmed(event.creatorId))
      break
    }
    case "update_avatar": {
      const nextAvatar = trimmed(event.avatar)
      if (nextAvatar && nextAvatar !== avatar) {
        avatar = nextAvatar
        contact.avatar = nextAvatar
      }
      break
    }
    default:
      return ignored(event.type)
  }

  if (membershipStatus !== "active") {
    needsReconcile = false
  }

  const returnedCount = membersByUid.size
  const totalMember = Math.max(
    returnedCount,
    group.totalMember + added - removed,
  )

  const upsertMembers: ZaloPersonalGroupEventPlannedMember[] = []
  for (const uid of touched) {
    const member = membersByUid.get(uid)
    if (member) {
      upsertMembers.push(member)
    }
  }

  return {
    status: "applied",
    group: {
      name,
      avatar,
      creatorId,
      adminIds,
      totalMember,
      returnedCount,
      needsReconcile,
      membershipStatus,
    },
    upsertMembers,
    deleteMembers: [...deleted],
    contact,
  }
}
