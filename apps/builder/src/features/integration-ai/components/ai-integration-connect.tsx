"use client"

import type { ReactElement } from "react"
import { SettingRow } from "@/components/setting-row"

type AiIntegrationConnectProps = {
  connectLabel: string
  connectDescription: string
  autoReplyLabel: string
  autoReplyDescription: string
  isConnected: boolean
  autoReply: boolean
  isToggling: boolean
  onToggleAutoReply: (autoReply: boolean) => void
  /** Connect or disconnect action control, chosen by the owning feature. */
  actionSlot: ReactElement
}

/**
 * Giao diện cài đặt chung cho provider AI (chỉ giữ thao tác kết nối / ngắt kết nối).
 */
export function AiIntegrationConnect({
  connectLabel,
  connectDescription,
  actionSlot,
}: AiIntegrationConnectProps) {
  return (
    <div className="flex flex-col space-y-4">
      <SettingRow description={connectDescription} label={connectLabel}>
        {actionSlot}
      </SettingRow>
    </div>
  )
}
