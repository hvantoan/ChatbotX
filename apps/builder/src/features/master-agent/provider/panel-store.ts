import { create } from "zustand"

/**
 * The floating chat's UI state. Deliberately tiny and client-only: the panel's
 * open/expanded state and the active session are not worth a URL or a server
 * round trip, and the chat itself is driven by TanStack Query.
 */
export type MasterAgentPanelState = {
  open: boolean
  expanded: boolean
  activeSessionId: string | null
  setOpen: (open: boolean) => void
  setExpanded: (expanded: boolean) => void
  setActiveSessionId: (sessionId: string | null) => void
}

export const useMasterAgentPanelStore = create<MasterAgentPanelState>(
  (set) => ({
    open: false,
    expanded: false,
    activeSessionId: null,
    setOpen: (open) => set({ open }),
    setExpanded: (expanded) => set({ expanded }),
    setActiveSessionId: (activeSessionId) => set({ activeSessionId }),
  }),
)
