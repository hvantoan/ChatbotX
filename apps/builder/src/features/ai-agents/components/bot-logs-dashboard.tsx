"use client"

import type {
  BotLogSource,
  BotLogStatus,
  BotLogsTimeWindow,
} from "@inboxos.io/business/bot-observability"
import { Badge } from "@inboxos.io/ui/components/ui/badge"
import { Button } from "@inboxos.io/ui/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@inboxos.io/ui/components/ui/card"
import {
  type ChartConfig,
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
} from "@inboxos.io/ui/components/ui/chart"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@inboxos.io/ui/components/ui/sheet"
import { Skeleton } from "@inboxos.io/ui/components/ui/skeleton"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@inboxos.io/ui/components/ui/table"
import { cn } from "@inboxos.io/ui/lib/utils"
import { useQuery } from "@tanstack/react-query"
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Clock,
  RefreshCw,
  RotateCcw,
  Server,
} from "lucide-react"
import Link from "next/link"
import { useTranslations } from "next-intl"
import { useState } from "react"
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts"
import { orpc } from "@/lib/orpc/query"

const PAGE_SIZE = 50
const WINDOWS: readonly BotLogsTimeWindow[] = ["24h", "7d", "30d"]
const SOURCES: readonly ("all" | BotLogSource)[] = ["all", "customer", "master"]
const STATUSES: readonly ("all" | BotLogStatus)[] = [
  "all",
  "error",
  "recovered",
  "skipped",
  "success",
]

const formatMs = (value: number | null): string => {
  if (value == null) {
    return "—"
  }
  if (value >= 1000) {
    return `${(value / 1000).toFixed(2)}s`
  }
  return `${Math.round(value)}ms`
}

const formatTimestamp = (iso: string): string => {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) {
    return iso
  }
  return date.toLocaleString(undefined, {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  })
}

const statusBadgeClassName = (status: BotLogStatus): string => {
  if (status === "error") {
    return "border-transparent bg-destructive/10 text-destructive"
  }
  if (status === "recovered") {
    return "border-transparent bg-amber-500/15 text-amber-700 dark:text-amber-300"
  }
  if (status === "skipped") {
    return "border-transparent bg-muted text-muted-foreground"
  }
  return "border-transparent bg-primary/10 text-primary"
}

const HTTP_5XX_PATTERN = /^http_5\d\d$/

/**
 * Màn hình quan sát tổng hợp cho CB-85: kết hợp KPI, biểu đồ lỗi/latency,
 * sức khỏe provider realtime và bảng log từng lượt của Customer AI & Master Agent.
 */
export function BotLogsDashboard({
  workspaceId,
  timezone,
}: {
  workspaceId: string
  timezone: string
}) {
  const t = useTranslations("aiAgentLogs")
  const [timeWindow, setTimeWindow] = useState<BotLogsTimeWindow>("7d")
  const [source, setSource] = useState<"all" | BotLogSource>("all")
  const [status, setStatus] = useState<"all" | BotLogStatus>("all")
  const [provider, setProvider] = useState<string>("all")
  const [offset, setOffset] = useState(0)
  const [selectedMasterTurnId, setSelectedMasterTurnId] = useState<
    string | null
  >(null)

  const filterSource = source === "all" ? undefined : source
  const filterStatus = status === "all" ? undefined : status
  const filterProvider = provider === "all" ? undefined : provider

  const overviewQuery = useQuery(
    orpc.aiAgentsAPI.getLogsOverviewAPI.queryOptions({
      input: {
        workspaceId,
        window: timeWindow,
        timezone,
        source: filterSource,
        provider: filterProvider,
      },
    }),
  )

  const logsQuery = useQuery(
    orpc.aiAgentsAPI.listLogsAPI.queryOptions({
      input: {
        workspaceId,
        window: timeWindow,
        source: filterSource,
        status: filterStatus,
        provider: filterProvider,
        limit: PAGE_SIZE,
        offset,
      },
    }),
  )

  const detailQuery = useQuery({
    ...orpc.aiAgentsAPI.getMasterTurnDetailAPI.queryOptions({
      input: {
        workspaceId,
        id: selectedMasterTurnId ?? "0",
      },
    }),
    enabled: Boolean(selectedMasterTurnId),
  })

  const overview = overviewQuery.data
  const logs = logsQuery.data
  const isRefreshing = overviewQuery.isFetching || logsQuery.isFetching

  const handleRefresh = () => {
    overviewQuery.refetch()
    logsQuery.refetch()
  }

  const windowLabels: Record<BotLogsTimeWindow, string> = {
    "24h": t("filters.windows.24h"),
    "7d": t("filters.windows.7d"),
    "30d": t("filters.windows.30d"),
  }
  const sourceLabels: Record<"all" | BotLogSource, string> = {
    all: t("filters.sources.all"),
    customer: t("filters.sources.customer"),
    master: t("filters.sources.master"),
  }
  const statusLabels: Record<"all" | BotLogStatus, string> = {
    all: t("filters.statuses.all"),
    error: t("filters.statuses.error"),
    recovered: t("filters.statuses.recovered"),
    skipped: t("filters.statuses.skipped"),
    success: t("filters.statuses.success"),
  }

  const reasonLabels: Record<string, string> = {
    handler_error_to_fallback: t("reasons.handler_error_to_fallback"),
    ai_stream_error: t("reasons.ai_stream_error"),
    ai_all_retries_failed: t("reasons.ai_all_retries_failed"),
    global_router_provider_failed: t("reasons.global_router_provider_failed"),
    global_router_destination_failed: t(
      "reasons.global_router_destination_failed",
    ),
    global_router_fallback_failed: t("reasons.global_router_fallback_failed"),
    global_router_config_invalid: t("reasons.global_router_config_invalid"),
    ai_paused: t("reasons.ai_paused"),
    no_ai_agent: t("reasons.no_ai_agent"),
    no_intent_match: t("reasons.no_intent_match"),
    low_confidence: t("reasons.low_confidence"),
    route_guard_blocked: t("reasons.route_guard_blocked"),
    no_content: t("reasons.no_content"),
    not_from_contact: t("reasons.not_from_contact"),
    button_not_found: t("reasons.button_not_found"),
    unsupported_message_type: t("reasons.unsupported_message_type"),
    global_router_no_route: t("reasons.global_router_no_route"),
    global_router_threshold_unmet: t("reasons.global_router_threshold_unmet"),
    global_router_destination_unavailable: t(
      "reasons.global_router_destination_unavailable",
    ),
    fallback: t("reasons.fallback"),
    no_response: t("reasons.no_response"),
    master_agent_failed: t("reasons.master_agent_failed"),
    master_agent_recovered: t("reasons.master_agent_recovered"),
    master_agent_error: t("reasons.master_agent_error"),
  }

  const resolveReasonLabel = (reason: string | null): string => {
    if (!reason) {
      return "—"
    }
    return reasonLabels[reason] ?? t("reasons.unknown")
  }

  const providerHealthReasonLabels: Record<string, string> = {
    invalid_api_key: t("providerHealthReasons.invalid_api_key"),
    transport_timeout: t("providerHealthReasons.transport_timeout"),
    attempt_timeout: t("providerHealthReasons.attempt_timeout"),
    http_429: t("providerHealthReasons.http_429"),
    http_408: t("providerHealthReasons.http_408"),
    http_425: t("providerHealthReasons.http_425"),
    unknown_failure: t("providerHealthReasons.unknown_failure"),
  }

  const resolveProviderHealthReason = (reason: string): string => {
    if (HTTP_5XX_PATTERN.test(reason)) {
      return t("providerHealthReasons.http_5xx")
    }
    return (
      providerHealthReasonLabels[reason] ?? t("providerHealthReasons.unknown")
    )
  }

  const chartConfig: ChartConfig = {
    successCount: {
      label: statusLabels.success,
      theme: { light: "#059669", dark: "#34d399" },
    },
    recoveredCount: {
      label: statusLabels.recovered,
      theme: { light: "#d97706", dark: "#fbbf24" },
    },
    skippedCount: {
      label: statusLabels.skipped,
      theme: { light: "#94a3b8", dark: "#64748b" },
    },
    errorCount: {
      label: statusLabels.error,
      theme: { light: "#e11d48", dark: "#fb7185" },
    },
  }

  const updateFilter = (fn: () => void) => {
    fn()
    setOffset(0)
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h1 className="font-semibold text-2xl tracking-tight">
            {t("header.title")}
          </h1>
          <p className="text-muted-foreground text-sm">
            {t("header.description")}
          </p>
        </div>
        <Button
          disabled={isRefreshing}
          onClick={handleRefresh}
          size="sm"
          type="button"
          variant="outline"
        >
          <RefreshCw
            className={cn("mr-2 h-4 w-4", isRefreshing && "animate-spin")}
          />
          {t("actions.refresh")}
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-1 rounded-md border p-1">
          {WINDOWS.map((option) => (
            <Button
              key={option}
              onClick={() => updateFilter(() => setTimeWindow(option))}
              size="sm"
              type="button"
              variant={timeWindow === option ? "default" : "ghost"}
            >
              {windowLabels[option]}
            </Button>
          ))}
        </div>

        <div className="flex items-center gap-1 rounded-md border p-1">
          {SOURCES.map((option) => (
            <Button
              key={option}
              onClick={() => updateFilter(() => setSource(option))}
              size="sm"
              type="button"
              variant={source === option ? "secondary" : "ghost"}
            >
              {sourceLabels[option]}
            </Button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-1 rounded-md border p-1">
          {STATUSES.map((option) => (
            <Button
              key={option}
              onClick={() => updateFilter(() => setStatus(option))}
              size="sm"
              type="button"
              variant={status === option ? "secondary" : "ghost"}
            >
              {statusLabels[option]}
            </Button>
          ))}
        </div>

        {overview && overview.availableProviders.length > 0 && (
          <div className="flex flex-wrap items-center gap-1 rounded-md border p-1">
            <Button
              onClick={() => updateFilter(() => setProvider("all"))}
              size="sm"
              type="button"
              variant={provider === "all" ? "secondary" : "ghost"}
            >
              {t("filters.allProviders")}
            </Button>
            {overview.availableProviders.map((name) => (
              <Button
                key={name}
                onClick={() => updateFilter(() => setProvider(name))}
                size="sm"
                type="button"
                variant={provider === name ? "secondary" : "ghost"}
              >
                {name}
              </Button>
            ))}
          </div>
        )}
      </div>

      {overviewQuery.isError && (
        <Card className="border-destructive/50">
          <CardContent className="flex items-center justify-between py-4 text-destructive text-sm">
            <span>{t("errors.overviewLoadFailed")}</span>
            <Button
              onClick={handleRefresh}
              size="sm"
              type="button"
              variant="outline"
            >
              {t("actions.retry")}
            </Button>
          </CardContent>
        </Card>
      )}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="font-medium text-sm">
              {t("kpis.total.title")}
            </CardTitle>
            <Activity className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            {overview ? (
              <>
                <div className="font-bold text-2xl">
                  {overview.kpis.total.toLocaleString()}
                </div>
                <p className="text-muted-foreground text-xs">
                  {t("kpis.total.detail", {
                    customer: overview.kpis.customerCount,
                    master: overview.kpis.masterCount,
                  })}
                </p>
              </>
            ) : (
              <Skeleton className="h-10 w-28" />
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="font-medium text-sm">
              {t("kpis.errorRate.title")}
            </CardTitle>
            <AlertTriangle
              className={cn(
                "h-4 w-4",
                (overview?.kpis.technicalErrorRate ?? 0) > 0
                  ? "text-destructive"
                  : "text-muted-foreground",
              )}
            />
          </CardHeader>
          <CardContent>
            {overview ? (
              <>
                <div className="font-bold text-2xl">
                  {overview.kpis.technicalErrorRate.toFixed(1)}%
                </div>
                <p className="text-muted-foreground text-xs">
                  {t("kpis.errorRate.detail", {
                    errors: overview.kpis.errorCount,
                    recovered: overview.kpis.recoveredCount,
                    skipped: overview.kpis.skippedCount,
                  })}
                </p>
              </>
            ) : (
              <Skeleton className="h-10 w-28" />
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="font-medium text-sm">
              {t("kpis.latency.title")}
            </CardTitle>
            <Clock className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            {overview ? (
              <>
                <div className="font-bold text-2xl">
                  {formatMs(overview.kpis.avgLatencyMs)}
                </div>
                <p className="text-muted-foreground text-xs">
                  {t("kpis.latency.detail", {
                    p95: formatMs(overview.kpis.p95LatencyMs),
                  })}
                </p>
              </>
            ) : (
              <Skeleton className="h-10 w-28" />
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="font-medium text-sm">
              {t("kpis.providers.title")}
            </CardTitle>
            <Server
              className={cn(
                "h-4 w-4",
                overview?.kpis.providerWarning
                  ? "text-amber-500"
                  : "text-muted-foreground",
              )}
            />
          </CardHeader>
          <CardContent>
            {overview ? (
              <>
                <div className="font-bold text-2xl">
                  {overview.kpis.usableProviderCount} /{" "}
                  {overview.kpis.totalProviderCount}
                </div>
                <Link
                  className="inline-flex items-center gap-1 text-primary text-xs hover:underline"
                  href={`/space/${workspaceId}/settings/ai-providers`}
                >
                  {t("kpis.providers.manageLink")}
                  <ArrowUpRight className="h-3 w-3" />
                </Link>
              </>
            ) : (
              <Skeleton className="h-10 w-28" />
            )}
          </CardContent>
        </Card>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader className="flex flex-row items-start justify-between gap-2 pb-2">
            <div>
              <CardTitle className="text-base">{t("charts.title")}</CardTitle>
              <CardDescription>{t("charts.description")}</CardDescription>
            </div>
            {overview && overview.kpis.total > 0 && (
              <span className="shrink-0 rounded-full bg-muted px-2.5 py-0.5 font-medium text-muted-foreground text-xs">
                {t("charts.totalSummary", { count: overview.kpis.total })}
              </span>
            )}
          </CardHeader>
          <CardContent className="pt-2">
            {overview && overview.series.length > 0 ? (
              <ChartContainer className="h-72 w-full" config={chartConfig}>
                <BarChart
                  barCategoryGap="24%"
                  data={overview.series}
                  margin={{ top: 8, right: 8, left: -12, bottom: 0 }}
                >
                  <CartesianGrid
                    stroke="var(--border)"
                    strokeDasharray="3 4"
                    strokeOpacity={0.7}
                    vertical={false}
                  />
                  <XAxis
                    axisLine={false}
                    dataKey="bucket"
                    tick={{ fill: "var(--muted-foreground)", fontSize: 12 }}
                    tickFormatter={(val: string) =>
                      overview.granularity === "hour"
                        ? val.slice(11, 16)
                        : val.slice(5)
                    }
                    tickLine={false}
                    tickMargin={10}
                  />
                  <YAxis
                    allowDecimals={false}
                    axisLine={false}
                    tick={{ fill: "var(--muted-foreground)", fontSize: 12 }}
                    tickLine={false}
                    width={40}
                  />
                  <ChartTooltip
                    content={<ChartTooltipContent indicator="dot" />}
                    cursor={{
                      fill: "var(--muted)",
                      fillOpacity: 0.3,
                      stroke: "none",
                      radius: 8,
                    }}
                  />
                  <ChartLegend
                    content={<ChartLegendContent />}
                    verticalAlign="top"
                  />
                  <Bar
                    dataKey="successCount"
                    fill="var(--color-successCount)"
                    maxBarSize={44}
                    radius={[5, 5, 5, 5]}
                    stackId="outcomes"
                    stroke="var(--card)"
                    strokeWidth={2}
                  />
                  <Bar
                    dataKey="recoveredCount"
                    fill="var(--color-recoveredCount)"
                    maxBarSize={44}
                    radius={[5, 5, 5, 5]}
                    stackId="outcomes"
                    stroke="var(--card)"
                    strokeWidth={2}
                  />
                  <Bar
                    dataKey="skippedCount"
                    fill="var(--color-skippedCount)"
                    maxBarSize={44}
                    radius={[5, 5, 5, 5]}
                    stackId="outcomes"
                    stroke="var(--card)"
                    strokeWidth={2}
                  />
                  <Bar
                    dataKey="errorCount"
                    fill="var(--color-errorCount)"
                    maxBarSize={44}
                    radius={[5, 5, 5, 5]}
                    stackId="outcomes"
                    stroke="var(--card)"
                    strokeWidth={2}
                  />
                </BarChart>
              </ChartContainer>
            ) : (
              <div className="flex h-72 items-center justify-center text-muted-foreground text-sm">
                {overviewQuery.isLoading ? (
                  <Skeleton className="h-56 w-full rounded-xl" />
                ) : (
                  t("charts.empty")
                )}
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">
              {t("providersCard.title")}
            </CardTitle>
            <CardDescription>{t("providersCard.description")}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-2">
              {overview && overview.providerHealth.length > 0 ? (
                overview.providerHealth.map((entry) => (
                  <div
                    className="flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-sm"
                    key={entry.providerKey}
                  >
                    <div className="min-w-0">
                      <div className="truncate font-medium">
                        {entry.name || entry.provider}
                      </div>
                      {entry.reason && (
                        <div className="truncate text-muted-foreground text-xs">
                          {resolveProviderHealthReason(entry.reason)}
                        </div>
                      )}
                    </div>
                    <Badge
                      className={cn(
                        "shrink-0",
                        entry.usable
                          ? "border-transparent bg-primary/10 text-primary"
                          : "border-transparent bg-destructive/10 text-destructive",
                      )}
                      variant="outline"
                    >
                      {entry.usable ? (
                        <CheckCircle2 className="mr-1 h-3 w-3" />
                      ) : (
                        <AlertTriangle className="mr-1 h-3 w-3" />
                      )}
                      {entry.usable
                        ? t("providersCard.healthy")
                        : t("providersCard.unhealthy")}
                    </Badge>
                  </div>
                ))
              ) : (
                <p className="text-muted-foreground text-sm">
                  {t("providersCard.empty")}
                </p>
              )}
            </div>

            {overview && overview.providerBreakdown.length > 0 && (
              <div className="space-y-2.5 border-t pt-3">
                <div className="font-medium text-muted-foreground text-xs uppercase">
                  {t("providersCard.usageTitle")}
                </div>
                {overview.providerBreakdown.map((stat) => (
                  <div className="space-y-1 text-xs" key={stat.provider}>
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-medium">
                        {stat.provider}
                      </span>
                      <span className="shrink-0 text-muted-foreground">
                        {stat.percentage}% · {formatMs(stat.avgLatencyMs)} ·{" "}
                        {stat.errorCount} {t("providersCard.errorsSuffix")}
                      </span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                      <div
                        className="h-full rounded-full bg-primary transition-all"
                        style={{
                          width: `${Math.min(100, Math.max(2, stat.percentage))}%`,
                        }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}

            {overview && overview.topReasons.length > 0 && (
              <div className="space-y-2 border-t pt-3">
                <div className="font-medium text-muted-foreground text-xs uppercase">
                  {t("providersCard.reasonsTitle")}
                </div>
                {overview.topReasons.slice(0, 5).map((item) => (
                  <div
                    className="flex items-center justify-between gap-3 text-xs"
                    key={`${item.status}:${item.reason}`}
                  >
                    <span
                      className="min-w-0 truncate text-foreground"
                      title={resolveReasonLabel(item.reason)}
                    >
                      {resolveReasonLabel(item.reason)}
                    </span>
                    <Badge
                      className={cn(
                        "shrink-0 tabular-nums",
                        statusBadgeClassName(item.status),
                      )}
                      variant="outline"
                    >
                      {item.count}
                    </Badge>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between">
          <div>
            <CardTitle className="text-base">{t("table.title")}</CardTitle>
            <CardDescription>{t("table.description")}</CardDescription>
          </div>
          {logs && (
            <span className="text-muted-foreground text-xs">
              {t("table.totalCount", { count: logs.total })}
            </span>
          )}
        </CardHeader>
        <CardContent>
          {logsQuery.isError && (
            <div className="py-8 text-center text-destructive text-sm">
              {t("errors.logsLoadFailed")}
            </div>
          )}
          {!logsQuery.isError && logsQuery.isLoading && (
            <div className="space-y-2">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
            </div>
          )}
          {!(logsQuery.isError || logsQuery.isLoading) &&
            logs &&
            logs.items.length > 0 && (
              <div className="space-y-4">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t("table.columns.time")}</TableHead>
                      <TableHead>{t("table.columns.source")}</TableHead>
                      <TableHead>{t("table.columns.target")}</TableHead>
                      <TableHead>{t("table.columns.provider")}</TableHead>
                      <TableHead>{t("table.columns.latency")}</TableHead>
                      <TableHead>{t("table.columns.status")}</TableHead>
                      <TableHead>{t("table.columns.reason")}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {logs.items.map((entry) => (
                      <TableRow key={entry.id}>
                        <TableCell className="whitespace-nowrap font-mono text-xs">
                          {formatTimestamp(entry.occurredAt)}
                        </TableCell>
                        <TableCell>
                          <Badge variant="outline">
                            {sourceLabels[entry.source]}
                          </Badge>
                        </TableCell>
                        <TableCell>
                          {entry.source === "customer" &&
                            entry.conversationId && (
                              <Link
                                className="inline-flex items-center gap-1 text-primary text-xs hover:underline"
                                href={`/space/${workspaceId}/inbox?conversationId=${entry.conversationId}`}
                              >
                                {t("table.openInbox")}
                                <ArrowUpRight className="h-3 w-3" />
                              </Link>
                            )}
                          {entry.source === "master" && (
                            <Button
                              onClick={() => setSelectedMasterTurnId(entry.id)}
                              size="sm"
                              type="button"
                              variant="ghost"
                            >
                              <RotateCcw className="mr-1 h-3 w-3" />
                              {t("table.viewTrace")}
                            </Button>
                          )}
                          {entry.source === "customer" &&
                            !entry.conversationId &&
                            "—"}
                        </TableCell>
                        <TableCell className="text-xs">
                          <div>{entry.provider ?? "—"}</div>
                          {entry.model && (
                            <div className="font-mono text-muted-foreground">
                              {entry.model}
                            </div>
                          )}
                        </TableCell>
                        <TableCell className="font-mono text-xs">
                          {formatMs(entry.latencyMs)}
                        </TableCell>
                        <TableCell>
                          <Badge
                            className={statusBadgeClassName(entry.status)}
                            variant="outline"
                          >
                            {statusLabels[entry.status]}
                          </Badge>
                        </TableCell>
                        <TableCell
                          className="max-w-72 truncate text-muted-foreground text-xs"
                          title={resolveReasonLabel(entry.reason)}
                        >
                          {resolveReasonLabel(entry.reason)}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>

                <div className="flex items-center justify-end gap-2">
                  <Button
                    disabled={offset === 0}
                    onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
                    size="sm"
                    type="button"
                    variant="outline"
                  >
                    {t("table.previous")}
                  </Button>
                  <Button
                    disabled={!logs.hasMore}
                    onClick={() => setOffset(offset + PAGE_SIZE)}
                    size="sm"
                    type="button"
                    variant="outline"
                  >
                    {t("table.next")}
                  </Button>
                </div>
              </div>
            )}
          {!(logsQuery.isError || logsQuery.isLoading) &&
            (!logs || logs.items.length === 0) && (
              <div className="py-10 text-center text-muted-foreground text-sm">
                {t("table.empty")}
              </div>
            )}
        </CardContent>
      </Card>

      <Sheet
        onOpenChange={(open) => {
          if (!open) {
            setSelectedMasterTurnId(null)
          }
        }}
        open={Boolean(selectedMasterTurnId)}
      >
        <SheetContent className="w-full overflow-y-auto sm:max-w-lg">
          <SheetHeader>
            <SheetTitle>{t("drawer.title")}</SheetTitle>
            <SheetDescription>{t("drawer.description")}</SheetDescription>
          </SheetHeader>
          <div className="mt-4 space-y-4 text-sm">
            {detailQuery.isLoading && <Skeleton className="h-40 w-full" />}
            {detailQuery.isError && (
              <p className="text-destructive">{t("errors.detailLoadFailed")}</p>
            )}
            {detailQuery.data && (
              <>
                <div className="grid grid-cols-2 gap-2 rounded-md border p-3 text-xs">
                  <div>
                    <div className="text-muted-foreground">
                      {t("drawer.status")}
                    </div>
                    <Badge
                      className={cn(
                        "mt-1",
                        statusBadgeClassName(detailQuery.data.status),
                      )}
                      variant="outline"
                    >
                      {statusLabels[detailQuery.data.status]}
                    </Badge>
                  </div>
                  <div>
                    <div className="text-muted-foreground">
                      {t("drawer.latency")}
                    </div>
                    <div className="mt-1 font-mono">
                      {formatMs(detailQuery.data.durationMs)}
                    </div>
                  </div>
                  <div>
                    <div className="text-muted-foreground">
                      {t("drawer.providerModel")}
                    </div>
                    <div className="mt-1 font-mono">
                      {detailQuery.data.provider ?? "—"} /{" "}
                      {detailQuery.data.model ?? "—"}
                    </div>
                  </div>
                  <div>
                    <div className="text-muted-foreground">
                      {t("drawer.promptVersion")}
                    </div>
                    <div className="mt-1 font-mono">
                      {detailQuery.data.systemPromptVersion}
                    </div>
                  </div>
                </div>

                {detailQuery.data.errors.length > 0 && (
                  <div className="space-y-2">
                    <div className="font-medium text-destructive text-xs uppercase">
                      {t("drawer.errorsTitle")}
                    </div>
                    {detailQuery.data.errors.map((err) => (
                      <div
                        className="rounded-md border border-destructive/40 bg-destructive/5 p-2 text-xs"
                        key={`${err.provider ?? "p"}-${err.model ?? "m"}-${err.message}`}
                      >
                        {(err.provider || err.model) && (
                          <div className="mb-1 font-mono text-muted-foreground">
                            {err.provider ?? "—"} / {err.model ?? "—"}
                          </div>
                        )}
                        <div className="break-words">{err.message}</div>
                      </div>
                    ))}
                  </div>
                )}

                <div className="space-y-2">
                  <div className="font-medium text-muted-foreground text-xs uppercase">
                    {t("drawer.stepsTitle", {
                      count: detailQuery.data.stepCount,
                    })}
                  </div>
                  {detailQuery.data.steps.length > 0 ? (
                    detailQuery.data.steps.map((step) => (
                      <div
                        className="rounded-md border p-2 text-xs"
                        key={step.stepNumber}
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-medium">
                            #{step.stepNumber}
                          </span>
                          <span className="font-mono text-muted-foreground">
                            {step.finishReason ?? "—"}
                          </span>
                        </div>
                        {step.toolNames.length > 0 && (
                          <div className="mt-1 font-mono text-muted-foreground">
                            {step.toolNames.join(", ")}
                            {step.toolErrorCount > 0
                              ? ` (${step.toolErrorCount} err)`
                              : ""}
                          </div>
                        )}
                      </div>
                    ))
                  ) : (
                    <p className="text-muted-foreground text-xs">
                      {t("drawer.noSteps")}
                    </p>
                  )}
                </div>
              </>
            )}
          </div>
        </SheetContent>
      </Sheet>
    </div>
  )
}
