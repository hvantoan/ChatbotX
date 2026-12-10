"use client"

import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@inboxos.io/ui/components/ui/alert"
import { Button } from "@inboxos.io/ui/components/ui/button"
import { TriangleAlertIcon } from "lucide-react"
import { useTranslations } from "next-intl"

type AiPauseStaleScheduleWarningProps = {
  /**
   * Clears the saved schedule. Omitted when the id comes from the workspace
   * row, because a channel cannot opt out of the workspace's schedule: the
   * warning then points at the workspace screen instead of offering a write
   * that would not change anything.
   */
  onClear?: () => void
}

/**
 * The configured `workingHoursId` is not in the workspace's schedule list any
 * more (deleted, or a foreign id the service refuses to resolve). Rendering an
 * empty picker would look like "no schedule" while the row still holds one, so
 * the screens say so and offer both recoveries.
 */
export function AiPauseStaleScheduleWarning({
  onClear,
}: AiPauseStaleScheduleWarningProps) {
  const t = useTranslations("aiPause.settings.staleSchedule")

  return (
    <Alert variant="warning">
      <TriangleAlertIcon aria-hidden />
      <AlertTitle>{t("title")}</AlertTitle>
      <AlertDescription className="flex flex-col items-start gap-2">
        <p>{t("description")}</p>
        {onClear ? (
          <Button onClick={onClear} size="sm" type="button" variant="outline">
            {t("clear")}
          </Button>
        ) : (
          <p className="text-xs">{t("inheritedHint")}</p>
        )}
      </AlertDescription>
    </Alert>
  )
}
