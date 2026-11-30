import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const logError = vi.fn()
vi.mock("../src/lib/logger", () => ({
  logger: { error: (input: unknown, msg: string) => logError(input, msg) },
}))

const { startZaloPersonalGatewaySession, ZaloPersonalAPIException } =
  await import("../src")

// The gateway URL and token come from process.env, so each case stubs the
// environment rather than the module. The webhook origin is passed by the
// caller (each app supplies its own validated value).
const credentials = { imei: "imei-1", cookie: [], userAgent: "ua-1" }
const origin = "http://broker.test:3123"

const RECONNECT_HINT = /disconnect and reconnect/i
const UPSTREAM_STATUS = /Zalo Personal Gateway error \(500\)/
const UNREACHABLE_GATEWAY = /Gateway is unreachable/i
const UPSTREAM_BODY = /boom/
const INTERNAL_DETAIL = /gateway\.test|pnpm dev/

const stubFetch = (response: {
  ok?: boolean
  status?: number
  text?: string
  json?: unknown
}) => {
  const fetchMock = vi.fn().mockResolvedValue({
    ok: response.ok ?? true,
    status: response.status ?? 200,
    statusText: "",
    text: async () => response.text ?? "",
    json: async () => response.json ?? {},
  })
  vi.stubGlobal("fetch", fetchMock)
  return fetchMock
}

describe("startZaloPersonalGatewaySession", () => {
  beforeEach(() => {
    vi.unstubAllEnvs()
    vi.stubEnv("ZALO_PERSONAL_GATEWAY_URL", "http://gateway.test:3220/")
    vi.stubEnv("ZALO_PERSONAL_GATEWAY_TOKEN", "t".repeat(32))
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })

  test("registers the session with the webhook URL built from the origin", async () => {
    const fetchMock = stubFetch({
      json: { zaloUid: "uid-1", state: "connected" },
    })

    await startZaloPersonalGatewaySession({
      integrationId: "int-1",
      zaloUid: "uid-1",
      credentials,
      webhookSecret: "s".repeat(48),
      proxyUrl: "http://proxy.test:8080",
      origin,
    })

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe("http://gateway.test:3220/accounts/start")
    expect(JSON.parse(init.body as string)).toEqual({
      integrationId: "int-1",
      zaloUid: "uid-1",
      credentials,
      webhookSecret: "s".repeat(48),
      proxyUrl: "http://proxy.test:8080",
      webhookUrl:
        "http://broker.test:3123/integrations/zalo_personal/webhook?zaloUid=uid-1",
    })
  })

  test("omits the proxy when the channel has none", async () => {
    const fetchMock = stubFetch({
      json: { zaloUid: "uid-1", state: "connected" },
    })

    await startZaloPersonalGatewaySession({
      integrationId: "int-1",
      zaloUid: "uid-1",
      credentials,
      webhookSecret: "s".repeat(48),
      origin,
    })

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(JSON.parse(init.body as string)).not.toHaveProperty("proxyUrl")
  })
})

describe("gateway errors", () => {
  beforeEach(() => {
    vi.unstubAllEnvs()
    vi.stubEnv("ZALO_PERSONAL_GATEWAY_URL", "http://gateway.test:3220")
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })

  test("maps a session_not_connected 409 to the caller-actionable message", async () => {
    stubFetch({
      ok: false,
      status: 409,
      text: '{"error":"not connected","code":"session_not_connected"}',
    })

    const error = await startZaloPersonalGatewaySession({
      integrationId: "int-1",
      zaloUid: "uid-1",
      credentials,
      webhookSecret: "s".repeat(48),
      origin,
    }).catch((err: unknown) => err)

    expect(error).toBeInstanceOf(ZaloPersonalAPIException)
    expect((error as ZaloPersonalAPIException).httpStatusCode).toBe(409)
    expect((error as ZaloPersonalAPIException).message).toMatch(RECONNECT_HINT)
  })

  test("keeps a non-session status without leaking the gateway body", async () => {
    stubFetch({ ok: false, status: 500, text: "internal detail: boom" })

    const error = await startZaloPersonalGatewaySession({
      integrationId: "int-1",
      zaloUid: "uid-1",
      credentials,
      webhookSecret: "s".repeat(48),
      origin,
    }).catch((err: unknown) => err)

    expect((error as ZaloPersonalAPIException).httpStatusCode).toBe(500)
    expect((error as ZaloPersonalAPIException).message).toMatch(UPSTREAM_STATUS)
    expect((error as ZaloPersonalAPIException).message).not.toMatch(
      UPSTREAM_BODY,
    )
    expect(logError).toHaveBeenCalledWith(
      expect.objectContaining({ status: 500, body: "internal detail: boom" }),
      expect.any(String),
    )
  })

  test("says the gateway is unreachable and keeps the detail in the log", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new TypeError("fetch failed")),
    )

    const error = await startZaloPersonalGatewaySession({
      integrationId: "int-1",
      zaloUid: "uid-1",
      credentials,
      webhookSecret: "s".repeat(48),
      origin,
    }).catch((err: unknown) => err)

    expect((error as ZaloPersonalAPIException).httpStatusCode).toBe(502)
    expect((error as ZaloPersonalAPIException).message).toMatch(
      UNREACHABLE_GATEWAY,
    )
    expect((error as ZaloPersonalAPIException).message).not.toMatch(
      INTERNAL_DETAIL,
    )
    expect(logError).toHaveBeenCalledWith(
      expect.objectContaining({ baseUrl: "http://gateway.test:3220" }),
      expect.any(String),
    )
  })
})
