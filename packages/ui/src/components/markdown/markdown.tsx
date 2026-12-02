"use client"

import { cn } from "@inboxos.io/ui/lib/utils"
import { ImageOffIcon } from "lucide-react"
import type { ComponentProps } from "react"
import ReactMarkdown, { type Components } from "react-markdown"
import remarkGfm from "remark-gfm"

/**
 * Labels the app translates; packages/ui has no i18n of its own.
 */
export type MarkdownLabels = {
  /** Shown in place of an image: model output must not trigger a remote fetch. */
  imageHidden: string
}

const DEFAULT_LABELS: MarkdownLabels = {
  imageHidden: "Image not shown",
}

/**
 * Only absolute `http:`/`https:` URLs survive. `javascript:`, `data:`,
 * `mailto:` and relative paths are dropped, so a hostile reply cannot smuggle
 * a script URL into an anchor.
 */
function isSafeHref(value: string | undefined): value is string {
  if (!value) {
    return false
  }
  try {
    const { protocol } = new URL(value)
    return protocol === "http:" || protocol === "https:"
  } catch {
    return false
  }
}

const urlTransform = (url: string) => (isSafeHref(url) ? url : "")

const baseComponents: Components = {
  a: ({ className, href, children, ...props }) => {
    // A rejected href keeps the text (the reply stays readable) but drops the
    // link: there is nothing safe to navigate to.
    if (!isSafeHref(href)) {
      return <span className={className}>{children}</span>
    }
    return (
      <a
        className={cn(
          "font-medium text-primary underline underline-offset-4 hover:no-underline",
          className,
        )}
        href={href}
        rel="noopener noreferrer"
        target="_blank"
        {...props}
      >
        {children}
      </a>
    )
  },
  // Inline code only; a fenced block is styled by `pre` below.
  code: ({ className, ...props }) => (
    <code
      className={cn(
        "rounded bg-muted px-1 py-0.5 font-mono text-[0.8125rem]",
        className,
      )}
      {...props}
    />
  ),
  h1: ({ className, ...props }) => (
    <h1
      className={cn(
        "mt-4 mb-2 font-semibold text-base tracking-tight first:mt-0",
        className,
      )}
      {...props}
    />
  ),
  h2: ({ className, ...props }) => (
    <h2
      className={cn(
        "mt-4 mb-2 font-semibold text-base tracking-tight first:mt-0",
        className,
      )}
      {...props}
    />
  ),
  h3: ({ className, ...props }) => (
    <h3
      className={cn("mt-3 mb-1.5 font-semibold text-sm first:mt-0", className)}
      {...props}
    />
  ),
  h4: ({ className, ...props }) => (
    <h4
      className={cn("mt-3 mb-1.5 font-semibold text-sm first:mt-0", className)}
      {...props}
    />
  ),
  hr: ({ className, ...props }) => (
    <hr className={cn("my-3 border-border", className)} {...props} />
  ),
  // Task-list checkboxes are read-only in a reply.
  input: ({ className, ...props }) => (
    <input
      className={cn("me-1 align-middle", className)}
      disabled
      readOnly
      {...props}
    />
  ),
  li: ({ className, ...props }) => (
    <li className={cn("leading-relaxed", className)} {...props} />
  ),
  ol: ({ className, ...props }) => (
    <ol
      className={cn("my-2 flex list-decimal flex-col gap-1 ps-5", className)}
      {...props}
    />
  ),
  p: ({ className, ...props }) => (
    <p
      className={cn(
        "text-sm leading-relaxed [&:not(:first-child)]:mt-2.5",
        className,
      )}
      {...props}
    />
  ),
  pre: ({ className, ...props }) => (
    <pre
      className={cn(
        "my-3 overflow-x-auto rounded-lg border bg-muted/50 p-3 text-xs leading-relaxed [&_code]:bg-transparent [&_code]:p-0 [&_code]:text-inherit",
        className,
      )}
      {...props}
    />
  ),
  blockquote: ({ className, ...props }) => (
    <blockquote
      className={cn(
        "my-3 border-border border-s-2 ps-3 text-muted-foreground",
        className,
      )}
      {...props}
    />
  ),
  table: ({ className, ...props }) => (
    <div className="my-3 overflow-x-auto">
      <table
        className={cn("w-full border-collapse text-sm", className)}
        {...props}
      />
    </div>
  ),
  td: ({ className, ...props }) => (
    <td
      className={cn(
        "border-border border-b px-2 py-1.5 text-start align-top",
        className,
      )}
      {...props}
    />
  ),
  th: ({ className, ...props }) => (
    <th
      className={cn(
        "border-border border-b px-2 py-1.5 text-start font-medium",
        className,
      )}
      {...props}
    />
  ),
  ul: ({ className, ...props }) => (
    <ul
      className={cn("my-2 flex list-disc flex-col gap-1 ps-5", className)}
      {...props}
    />
  ),
}

/**
 * Renders an AI reply as GitHub-flavoured Markdown with two hard rules:
 *
 * 1. **No raw HTML** — `react-markdown` never parses HTML without a rehype
 *    plugin, so a reply cannot inject elements.
 * 2. **No remote images** — an `img` node becomes a text placeholder, because
 *    a model-generated URL is an outbound request to an untrusted host.
 */
export function Markdown({
  children,
  className,
  labels,
  ...props
}: Omit<ComponentProps<"div">, "children"> & {
  children: string
  labels?: Partial<MarkdownLabels>
}) {
  const resolved = { ...DEFAULT_LABELS, ...labels }
  const components: Components = {
    ...baseComponents,
    img: ({ alt, className }) => (
      <span
        className={cn(
          "inline-flex items-center gap-1.5 text-muted-foreground text-xs italic",
          className,
        )}
      >
        <ImageOffIcon className="size-3.5" />
        {resolved.imageHidden}
        {alt ? ` (${alt})` : null}
      </span>
    ),
  }

  return (
    <div
      className={cn("wrap-break-word min-w-0 max-w-none", className)}
      data-slot="markdown"
      {...props}
    >
      <ReactMarkdown
        components={components}
        remarkPlugins={[remarkGfm]}
        urlTransform={urlTransform}
      >
        {children}
      </ReactMarkdown>
    </div>
  )
}
