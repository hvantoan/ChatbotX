import { aiPauseAuthenticatedAPI } from "./private"

/** Session (builder) procedures; the public surface is `api/public.ts`. */
export const aiPauseAPI = {
  ...aiPauseAuthenticatedAPI,
}
