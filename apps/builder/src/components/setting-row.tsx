import { Label } from "@inboxos.io/ui/components/ui/label"
import type { ReactElement, ReactNode } from "react"

type SettingRowProps = {
  label: string
  description?: ReactNode
  readMoreUrl?: string
  children: ReactElement
}

export const SettingRow = (props: SettingRowProps) => {
  const { label, description, children } = props
  return (
    <div className="grid grid-cols-1 items-start gap-3 py-3 md:grid-cols-12 md:gap-8">
      <div className="flex flex-col gap-1 md:col-span-5">
        <Label>{label}</Label>
        {description && (
          <div className="wrap-break-words flex flex-col gap-1 text-muted-foreground text-xs leading-relaxed">
            {description}
          </div>
        )}
      </div>
      <div className="min-w-0 md:col-span-7">{children}</div>
    </div>
  )
}
