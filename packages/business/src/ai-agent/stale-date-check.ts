export type FindStaleDatesInput = {
  text: string
  now?: Date
  timeZone?: string
}

export type StaleDateMatch = {
  raw: string
  isoDate: string
  daysOverdue: number
  excerpt: string
}

type DateParts = {
  year: number
  month: number
  day: number
}

type MatchedRange = {
  start: number
  end: number
  match: StaleDateMatch
}

const DEFAULT_TIME_ZONE = "Asia/Saigon"
const MS_PER_DAY = 86_400_000
const YEAR_ROLLOVER_THRESHOLD_DAYS = 180
const URL_PATTERN = /https?:\/\/\S+/gi
const FULL_YEAR_DATE_PATTERN =
  /(^|[^\p{L}\p{N}_/.])(\d{1,2})\/(\d{1,2})\/(\d{4})(?=$|[^\p{L}\p{N}_/]|\.(?!\d))/gu
const SHORT_YEAR_DATE_PATTERN =
  /(^|[^\p{L}\p{N}_/.])(\d{1,2})\/(\d{1,2})\/(\d{2})(?=$|[^\p{L}\p{N}_/]|\.(?!\d))/gu
const DAY_MONTH_DATE_PATTERN =
  /(^|[^\p{L}\p{N}_/.])(\d{1,2})\/(\d{1,2})(?=$|[^\p{L}\p{N}_/]|\.(?!\d))(?!\/\d)/gu
const POSITIVE_DATE_CONTEXT_PATTERN =
  /(?:^|[^\p{L}\p{N}_])(?:ngày|mốc|zoom|buổi|chia\s+sẻ|hạn|hẹn|lịch|sự\s+kiện|event|workshop|webinar|khai\s+giảng|kết\s+thúc|đến|từ|hết|trước|sau|deadline|vào|tối|sáng|chiều|thứ|lúc)[\s:.,-]*$/iu
const EXPLICIT_DAY_LABEL_PATTERN = /(?:^|[^\p{L}\p{N}_])ngày[\s:.,-]*$/iu
const NEGATIVE_DATE_CONTEXT_PATTERN =
  /(?:^|[^\p{L}\p{N}_])(?:tỷ\s+lệ|ratio|mã\s+đơn|đơn\s+hàng|số\s+đơn|mã|điểm|score|xếp\s+hạng|đánh\s+giá|phiên\s+bản|version|(?<!thời\s+)trang|page|số\s+lượng|qty)[\s:.,#-]*$/iu

function getLocalDateParts(date: Date, timeZone: string): DateParts {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  })
  const parts = formatter.formatToParts(date)
  const year = Number(parts.find((part) => part.type === "year")?.value)
  const month = Number(parts.find((part) => part.type === "month")?.value)
  const day = Number(parts.find((part) => part.type === "day")?.value)
  return { year, month, day }
}

function toUtcDayMs(parts: DateParts): number {
  return Date.UTC(parts.year, parts.month - 1, parts.day)
}

function isValidCalendarDate(parts: DateParts): boolean {
  if (parts.month < 1 || parts.month > 12 || parts.day < 1 || parts.day > 31) {
    return false
  }
  const candidate = new Date(toUtcDayMs(parts))
  return (
    candidate.getUTCFullYear() === parts.year &&
    candidate.getUTCMonth() === parts.month - 1 &&
    candidate.getUTCDate() === parts.day
  )
}

function formatIsoDate(parts: DateParts): string {
  const year = String(parts.year).padStart(4, "0")
  const month = String(parts.month).padStart(2, "0")
  const day = String(parts.day).padStart(2, "0")
  return `${year}-${month}-${day}`
}

function resolveNearestYear(
  day: number,
  month: number,
  today: DateParts,
  todayUtcMs: number,
): number {
  const currentCandidate: DateParts = { year: today.year, month, day }
  if (!isValidCalendarDate(currentCandidate)) {
    return today.year
  }
  const diffDays = Math.round(
    (toUtcDayMs(currentCandidate) - todayUtcMs) / MS_PER_DAY,
  )
  if (diffDays < -YEAR_ROLLOVER_THRESHOLD_DAYS) {
    return today.year + 1
  }
  if (diffDays > YEAR_ROLLOVER_THRESHOLD_DAYS) {
    return today.year - 1
  }
  return today.year
}

function hasOverlap(
  ranges: MatchedRange[],
  start: number,
  end: number,
): boolean {
  return ranges.some((range) => start < range.end && end > range.start)
}

function buildExcerpt(text: string, start: number, end: number): string {
  const from = Math.max(0, start - 20)
  const to = Math.min(text.length, end + 20)
  return text.slice(from, to).trim()
}

function maskUrls(text: string): string {
  return text.replace(URL_PATTERN, (url) => " ".repeat(url.length))
}

/**
 * Định dạng ngày theo múi giờ chỉ định dưới dạng `dd/MM/yyyy`.
 */
export function formatLocalDate(
  date: Date,
  timeZone = DEFAULT_TIME_ZONE,
): string {
  const parts = getLocalDateParts(date, timeZone)
  const day = String(parts.day).padStart(2, "0")
  const month = String(parts.month).padStart(2, "0")
  const year = String(parts.year).padStart(4, "0")
  return `${day}/${month}/${year}`
}

/**
 * Phát hiện tất định các mốc ngày đã quá hạn trong văn bản theo múi giờ
 * (mặc định `Asia/Saigon`), hỗ trợ `dd/MM/yyyy`, `dd/MM/yy` và `dd/MM`.
 */
export function findStaleDates(input: FindStaleDatesInput): StaleDateMatch[] {
  const { text } = input
  if (!text.trim()) {
    return []
  }

  const timeZone = input.timeZone ?? DEFAULT_TIME_ZONE
  const now = input.now ?? new Date()
  const today = getLocalDateParts(now, timeZone)
  const todayUtcMs = toUtcDayMs(today)
  const maskedText = maskUrls(text)
  const ranges: MatchedRange[] = []

  const tryRecord = (start: number, raw: string, parts: DateParts) => {
    const end = start + raw.length
    if (hasOverlap(ranges, start, end) || !isValidCalendarDate(parts)) {
      return
    }
    const candidateUtcMs = toUtcDayMs(parts)
    const daysOverdue = Math.round((todayUtcMs - candidateUtcMs) / MS_PER_DAY)
    if (daysOverdue <= 0) {
      return
    }
    ranges.push({
      start,
      end,
      match: {
        raw,
        isoDate: formatIsoDate(parts),
        daysOverdue,
        excerpt: buildExcerpt(text, start, end),
      },
    })
  }

  for (const hit of maskedText.matchAll(FULL_YEAR_DATE_PATTERN)) {
    const prefix = hit[1] ?? ""
    const dayStr = hit[2]
    const monthStr = hit[3]
    const yearStr = hit[4]
    if (!(dayStr && monthStr && yearStr)) {
      continue
    }
    const raw = `${dayStr}/${monthStr}/${yearStr}`
    const start = (hit.index ?? 0) + prefix.length
    tryRecord(start, raw, {
      day: Number.parseInt(dayStr, 10),
      month: Number.parseInt(monthStr, 10),
      year: Number.parseInt(yearStr, 10),
    })
  }

  for (const hit of maskedText.matchAll(SHORT_YEAR_DATE_PATTERN)) {
    const prefix = hit[1] ?? ""
    const dayStr = hit[2]
    const monthStr = hit[3]
    const yearStr = hit[4]
    if (!(dayStr && monthStr && yearStr)) {
      continue
    }
    const raw = `${dayStr}/${monthStr}/${yearStr}`
    const start = (hit.index ?? 0) + prefix.length
    tryRecord(start, raw, {
      day: Number.parseInt(dayStr, 10),
      month: Number.parseInt(monthStr, 10),
      year: 2000 + Number.parseInt(yearStr, 10),
    })
  }

  for (const hit of maskedText.matchAll(DAY_MONTH_DATE_PATTERN)) {
    const prefix = hit[1] ?? ""
    const dayStr = hit[2]
    const monthStr = hit[3]
    if (!(dayStr && monthStr)) {
      continue
    }
    const raw = `${dayStr}/${monthStr}`
    const start = (hit.index ?? 0) + prefix.length
    const end = start + raw.length
    if (hasOverlap(ranges, start, end)) {
      continue
    }
    const beforeShort = maskedText.slice(Math.max(0, start - 25), start)
    if (NEGATIVE_DATE_CONTEXT_PATTERN.test(beforeShort)) {
      continue
    }
    if (
      dayStr === "24" &&
      monthStr === "7" &&
      !EXPLICIT_DAY_LABEL_PATTERN.test(beforeShort)
    ) {
      continue
    }
    const isTwoDigitPair = dayStr.length === 2 && monthStr.length === 2
    const clauseSlice = maskedText.slice(Math.max(0, start - 40), start)
    const lastSeparator = Math.max(
      clauseSlice.lastIndexOf(","),
      clauseSlice.lastIndexOf(";"),
      clauseSlice.lastIndexOf("."),
      clauseSlice.lastIndexOf("\n"),
    )
    const beforeClause =
      lastSeparator >= 0 ? clauseSlice.slice(lastSeparator + 1) : clauseSlice
    if (!(isTwoDigitPair || POSITIVE_DATE_CONTEXT_PATTERN.test(beforeClause))) {
      continue
    }
    const day = Number.parseInt(dayStr, 10)
    const month = Number.parseInt(monthStr, 10)
    const year = resolveNearestYear(day, month, today, todayUtcMs)
    tryRecord(start, raw, { day, month, year })
  }

  return ranges.sort((a, b) => a.start - b.start).map((item) => item.match)
}
