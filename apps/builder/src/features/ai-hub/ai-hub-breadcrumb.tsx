"use client"
import { usePathname } from "next/navigation"
import { useTranslations } from "next-intl"
import { AppTab } from "@/components/app-tab"
import { useWorkspaceId } from "@/hooks/routing"

export function AITab() {
  const workspaceId = useWorkspaceId()

  const t = useTranslations()

  const pathname = usePathname()
  // The section is the segment after /space/{workspaceId}, so nested pages
  // such as /ai-files/{id} keep their tab lit.
  const segments = pathname.split("/")
  const section = segments[segments.indexOf("space") + 2]
  const subsection = segments[segments.indexOf("space") + 3]
  const isLogsTab = section === "ai-agents" && subsection === "logs"

  return (
    <AppTab
      tabs={[
        {
          label: t("aiAgent.name"),
          href: `/space/${workspaceId}/ai-agents`,
          isActive: section === "ai-agents" && !isLogsTab,
        },
        {
          label: t("aiAgentLogs.tabLabel"),
          href: `/space/${workspaceId}/ai-agents/logs`,
          isActive: isLogsTab,
        },
        {
          label: t("aiFiles.title"),
          href: `/space/${workspaceId}/ai-files`,
          isActive: section === "ai-files",
        },
        {
          label: t("aiFunctions.title"),
          href: `/space/${workspaceId}/ai-functions`,
          isActive: section === "ai-functions",
        },
        {
          label: t("aiMcpServers.title"),
          href: `/space/${workspaceId}/ai-mcp-servers`,
          isActive: section === "ai-mcp-servers",
        },
        {
          label: t("aiStyle.tabLabel"),
          href: `/space/${workspaceId}/ai-style`,
          isActive: section === "ai-style",
        },
      ]}
    />
  )
}
