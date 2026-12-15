// @vitest-environment node
import { describe, expect, test } from "vitest"
import {
  buildZaloGroupTextSegments,
  getZaloGroupContent,
  senderInitials,
} from "../src/features/messages/lib/zalo-group-content"

describe("Zalo group message content", () => {
  test("reads structured sender and mentions from contentAttributes", () => {
    const result = getZaloGroupContent({
      zaloGroup: {
        sender: {
          uid: "u-1",
          name: "Alice",
          avatar: "http://a",
          isSelf: false,
          kind: "member",
        },
        mentions: [{ uid: "-1", pos: 6, len: 4, isAll: true, isMe: false }],
      },
    })
    expect(result?.sender.name).toBe("Alice")
    expect(result?.mentions).toEqual([
      { uid: "-1", pos: 6, len: 4, isAll: true, isMe: false },
    ])
  })

  test("returns undefined for legacy messages without zaloGroup metadata", () => {
    expect(
      getZaloGroupContent({ type: "template", payload: {} }),
    ).toBeUndefined()
    expect(getZaloGroupContent(null)).toBeUndefined()
  })

  test("hides the stored [sender] prefix and highlights valid UTF-16 mention spans", () => {
    const rawText = "Chào @Minh 🎉 @All"
    const storedText = `[Bob] ${rawText}`
    const prefix = "[Bob] ".length
    const segments = buildZaloGroupTextSegments({
      text: storedText,
      senderName: "Bob",
      mentions: [
        { uid: "u-2", pos: 5 + prefix, len: 5, isMe: false, isAll: false },
        { uid: "-1", pos: 14 + prefix, len: 4, isMe: false, isAll: true },
      ],
    })

    expect(segments.map((segment) => segment.text).join("")).toBe(rawText)
    expect(segments.find((segment) => segment.mention?.uid === "u-2")).toEqual({
      text: "@Minh",
      mention: { uid: "u-2", isMe: false, isAll: false },
    })
    expect(segments.find((segment) => segment.mention?.isAll)).toEqual({
      text: "@All",
      mention: { uid: "-1", isMe: false, isAll: true },
    })
  })

  test("does not strip a prefix that is not the stored sender prefix", () => {
    const segments = buildZaloGroupTextSegments({
      text: "Other [Bob] hello",
      senderName: "Bob",
      mentions: [],
    })
    expect(segments.map((segment) => segment.text).join("")).toBe(
      "Other [Bob] hello",
    )
  })

  test("ignores invalid, overlapping and out-of-range mention spans", () => {
    const segments = buildZaloGroupTextSegments({
      text: "[Bob] hello world",
      senderName: "Bob",
      mentions: [
        { uid: "bad-neg", pos: -1, len: 3 },
        { uid: "bad-overflow", pos: 100, len: 2 },
        { uid: "bad-zero", pos: 8, len: 0 },
        { uid: "u-1", pos: 6, len: 5, isMe: true },
        { uid: "u-2", pos: 8, len: 3 },
      ],
    })
    expect(segments.map((segment) => segment.text).join("")).toBe("hello world")
    expect(segments.filter((segment) => segment.mention)).toEqual([
      {
        text: "hello",
        mention: { uid: "u-1", isMe: true, isAll: false },
      },
    ])
  })

  test("handles legacy messages without sender name metadata unchanged", () => {
    const segments = buildZaloGroupTextSegments({
      text: "plain message",
      senderName: "",
      mentions: [],
    })
    expect(segments).toEqual([{ text: "plain message" }])
  })

  test("computes initials for avatar fallbacks", () => {
    expect(senderInitials("Nguyen Van An", "u-1")).toBe("NA")
    expect(senderInitials("", "u-1")).toBe("U-")
  })
})
