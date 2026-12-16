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
  /** Mốc sự kiện roster gần nhất (join/leave/quản trị/đổi owner), không tính đổi tên/ảnh. */
  lastEventAt: Date | null
  /** Mốc sự kiện metadata (tên/ảnh nhóm) gần nhất đã áp vào contact. */
  metadataEventAt: Date | null
  /** Mốc bắt đầu snapshot gần nhất; snapshot mới hơn sự kiện thì sự kiện đã cũ. */
  snapshotStartedAt: Date | null
}

export type ZaloPersonalGroupEventCurrentMember = {
  uid: string
  displayName: string
  zaloName: string
  avatar: string | null
  role: ZaloPersonalGroupRole
  /** Lần xác nhận gần nhất bởi snapshot; dòng kế thừa từ snapshot cũ có mốc cũ hơn. */
  syncedAt: Date | null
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
    lastEventAt: Date | null
    metadataEventAt: Date | null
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
 * event cũ, placeholder, creator rời nhóm, kẹp `totalMember`, watermark roster
 * và watermark metadata tách riêng).
 */
export const planZaloPersonalGroupEvent = (input: {
  event: ZaloPersonalGroupEventInput
  accountUid: string
  group: ZaloPersonalGroupEventCurrentGroup
  members: ZaloPersonalGroupEventCurrentMember[]
}): ZaloPersonalGroupEventPlan => {
  const { event, accountUid, group } = input
  const eventAt = event.time.getTime()
  const rosterEvent = ROSTER_EVENT_KINDS.has(event.type)
  const metadataEvent =
    event.type === "update" || event.type === "update_avatar"
  const ignored = (
    reason: string,
    options?: {
      needsReconcile?: boolean
      contact?: { firstName?: string; avatar?: string }
      metadataEventAt?: Date
      lastEventAt?: Date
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
      lastEventAt: options?.lastEventAt ?? group.lastEventAt,
      metadataEventAt: options?.metadataEventAt ?? group.metadataEventAt,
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
   * Roster chỉ xếp thứ tự theo mốc sự kiện roster: một lần đổi tên/ảnh đến
   * trước không được làm một sự kiện rời nhóm (dù cũ hơn) bị bỏ.
   */
  if (
    rosterEvent &&
    group.lastEventAt &&
    eventAt < group.lastEventAt.getTime()
  ) {
    return {
      ...ignored("out_of_order", { needsReconcile: true }),
      status: "out_of_order",
    }
  }
  if (
    metadataEvent &&
    group.metadataEventAt &&
    eventAt < group.metadataEventAt.getTime()
  ) {
    return { ...ignored("out_of_order"), status: "out_of_order" }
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
  let lastEventAt = group.lastEventAt
  let metadataEventAt = group.metadataEventAt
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
        syncedAt: null,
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

  /**
   * Dòng đã được snapshot gần nhất xác nhận (trả về trong roster), hoặc được
   * xác nhận muộn hơn chính sự kiện, thì sự kiện cũ hơn không được xoá. Dòng kế
   * thừa từ snapshot từng phần (không được trả về lần này) vẫn bị một sự kiện
   * mới hơn lần xác nhận cuối của nó loại bỏ.
   */
  const protectedBySnapshot = (uid: string): boolean => {
    const row = membersByUid.get(uid)
    if (!row?.syncedAt) {
      return false
    }
    if (
      group.snapshotStartedAt &&
      row.syncedAt.getTime() >= group.snapshotStartedAt.getTime()
    ) {
      return true
    }
    return eventAt < row.syncedAt.getTime()
  }

  const applyDeparture = (uids: string[]) => {
    const unknownDepartures = uids.filter((uid) => !membersByUid.has(uid))
    const adminKeyBefore = adminIds.join("\u0000")
    const creatorBefore = creatorId
    for (const uid of uids) {
      removeMember(uid)
    }
    /** Roster từng phần có thể không có dòng của người rời: vẫn phải gỡ admin. */
    adminIds = adminIds.filter((uid) => !uids.includes(uid))
    if (uids.includes(accountUid)) {
      membershipStatus = "left"
    }
    if (creatorId && uids.includes(creatorId)) {
      const nextCreatorId = trimmed(event.creatorId)
      if (nextCreatorId && nextCreatorId !== creatorId) {
        applyCreatorChange(nextCreatorId)
      } else {
        creatorId = null
        needsReconcile = true
      }
    }
    const changed =
      deleted.size > 0 ||
      adminIds.join("\u0000") !== adminKeyBefore ||
      creatorId !== creatorBefore ||
      membershipStatus === "left"
    return { unknownDepartures, changed }
  }

  const listedUids = event.updateMembers.map((member) => member.uid)
  const supersededBySnapshot = Boolean(
    group.snapshotStartedAt && eventAt < group.snapshotStartedAt.getTime(),
  )

  /** Sự kiện metadata: đổi tên/ảnh nhóm, không bao giờ đổi watermark roster. */
  if (metadataEvent) {
    const nextName = trimmed(event.groupName)
    const nextAvatar = trimmed(event.avatar)
    if (supersededBySnapshot) {
      /**
       * Cả tên/ảnh nhóm trong DB đã mới hơn sự kiện (snapshot ghi đè), nhưng
       * Contact không do snapshot ghi nên vẫn cập nhật contact theo mốc metadata.
       */
      const staleContact: { firstName?: string; avatar?: string } = {}
      if (event.type === "update" && nextName) {
        staleContact.firstName = nextName
      }
      if (nextAvatar) {
        staleContact.avatar = nextAvatar
      }
      return ignored("superseded_by_snapshot", {
        contact: staleContact,
        metadataEventAt: event.time,
      })
    }
    if (event.type === "update") {
      if (nextName && nextName !== name) {
        name = nextName
        contact.firstName = nextName
      }
      if (nextAvatar && nextAvatar !== avatar) {
        avatar = nextAvatar
        contact.avatar = nextAvatar
      }
      const nextCreatorId = trimmed(event.creatorId)
      if (nextCreatorId && nextCreatorId !== creatorId) {
        const previousCreator = creatorId
        creatorId = nextCreatorId
        if (previousCreator) {
          const previousMember = membersByUid.get(previousCreator)
          if (previousMember) {
            previousMember.role = adminIds.includes(previousCreator)
              ? "admin"
              : "member"
            touched.add(previousCreator)
          }
        }
        upsertMember({ uid: nextCreatorId }, "owner")
        const nextMember = membersByUid.get(nextCreatorId)
        if (nextMember) {
          nextMember.role = "owner"
        }
        lastEventAt = event.time
      }
    } else if (nextAvatar && nextAvatar !== avatar) {
      avatar = nextAvatar
      contact.avatar = nextAvatar
    }
    metadataEventAt = event.time
  } else if (rosterEvent) {
    if (supersededBySnapshot) {
      if (
        event.type === "leave" ||
        event.type === "remove_member" ||
        event.type === "block_member"
      ) {
        /**
         * Chỉ dòng kế thừa (snapshot từng phần không trả về) mới bị sự kiện cũ
         * hơn snapshot loại bỏ; dòng snapshot đã xác nhận và chính tài khoản
         * (snapshot chứng minh còn trong nhóm) được giữ.
         */
        const removable = listedUids.filter(
          (uid) => uid !== accountUid && !protectedBySnapshot(uid),
        )
        const { unknownDepartures, changed } = applyDeparture(removable)
        if (!changed) {
          return ignored("superseded_by_snapshot", {
            needsReconcile:
              group.needsReconcile ||
              (group.isTruncated && unknownDepartures.length > 0),
          })
        }
        lastEventAt = event.time
        if (group.isTruncated && unknownDepartures.length > 0) {
          needsReconcile = true
        }
      } else {
        return ignored("superseded_by_snapshot", {
          needsReconcile: group.needsReconcile || group.isTruncated,
        })
      }
    } else {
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
          const { unknownDepartures } = applyDeparture(listedUids)
          if (unknownDepartures.length > 0) {
            needsReconcile = true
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
        default:
          return ignored(event.type)
      }
      lastEventAt = event.time
    }
  } else {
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
      upsertMembers.push({
        uid: member.uid,
        displayName: member.displayName,
        zaloName: member.zaloName,
        avatar: member.avatar,
        role: member.role,
      })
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
      lastEventAt,
      metadataEventAt,
    },
    upsertMembers,
    deleteMembers: [...deleted],
    contact,
  }
}
