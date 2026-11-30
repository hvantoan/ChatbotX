"use client"

import { buttonVariants } from "@inboxos.io/ui/components/ui/button-variants"
import Link from "next/link"
import { useTranslations } from "next-intl"

/**
 * Shown inside the panel while the agent cannot answer yet. Managers get the
 * two links that fix it; a member never sees this because the launcher stays
 * hidden for them until it is configured.
 */
export function MasterAgentSetupGuide({
  workspaceId,
  canManage,
}: {
  workspaceId: string
  canManage: boolean
}) {
  const t = useTranslations("masterAgent")

  return (
    <div className="flex flex-1 flex-col items-start justify-center gap-3 p-4">
      <p className="font-medium text-sm">{t("setup.title")}</p>
      <p className="text-muted-foreground text-xs">{t("setup.description")}</p>
      {canManage ? (
        <div className="flex flex-wrap gap-2">
          <Link
            className={buttonVariants({ size: "sm" })}
            href={`/space/${workspaceId}/settings/ai-providers`}
          >
            {t("setup.openAiProviders")}
          </Link>
          <Link
            className={buttonVariants({ size: "sm", variant: "outline" })}
            href={`/space/${workspaceId}/settings/master-agent`}
          >
            {t("setup.openSettings")}
          </Link>
        </div>
      ) : null}
    </div>
  )
}
