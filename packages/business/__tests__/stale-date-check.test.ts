// @vitest-environment node

import type {
  AIAgentSalesProfile,
  ConversationSalesState,
} from "@inboxos.io/database/partials"
import { describe, expect, test } from "vitest"
import {
  compileSalesPrompt,
  findSalesProfileStaleDates,
  findStaleDates,
  formatLocalDate,
  type SalesPromptProduct,
} from "../src/ai-agent"

const baseProfile: AIAgentSalesProfile = {
  enabled: true,
  tone: "Thân thiện, xưng em gọi anh/chị",
  role: "Tư vấn viên khóa học",
  objective: "Mời khách đăng ký buổi chia sẻ 12/12 và workshop 19/12/2026",
  targetProducts: [
    {
      productId: "3001",
      priority: 1,
      pitchNote: "Nhắc lịch Zoom 24/12 và mốc 27/12, ưu đãi đến 05/01/2027",
    },
    {
      productId: "3002",
      priority: 2,
      pitchNote: "Sản phẩm ngừng bán có ngày 10/10/2025",
    },
  ],
  forbiddenTopics: [],
  offTopicLimit: 3,
  handoverOnHumanRequest: true,
  handoffMessage: "Anh/chị đợi em một chút ạ",
  handoffTriggers: "Đồng ý mua",
}

const baseProducts: SalesPromptProduct[] = [
  {
    id: "3001",
    name: "Khóa IELTS Foundation",
    price: 2_500_000,
    discount: 20,
    currency: "VND",
    status: "active",
  },
  {
    id: "3002",
    name: "Khóa cũ",
    price: 1_000_000,
    discount: 0,
    currency: "VND",
    status: "inactive",
  },
]

const baseState: ConversationSalesState = {
  stage: "discover",
  pitchedProductIds: [],
  offTopicStreak: 0,
  profileVersion: 1,
}

describe("findStaleDates", () => {
  test("detects expired dd/MM, dd/MM/yy, and dd/MM/yyyy dates while ignoring future and invalid dates", () => {
    const now = new Date("2026-12-29T10:00:00+07:00")
    const matches = findStaleDates({
      text: "Zoom 24/12, mốc 27/12, 12/12 và 19/12/2026; 20/11/26; 05/01/2027 và 30/12; 32/13; 12/24; 30/02; hỗ trợ 24/7; tỷ lệ 1/2; mã đơn 12/05; đánh giá 10/10",
      now,
      timeZone: "Asia/Saigon",
    })

    expect(matches.map((m) => ({ raw: m.raw, isoDate: m.isoDate }))).toEqual([
      { raw: "24/12", isoDate: "2026-12-24" },
      { raw: "27/12", isoDate: "2026-12-27" },
      { raw: "12/12", isoDate: "2026-12-12" },
      { raw: "19/12/2026", isoDate: "2026-12-19" },
      { raw: "20/11/26", isoDate: "2026-11-20" },
    ])
    expect(matches.map((m) => m.daysOverdue)).toEqual([5, 2, 17, 10, 39])
    expect(matches[0]?.excerpt).toContain("Zoom 24/12")
  })

  test("handles year rollover around December and January", () => {
    expect(
      findStaleDates({
        text: "buổi 05/01 và tối 5/1",
        now: new Date("2026-12-29T10:00:00+07:00"),
        timeZone: "Asia/Saigon",
      }),
    ).toEqual([])

    const afterNewYear = findStaleDates({
      text: "buổi 27/12",
      now: new Date("2027-01-05T10:00:00+07:00"),
      timeZone: "Asia/Saigon",
    })
    expect(afterNewYear).toHaveLength(1)
    expect(afterNewYear[0]).toMatchObject({
      raw: "27/12",
      isoDate: "2026-12-27",
      daysOverdue: 9,
    })
  })

  test("avoids 24/7 and fraction false positives while catching valid dates after non-negative words", () => {
    const now = new Date("2026-12-29T10:00:00+07:00")
    expect(
      findStaleDates({
        text: "Ưu đãi đến 05/01/2027, hỗ trợ 24/7",
        now,
        timeZone: "Asia/Saigon",
      }),
    ).toEqual([])
    expect(
      findStaleDates({
        text: "Học buổi tối, tư vấn 24/7",
        now,
        timeZone: "Asia/Saigon",
      }),
    ).toEqual([])
    expect(
      findStaleDates({
        text: "Đăng ký trước 05/01/2027 để giảm 1/2 học phí",
        now,
        timeZone: "Asia/Saigon",
      }),
    ).toEqual([])

    const validMatches = findStaleDates({
      text: "Sự kiện thời trang 12/12; Hạn chốt đơn: 24/12",
      now,
      timeZone: "Asia/Saigon",
    })
    expect(validMatches.map((m) => m.raw)).toEqual(["12/12", "24/12"])
  })

  test("handles sentence-final period dates while ignoring version-like dotted numbers", () => {
    const matches = findStaleDates({
      text: "Hẹn khách buổi 24/12. Phiên bản 12/05.1 không phải ngày.",
      now: new Date("2026-12-29T10:00:00+07:00"),
      timeZone: "Asia/Saigon",
    })
    expect(matches.map((m) => m.raw)).toEqual(["24/12"])
  })

  test("ignores dates embedded inside URLs and honors Asia/Saigon midnight boundary", () => {
    const urlText = "Xem tại https://example.com/events/2026/12/12?d=19/12/2026"
    expect(
      findStaleDates({
        text: urlText,
        now: new Date("2026-12-29T10:00:00+07:00"),
      }),
    ).toEqual([])

    const lateUtc = new Date("2026-12-28T18:00:00.000Z")
    expect(formatLocalDate(lateUtc, "Asia/Saigon")).toBe("29/12/2026")
    const matches = findStaleDates({
      text: "Hạn 28/12",
      now: lateUtc,
      timeZone: "Asia/Saigon",
    })
    expect(matches).toHaveLength(1)
    expect(matches[0]?.daysOverdue).toBe(1)
  })
})

describe("findSalesProfileStaleDates & compileSalesPrompt boundaries", () => {
  test("finds stale dates only in objective and active target pitchNotes", () => {
    const now = new Date("2026-12-29T10:00:00+07:00")
    const staleDates = findSalesProfileStaleDates({
      profile: baseProfile,
      products: baseProducts,
      now,
      timeZone: "Asia/Saigon",
    })

    expect(
      staleDates.map((item) => ({
        field: item.field,
        productId: item.productId,
        raw: item.raw,
      })),
    ).toEqual([
      { field: "objective", productId: undefined, raw: "12/12" },
      { field: "objective", productId: undefined, raw: "19/12/2026" },
      { field: "pitchNote", productId: "3001", raw: "24/12" },
      { field: "pitchNote", productId: "3001", raw: "27/12" },
    ])
  })

  test("adds internal-reference boundaries, current date, and stale-date warning when now is provided", () => {
    const now = new Date("2026-12-29T10:00:00+07:00")
    const prompt = compileSalesPrompt({
      profile: baseProfile,
      products: baseProducts,
      salesState: baseState,
      now,
      timeZone: "Asia/Saigon",
    })

    expect(prompt).toContain("Ngày hiện tại: 29/12/2026 (Asia/Saigon)")
    expect(prompt).toContain(
      "Mục tiêu (chỉ tham khảo nội bộ, tuyệt đối KHÔNG trích nguyên văn cho khách):",
    )
    expect(prompt).toContain(
      "Ghi chú tư vấn (tham khảo nội bộ, KHÔNG trích nguyên văn cho khách):",
    )
    expect(prompt).toContain("Cảnh báo dữ liệu quá hạn (hôm nay là 29/12/2026)")
    expect(prompt).toContain("12/12, 19/12/2026, 24/12, 27/12")
    expect(prompt).toContain("Giá sau giảm: 2000000 VND")
    expect(prompt).not.toContain("10/10/2025")
  })

  test("keeps prompt backward compatible without current-date warning when now is omitted", () => {
    const prompt = compileSalesPrompt({
      profile: baseProfile,
      products: baseProducts,
      salesState: baseState,
    })

    expect(prompt).not.toContain("Ngày hiện tại:")
    expect(prompt).not.toContain("Cảnh báo dữ liệu quá hạn")
    expect(prompt).toContain(
      "Mục tiêu (chỉ tham khảo nội bộ, tuyệt đối KHÔNG trích nguyên văn cho khách):",
    )
  })
})
