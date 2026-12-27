"use client"

import { Button, buttonVariants } from "@inboxos.io/ui/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from "@inboxos.io/ui/components/ui/dialog"
import { cn } from "@inboxos.io/ui/lib/utils"
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  DownloadIcon,
  ExternalLinkIcon,
  FileIcon,
  FilmIcon,
  ImageIcon,
  RotateCwIcon,
  XIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from "lucide-react"
import { useTranslations } from "next-intl"
import { useCallback, useEffect, useState } from "react"
import {
  type MediaPreviewItem,
  useMediaLightboxStore,
} from "../store/media-lightbox-store"

const ZOOM_STEPS = [1, 1.5, 2, 3] as const

const isPdfItem = (item: MediaPreviewItem): boolean =>
  item.mimeType.toLowerCase() === "application/pdf" ||
  item.name.toLowerCase().endsWith(".pdf") ||
  item.url.toLowerCase().split("?")[0]?.endsWith(".pdf") === true

const isVideoItem = (item: MediaPreviewItem): boolean =>
  item.fileType === "video" ||
  (item.fileType === "gif" && item.mimeType.startsWith("video/"))

const isImageItem = (item: MediaPreviewItem): boolean =>
  item.fileType === "image" ||
  (item.fileType === "gif" && !item.mimeType.startsWith("video/"))

const resolveSafeExternalUrl = (rawUrl: string | null | undefined) => {
  if (!rawUrl) {
    return
  }
  try {
    const parsed = new URL(rawUrl, window.location.origin)
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.toString()
    }
    return
  } catch {
    return
  }
}

export function MediaLightboxDialog() {
  const t = useTranslations()
  const { items, activeIndex, isOpen, close, setActiveIndex } =
    useMediaLightboxStore()
  const [zoomIndex, setZoomIndex] = useState(0)
  const [failureCount, setFailureCount] = useState(0)

  const currentItem = items[activeIndex] ?? null
  const hasMultiple = items.length > 1

  const resetViewState = useCallback(() => {
    setZoomIndex(0)
    setFailureCount(0)
  }, [])

  useEffect(() => {
    if (!(isOpen && hasMultiple)) {
      return
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "ArrowLeft") {
        event.preventDefault()
        setActiveIndex(activeIndex - 1)
        resetViewState()
      } else if (event.key === "ArrowRight") {
        event.preventDefault()
        setActiveIndex(activeIndex + 1)
        resetViewState()
      }
    }
    window.addEventListener("keydown", handleKeyDown)
    return () => window.removeEventListener("keydown", handleKeyDown)
  }, [isOpen, hasMultiple, activeIndex, setActiveIndex, resetViewState])

  if (!currentItem) {
    return null
  }

  const candidates = [
    currentItem.url,
    currentItem.fallbackUrl ?? undefined,
    currentItem.retryUrl ?? undefined,
  ].filter((value): value is string => Boolean(value))
  const resolvedUrl =
    candidates[Math.min(failureCount, Math.max(candidates.length - 1, 0))] ??
    currentItem.url
  const downloadUrl =
    resolveSafeExternalUrl(currentItem.fallbackUrl ?? currentItem.url) ??
    currentItem.url
  const openUrl = resolveSafeExternalUrl(resolvedUrl) ?? downloadUrl

  const isImage = isImageItem(currentItem)
  const isVideo = isVideoItem(currentItem)
  const isPdf = !(isImage || isVideo) && isPdfItem(currentItem)
  const zoomScale = ZOOM_STEPS[zoomIndex] ?? 1

  const handleMediaError = () => {
    setFailureCount((count) => Math.min(count + 1, candidates.length - 1))
  }

  const renderHeaderIcon = () => {
    if (isImage) {
      return <ImageIcon className="size-4 shrink-0 text-muted-foreground" />
    }
    if (isVideo) {
      return <FilmIcon className="size-4 shrink-0 text-muted-foreground" />
    }
    return <FileIcon className="size-4 shrink-0 text-muted-foreground" />
  }

  const handleStep = (delta: number) => {
    setActiveIndex(activeIndex + delta)
    resetViewState()
  }

  return (
    <Dialog
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          close()
          resetViewState()
        }
      }}
      open={isOpen}
    >
      <DialogContent
        className="flex h-[86vh] max-w-5xl flex-col gap-0 overflow-hidden bg-background/95 p-0 backdrop-blur-sm sm:max-w-5xl"
        showCloseButton={false}
      >
        <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b px-3">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            {renderHeaderIcon()}
            <DialogTitle className="truncate font-medium text-sm leading-5">
              {currentItem.name}
            </DialogTitle>
            {hasMultiple ? (
              <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground tabular-nums">
                {activeIndex + 1} / {items.length}
              </span>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {isImage ? (
              <>
                <Button
                  aria-label={t("messages.zoomOut")}
                  disabled={zoomIndex === 0}
                  onClick={() => setZoomIndex((idx) => Math.max(0, idx - 1))}
                  size="icon"
                  title={t("messages.zoomOut")}
                  type="button"
                  variant="ghost"
                >
                  <ZoomOutIcon className="size-4" />
                </Button>
                <span className="min-w-10 text-center text-muted-foreground text-xs tabular-nums">
                  {Math.round(zoomScale * 100)}%
                </span>
                <Button
                  aria-label={t("messages.zoomIn")}
                  disabled={zoomIndex === ZOOM_STEPS.length - 1}
                  onClick={() =>
                    setZoomIndex((idx) =>
                      Math.min(ZOOM_STEPS.length - 1, idx + 1),
                    )
                  }
                  size="icon"
                  title={t("messages.zoomIn")}
                  type="button"
                  variant="ghost"
                >
                  <ZoomInIcon className="size-4" />
                </Button>
              </>
            ) : null}

            <a
              aria-label={t("actions.download")}
              className={cn(buttonVariants({ size: "icon", variant: "ghost" }))}
              download={currentItem.name}
              href={downloadUrl}
              rel="noopener noreferrer"
              title={t("actions.download")}
            >
              <DownloadIcon className="size-4" />
            </a>

            <a
              aria-label={t("messages.openInNewTab")}
              className={cn(buttonVariants({ size: "icon", variant: "ghost" }))}
              href={openUrl}
              rel="noopener noreferrer"
              target="_blank"
              title={t("messages.openInNewTab")}
            >
              <ExternalLinkIcon className="size-4" />
            </a>

            {currentItem.retryUrl ? (
              <a
                aria-label={t("messages.reloadAttachment")}
                className={cn(
                  buttonVariants({ size: "icon", variant: "ghost" }),
                )}
                href={currentItem.retryUrl}
                rel="noopener noreferrer"
                target="_blank"
                title={t("messages.reloadAttachment")}
              >
                <RotateCwIcon className="size-4" />
              </a>
            ) : null}

            <Button
              aria-label={t("messages.closePreview")}
              onClick={() => {
                close()
                resetViewState()
              }}
              size="icon"
              title={t("messages.closePreview")}
              type="button"
              variant="ghost"
            >
              <XIcon className="size-4" />
            </Button>
          </div>
        </div>

        <div className="scrollbar-thin-autohide relative flex min-h-0 flex-1 items-center justify-center overflow-auto bg-muted/40 p-4">
          {hasMultiple ? (
            <>
              <Button
                aria-label={t("messages.previousMedia")}
                className="absolute start-3 top-1/2 z-10 size-9 -translate-y-1/2 rounded-full border bg-background/85 shadow-sm backdrop-blur-sm hover:bg-background"
                onClick={() => handleStep(-1)}
                size="icon"
                type="button"
                variant="ghost"
              >
                <ChevronLeftIcon className="size-5 rtl:rotate-180" />
              </Button>
              <Button
                aria-label={t("messages.nextMedia")}
                className="absolute end-3 top-1/2 z-10 size-9 -translate-y-1/2 rounded-full border bg-background/85 shadow-sm backdrop-blur-sm hover:bg-background"
                onClick={() => handleStep(1)}
                size="icon"
                type="button"
                variant="ghost"
              >
                <ChevronRightIcon className="size-5 rtl:rotate-180" />
              </Button>
            </>
          ) : null}

          {isImage ? (
            <button
              aria-label={
                zoomScale > 1 ? t("messages.zoomOut") : t("messages.zoomIn")
              }
              className="flex max-h-full max-w-full cursor-zoom-in items-center justify-center border-0 bg-transparent p-0 focus-visible:outline-none data-[zoomed=true]:cursor-zoom-out"
              data-zoomed={zoomScale > 1}
              onClick={() => setZoomIndex((idx) => (idx === 0 ? 2 : 0))}
              type="button"
            >
              {/* biome-ignore lint/performance/noImgElement: lightbox displays full original media bytes with dynamic zoom and fallback URL */}
              {/* biome-ignore lint/a11y/noNoninteractiveElementInteractions: forwards image load errors to fallback URL chain */}
              <img
                alt={currentItem.name}
                className="h-auto max-h-[calc(86vh-6rem)] w-auto max-w-full rounded-md object-contain transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none"
                height={800}
                onError={handleMediaError}
                src={resolvedUrl}
                style={{ transform: `scale(${zoomScale})` }}
                width={1200}
              />
            </button>
          ) : null}

          {isVideo ? (
            <video
              autoPlay
              className="max-h-full max-w-full rounded-lg bg-black"
              controls
              key={resolvedUrl}
              onError={handleMediaError}
              playsInline
            >
              <track default kind="captions" />
              <source
                onError={handleMediaError}
                src={resolvedUrl}
                type={currentItem.mimeType}
              />
            </video>
          ) : null}

          {isPdf ? (
            <div className="flex h-full w-full flex-col gap-2">
              <iframe
                className="h-full min-h-0 w-full flex-1 rounded-md border bg-white"
                src={openUrl}
                title={currentItem.name}
              />
              <div className="flex flex-wrap items-center justify-center gap-2 text-muted-foreground text-xs">
                <span>{t("messages.filePreviewFallback")}</span>
                <a
                  className="font-medium text-primary hover:underline"
                  download={currentItem.name}
                  href={downloadUrl}
                  rel="noopener noreferrer"
                >
                  {t("actions.download")}
                </a>
                <span>·</span>
                <a
                  className="font-medium text-primary hover:underline"
                  href={openUrl}
                  rel="noopener noreferrer"
                  target="_blank"
                >
                  {t("messages.openInNewTab")}
                </a>
              </div>
            </div>
          ) : null}

          {isImage || isVideo || isPdf ? null : (
            <div className="flex max-w-sm flex-col items-center gap-3 rounded-xl border bg-background p-6 text-center">
              <div className="flex size-12 items-center justify-center rounded-full bg-muted">
                <FileIcon className="size-6 text-muted-foreground" />
              </div>
              <div className="flex flex-col gap-1">
                <p className="break-all font-medium text-sm">
                  {currentItem.name}
                </p>
                {currentItem.mimeType ? (
                  <p className="text-muted-foreground text-xs">
                    {currentItem.mimeType}
                  </p>
                ) : null}
                <p className="text-muted-foreground text-xs">
                  {t("messages.filePreviewFallback")}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <a
                  className={cn(buttonVariants({ size: "sm" }))}
                  download={currentItem.name}
                  href={downloadUrl}
                  rel="noopener noreferrer"
                >
                  <DownloadIcon className="size-4" />
                  {t("actions.download")}
                </a>
                <a
                  className={cn(
                    buttonVariants({ size: "sm", variant: "outline" }),
                  )}
                  href={openUrl}
                  rel="noopener noreferrer"
                  target="_blank"
                >
                  <ExternalLinkIcon className="size-4" />
                  {t("messages.openInNewTab")}
                </a>
              </div>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
