/**
 * The cache tag of one workspace's AI pause settings. One tag covers both the
 * workspace row and its channel rows, so a single invalidation after any write
 * drops the whole effective-settings picture — a channel override and the
 * workspace value it inherits from can never be read as a mixed pair.
 *
 * Kept in its own module (like `ai-handover-settings/cache-tag.ts`) so the
 * service and any future writer can share it without importing each other.
 */
export const aiPauseSettingsCacheTag = (workspaceId: string): string =>
  `ai-pause-settings:${workspaceId}`
