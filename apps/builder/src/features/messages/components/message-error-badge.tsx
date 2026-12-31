"use client"

import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@inboxos.io/ui/components/ui/popover"
import { AlertCircleIcon } from "lucide-react"

type MessageErrorBadgeProps = {
  label: string
  detail: string
}

/**
 * Biểu tượng lỗi dùng chung cho tin nhắn gửi thất bại và cuộc gọi WhatsApp lỗi.
 * Dùng Popover với nút `<button>` thật để hỗ trợ bấm chuột, cảm ứng và bàn phím.
 */
export const MessageErrorBadge = ({
  label,
  detail,
}: MessageErrorBadgeProps) => (
  <Popover>
    <PopoverTrigger
      aria-label={label}
      className="flex cursor-pointer items-center self-center rounded-full p-1 text-destructive transition-colors hover:bg-destructive/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      render={<button type="button" />}
    >
      <AlertCircleIcon aria-hidden className="size-4" />
    </PopoverTrigger>
    <PopoverContent className="w-72 p-3" side="top">
      <div className="flex items-start gap-2">
        <AlertCircleIcon
          aria-hidden
          className="mt-0.5 size-4 shrink-0 text-destructive"
        />
        <div className="min-w-0 space-y-1">
          <p className="font-medium text-destructive text-xs">{label}</p>
          <p className="break-words text-muted-foreground text-xs">{detail}</p>
        </div>
      </div>
    </PopoverContent>
  </Popover>
)
