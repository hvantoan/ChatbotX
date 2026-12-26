/** Cache tag duy nhất cho hồ sơ phong cách L1/L2 theo workspace (dùng chung cho mọi inbox). */
export const aiStyleProfileCacheTag = (workspaceId: string): string =>
  `ai-style-profile:${workspaceId}`
