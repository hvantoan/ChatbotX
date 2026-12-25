import { describe, expect, test, vi } from "vitest"
import { chunkIds, runChunks } from "@/lib/chunk-ids"

describe("chunkIds", () => {
  test("splits a large selection without losing or reordering ids", () => {
    const ids = Array.from({ length: 205 }, (_, index) => `contact-${index}`)

    expect(chunkIds(ids, 100)).toEqual([
      ids.slice(0, 100),
      ids.slice(100, 200),
      ids.slice(200),
    ])
  })

  test("returns no chunks for an empty selection", () => {
    expect(chunkIds([], 100)).toEqual([])
  })
})

describe("runChunks", () => {
  const ids = ["a", "b", "c"]

  test("runs every chunk and reports success", async () => {
    const run = vi.fn().mockResolvedValue({})
    const outcome = await runChunks(ids, 2, run, "fallback")

    expect(run).toHaveBeenCalledTimes(2)
    expect(outcome).toEqual({ ok: true })
  })

  test("reports how many ids were applied before a server error", async () => {
    const run = vi
      .fn()
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({ serverError: "boom" })
    const outcome = await runChunks(ids, 2, run, "fallback")

    expect(outcome).toEqual({ ok: false, processed: 2, message: "boom" })
    expect(run).toHaveBeenCalledTimes(2)
  })

  test("uses the fallback message on validation errors", async () => {
    const run = vi.fn().mockResolvedValue({ validationErrors: { ids: {} } })
    const outcome = await runChunks(ids, 2, run, "fallback")

    expect(outcome).toEqual({ ok: false, processed: 0, message: "fallback" })
  })
})
