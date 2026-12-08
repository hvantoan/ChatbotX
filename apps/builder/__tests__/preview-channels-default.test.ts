// @vitest-environment node

import { describe, expect, test, vi } from "vitest"

const { mockGetCurrentUser } = vi.hoisted(() => ({
  mockGetCurrentUser: vi.fn(),
}))

vi.mock("@/lib/auth/utils", () => ({
  getCurrentUser: mockGetCurrentUser,
}))

vi.mock("@/env", () => ({
  env: { PREVIEW_CHANNEL_EMAILS: undefined },
}))

const { canSeePreviewChannels } = await import(
  "../src/lib/workspace/preview-channels"
)

describe("preview channel allowlist defaults", () => {
  test("no vendor email is allowlisted when PREVIEW_CHANNEL_EMAILS is unset", async () => {
    mockGetCurrentUser.mockResolvedValue({ email: "support@ahachat.com" })

    await expect(canSeePreviewChannels()).resolves.toBe(false)
  })
})
