import { messageTypes } from "@inboxos.io/sdk"
import { describe, expect, test } from "vitest"
import { shouldPauseAiForStaffEcho } from "../src/integration/handlers/staff-echo"

const outgoing = { messageType: messageTypes.enum.outgoing }
const incoming = { messageType: messageTypes.enum.incoming }

describe("shouldPauseAiForStaffEcho (AC-05)", () => {
  test("a native-app echo of an agent reply pauses the AI", () => {
    expect(
      shouldPauseAiForStaffEcho({
        inbound: false,
        isOwnSendEcho: false,
        incomingMessage: outgoing as never,
        echoOrigin: "nativeApp",
      }),
    ).toBe(true)
  })

  test("an echo this workspace itself sent never counts", () => {
    expect(
      shouldPauseAiForStaffEcho({
        inbound: false,
        isOwnSendEcho: true,
        incomingMessage: outgoing as never,
      }),
    ).toBe(false)
  })

  test("a third-party app echo is not the owner's agent", () => {
    expect(
      shouldPauseAiForStaffEcho({
        inbound: false,
        isOwnSendEcho: false,
        incomingMessage: outgoing as never,
        echoOrigin: "thirdParty",
      }),
    ).toBe(false)
  })

  test("a Business-AI (watch-mode) echo is not the owner's agent", () => {
    expect(
      shouldPauseAiForStaffEcho({
        inbound: false,
        isOwnSendEcho: false,
        incomingMessage: outgoing as never,
        keepUnread: true,
      }),
    ).toBe(false)
  })

  test("an imported historical outgoing message is not a live staff reply", () => {
    expect(
      shouldPauseAiForStaffEcho({
        inbound: false,
        isOwnSendEcho: false,
        incomingMessage: outgoing as never,
        echoOrigin: "nativeApp",
        isHistoryIngest: true,
      }),
    ).toBe(false)
  })

  test("an inbound contact message is never a staff reply", () => {
    expect(
      shouldPauseAiForStaffEcho({
        inbound: true,
        isOwnSendEcho: false,
        incomingMessage: incoming as never,
      }),
    ).toBe(false)
  })
})
