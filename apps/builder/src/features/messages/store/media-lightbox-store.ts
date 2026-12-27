import { create } from "zustand"

export type MediaPreviewItem = {
  id: string
  url: string
  fallbackUrl?: string | null
  retryUrl?: string | null
  name: string
  mimeType: string
  fileType: string
}

type MediaLightboxState = {
  items: MediaPreviewItem[]
  activeIndex: number
  isOpen: boolean
  open: (items: MediaPreviewItem[], initialIndex?: number) => void
  close: () => void
  setActiveIndex: (index: number) => void
}

export const useMediaLightboxStore = create<MediaLightboxState>((set) => ({
  items: [],
  activeIndex: 0,
  isOpen: false,
  open: (items, initialIndex = 0) => {
    if (items.length === 0) {
      return
    }
    const clampedIndex = Math.min(Math.max(initialIndex, 0), items.length - 1)
    set({
      items,
      activeIndex: clampedIndex,
      isOpen: true,
    })
  },
  close: () => set({ isOpen: false }),
  setActiveIndex: (index) =>
    set((state) => {
      if (state.items.length === 0) {
        return state
      }
      const nextIndex = (index + state.items.length) % state.items.length
      return { activeIndex: nextIndex }
    }),
}))
