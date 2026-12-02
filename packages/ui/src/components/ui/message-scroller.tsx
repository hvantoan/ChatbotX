"use client"

import { Button } from "@inboxos.io/ui/components/ui/button"
import { cn } from "@inboxos.io/ui/lib/utils"
import { ArrowDownIcon } from "lucide-react"
import * as React from "react"
import { StickToBottom, useStickToBottomContext } from "use-stick-to-bottom"

/**
 * The chat scroll region. `StickToBottom` keeps the viewport pinned to the
 * newest message only while the reader is already at the bottom, so scrolling
 * up to read an earlier turn is never yanked back by a polling refresh.
 */
function MessageScroller({
  className,
  ...props
}: React.ComponentProps<typeof StickToBottom>) {
  return (
    <StickToBottom
      className={cn(
        "relative flex min-h-0 flex-1 flex-col overflow-hidden",
        className,
      )}
      data-slot="message-scroller"
      {...props}
    />
  )
}

function MessageScrollerViewport({
  className,
  ...props
}: React.ComponentProps<typeof StickToBottom.Content>) {
  return (
    <StickToBottom.Content
      className={cn("flex flex-col gap-4 px-3 py-3", className)}
      data-slot="message-scroller-viewport"
      scrollClassName="overscroll-contain"
      {...props}
    />
  )
}

/**
 * "Jump to latest" — hidden while the reader is at the bottom, because then
 * there is nowhere to jump to.
 */
function MessageScrollerButton({
  className,
  label,
  ...props
}: Omit<React.ComponentProps<typeof Button>, "children"> & {
  label: string
}) {
  const { isAtBottom, scrollToBottom } = useStickToBottomContext()

  return (
    <Button
      aria-label={label}
      className={cn(
        "absolute inset-s-1/2 bottom-2 -translate-x-1/2 rounded-full shadow-md transition-opacity duration-200 rtl:translate-x-1/2",
        isAtBottom ? "pointer-events-none opacity-0" : "opacity-100",
        className,
      )}
      data-slot="message-scroller-button"
      onClick={() => {
        void scrollToBottom()
      }}
      size="icon"
      type="button"
      variant="secondary"
      {...props}
    >
      <ArrowDownIcon />
    </Button>
  )
}

export {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerViewport,
}
