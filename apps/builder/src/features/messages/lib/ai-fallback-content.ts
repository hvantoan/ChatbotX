import type { useTranslations } from "next-intl"
import { z } from "zod"

/**
 * Client-side reader of the internal `ai_error` activity row the worker writes
 * (`apps/worker/src/integration/handlers/automated-response/fallback-handoff.ts`)
 * when every AI provider and retry failed and the conversation went to a human.
 *
 * Parsed leniently, like the routing rows: an unknown shape renders as a plain
 * message instead of crashing the list, and a future `reasonCode` (CB-86) only
 * needs one entry in `FALLBACK_KEYS`.
 */

const aiFallbackActivitySchema = z.object({
  type: z.literal("aiFallbackActivity"),
  reasonCode: z.enum([
    "ai_error",
    "no_ai_agent",
    "unsupported_message",
    "stopped_mid_retry",
  ]),
})
export type AiFallbackActivity = z.infer<typeof aiFallbackActivitySchema>

export const getAiFallbackActivity = (
  contentAttributes: unknown,
): AiFallbackActivity | undefined =>
  aiFallbackActivitySchema.safeParse(contentAttributes).data

/**
 * Copy for the internal notice. This row is never sent to a channel and never
 * rendered in the guest Webchat widget, so it names the AI failure plainly for
 * the team rather than softening it for the customer.
 */
const FALLBACK_KEYS = {
  ai_error: "messages.aiFallbackActivity.aiError",
  no_ai_agent: "messages.aiFallbackActivity.noAiAgent",
  unsupported_message: "messages.aiFallbackActivity.unsupportedMessage",
  stopped_mid_retry: "messages.aiFallbackActivity.stoppedMidRetry",
} as const satisfies Record<AiFallbackActivity["reasonCode"], string>

export function formatAiFallbackActivity(
  activity: AiFallbackActivity,
  t: ReturnType<typeof useTranslations>,
): string {
  return t(FALLBACK_KEYS[activity.reasonCode])
}
