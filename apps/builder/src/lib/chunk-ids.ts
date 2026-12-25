export function chunkIds(ids: readonly string[], size: number): string[][] {
  const chunks: string[][] = []
  for (let index = 0; index < ids.length; index += size) {
    chunks.push(ids.slice(index, index + size))
  }
  return chunks
}

type ChunkActionResult =
  | { serverError?: string | null; validationErrors?: unknown }
  | undefined

export type RunChunksOutcome =
  | { ok: true }
  | { ok: false; processed: number; message: string }

export async function runChunks(
  ids: readonly string[],
  size: number,
  run: (chunk: string[]) => Promise<ChunkActionResult>,
  fallbackMessage: string,
): Promise<RunChunksOutcome> {
  let processed = 0
  for (const chunk of chunkIds(ids, size)) {
    const result = await run(chunk)
    if (result?.serverError) {
      return { ok: false, processed, message: result.serverError }
    }
    if (result?.validationErrors) {
      return { ok: false, processed, message: fallbackMessage }
    }
    processed += chunk.length
  }
  return { ok: true }
}
