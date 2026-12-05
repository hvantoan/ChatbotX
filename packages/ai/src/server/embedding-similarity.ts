import type { EmbeddingProvider } from "./embedding-model"

/**
 * Cosine-similarity cutoff a chunk must exceed to be handed to the AI agent.
 *
 * OpenAI and OpenAI-compatible embeddings score Vietnamese questions against
 * Vietnamese chunks noticeably lower than English ones, so both default to 0.4
 * (Gemini's vector space keeps its original 0.55). Raising either default back
 * to 0.7 makes a correct Vietnamese answer look absent and the agent answers
 * "I don't know".
 */
export const embeddingSimilarityThresholds = {
  openai: 0.4,
  gemini: 0.55,
  // OpenAI-compatible embeddings default to text-embedding-3-small.
  openaiCompatible: 0.4,
} as const satisfies Record<EmbeddingProvider, number>

/** Env override; it only applies to the `openaiCompatible` provider. */
export const OPENAI_COMPATIBLE_SIMILARITY_THRESHOLD_ENV =
  "OPENAI_COMPATIBLE_EMBEDDING_SIMILARITY_THRESHOLD"

/**
 * Similarity threshold actually applied for a provider.
 *
 * `OPENAI_COMPATIBLE_EMBEDDING_SIMILARITY_THRESHOLD` is read on every call (not
 * frozen at module load), so a deployment can change it without a rebuild. Only
 * a finite number strictly between 0 and 1 is accepted; anything else (unset,
 * empty, NaN, 0, 1, out of range) falls back to the provider default instead of
 * throwing. Every other provider always uses its table value.
 */
export function resolveEmbeddingSimilarityThreshold(
  provider: EmbeddingProvider,
): number {
  if (provider !== "openaiCompatible") {
    return embeddingSimilarityThresholds[provider]
  }

  const raw = process.env[OPENAI_COMPATIBLE_SIMILARITY_THRESHOLD_ENV]
  const fallback = embeddingSimilarityThresholds.openaiCompatible
  if (raw === undefined || raw.trim() === "") {
    return fallback
  }

  const parsed = Number(raw)
  if (!(Number.isFinite(parsed) && parsed > 0 && parsed < 1)) {
    return fallback
  }

  return parsed
}
