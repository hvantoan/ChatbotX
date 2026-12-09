import type { AiPauseScheduleDirection } from "@inboxos.io/database/partials"
import { validationException } from "../errors"
import {
  addWorkingLocalDays,
  type WorkingDateOverrides,
  type WorkingInterval,
  type WorkingLocalDate,
  workingLocalDateAt,
  workingOpenRangesOnDate,
  workingWallMinuteToInstant,
} from "../working-hours/duration"

/**
 * How far ahead the resolver looks for the other side of a schedule window.
 * Bounds the walk for a schedule that never opens (an empty schedule, or one
 * whose only intervals are date overrides far in the future): past it the pause
 * simply has no automatic end (`resumeAt: null`) instead of scanning forever.
 */
export const AI_PAUSE_SCHEDULE_SCAN_DAYS = 14

const MINUTES_PER_DAY = 1440

/** One schedule decision: whether it pauses now and when that lifts. */
export type AiPauseScheduleDecision = {
  pausing: boolean
  /** `null` when nothing later in the scan window lifts the pause. */
  resumeAt: Date | null
}

export type AiPauseScheduleInput = {
  at: Date
  intervals: readonly WorkingInterval[]
  timezone: string
  dateOverrides?: WorkingDateOverrides
  direction: AiPauseScheduleDirection
}

type RealTimeOpenRange = { startMs: number; endMs: number }

/**
 * One local date's wall-clock ranges as real-time intervals. The conversion is
 * the working-hours DST policy (an ambiguous endpoint is its first occurrence,
 * a nonexistent one the transition instant); a range entirely inside a spring
 * gap collapses to zero length and never opens.
 */
const realTimeOpenRangesOnDate = (props: {
  date: WorkingLocalDate
  intervals: readonly WorkingInterval[]
  timezone: string
  dateOverrides?: WorkingDateOverrides
}): RealTimeOpenRange[] => {
  const { date, intervals, timezone, dateOverrides } = props
  const nextDate = addWorkingLocalDays(date, 1)
  return workingOpenRangesOnDate({ date, intervals, dateOverrides })
    .map((range) => ({
      startMs: workingWallMinuteToInstant(date, range.startMinute, timezone),
      endMs:
        range.endMinute >= MINUTES_PER_DAY
          ? workingWallMinuteToInstant(nextDate, 0, timezone)
          : workingWallMinuteToInstant(date, range.endMinute, timezone),
    }))
    .filter((range) => range.endMs > range.startMs)
    .sort((a, b) => a.startMs - b.startMs)
}

const contains = (range: RealTimeOpenRange, instantMs: number): boolean =>
  range.startMs <= instantMs && instantMs < range.endMs

/** Whether the real-time open intervals cover `at`. */
const isOpenAt = (input: AiPauseScheduleInput): boolean => {
  const atMs = input.at.getTime()
  return realTimeOpenRangesOnDate({
    date: workingLocalDateAt(input.at, input.timezone),
    intervals: input.intervals,
    timezone: input.timezone,
    dateOverrides: input.dateOverrides,
  }).some((range) => contains(range, atMs))
}

/**
 * The first instant strictly after `at` at which the schedule is open
 * (`want === "open"`) or the end of the contiguous open span `at` sits in
 * (`want === "closed"`), walking local dates so the answer respects date
 * overrides and DST. Touching ranges merge: 09:00–12:00 plus 12:00–17:00 is
 * one open span, including across local midnight. `null` when the scan window
 * holds no such instant (or the open span continues past it).
 *
 * Pure. Exported for the tests; the resolver is the only caller.
 */
export function findScheduleBoundary(props: {
  at: Date
  intervals: readonly WorkingInterval[]
  timezone: string
  dateOverrides?: WorkingDateOverrides
  want: "open" | "closed"
  maxDays?: number
}): Date | null {
  const {
    at,
    intervals,
    timezone,
    dateOverrides,
    want,
    maxDays = AI_PAUSE_SCHEDULE_SCAN_DAYS,
  } = props
  if (want === "open" && intervals.length === 0 && !dateOverrides?.size) {
    return null
  }
  const atMs = at.getTime()
  let date = workingLocalDateAt(at, timezone)
  let activeEndMs: number | null = null
  for (let walked = 0; walked <= maxDays; walked++) {
    const nextDate = addWorkingLocalDays(date, 1)
    const dayEndMs = workingWallMinuteToInstant(nextDate, 0, timezone)
    for (const range of realTimeOpenRangesOnDate({
      date,
      intervals,
      timezone,
      dateOverrides,
    })) {
      if (want === "open") {
        if (range.startMs > atMs) {
          return new Date(range.startMs)
        }
        continue
      }

      if (activeEndMs !== null) {
        // Overlapping or touching ranges are one continuous open span.
        if (range.startMs <= activeEndMs) {
          activeEndMs = Math.max(activeEndMs, range.endMs)
          continue
        }
        return new Date(activeEndMs)
      }

      if (contains(range, atMs)) {
        activeEndMs = range.endMs
        continue
      }
      if (range.startMs > atMs) {
        return null
      }
    }

    // Nothing later this local date can touch an end before midnight. An end
    // exactly at midnight can still continue into the next date's first range.
    if (activeEndMs !== null && activeEndMs < dayEndMs) {
      return new Date(activeEndMs)
    }
    date = nextDate
  }
  return null
}

/**
 * What a working-hours schedule says about the AI right now.
 *
 * `pause_during_hours` pauses inside the open windows and lifts at the end of
 * the window `at` is in; outside them the schedule is not a pause source at all
 * (it never forces the AI to run). `pause_outside_hours` is the mirror image:
 * it pauses outside the windows and lifts at the next open instant, and inside
 * them it is not a pause source.
 */
export function evaluateAiPauseSchedule(
  input: AiPauseScheduleInput,
): AiPauseScheduleDecision {
  const { at, intervals, timezone, dateOverrides, direction } = input
  const openNow = isOpenAt(input)
  const pausing = direction === "pause_during_hours" ? openNow : !openNow
  if (!pausing) {
    return { pausing: false, resumeAt: null }
  }
  return {
    pausing: true,
    resumeAt: findScheduleBoundary({
      at,
      intervals,
      timezone,
      dateOverrides,
      want: direction === "pause_during_hours" ? "closed" : "open",
    }),
  }
}

/**
 * "Pause until end of day": 23:59:59 on `at`'s local date in `timezone` (the
 * workspace timezone the resolver evaluates schedules in). Deliberately not
 * 24:00: a pause must end on the day the human chose, so it never blends into
 * the next day's schedule window.
 */
export function endOfLocalDay(at: Date, timezone: string): Date {
  const date = workingLocalDateAt(at, timezone)
  const endOfDayMs = workingWallMinuteToInstant(
    date,
    MINUTES_PER_DAY - 1,
    timezone,
  )
  return new Date(endOfDayMs + 59_000)
}

/**
 * Rejects a schedule the AI pause cannot interpret: an interval whose end is at
 * or before its start (an overnight shift). Working hours themselves forbid
 * that shape (`workingHoursIntervalSchema`), so this guard exists for the AI
 * pause write path — a shift crossing midnight would make "inside open hours"
 * and "the end of the current window" ambiguous, and it is out of scope until
 * someone specifies it.
 */
export function assertSingleDayIntervals(
  intervals: readonly { startMinute: number; endMinute: number }[],
): void {
  const overnight = intervals.find(
    (interval) => interval.endMinute <= interval.startMinute,
  )
  if (overnight) {
    throw validationException(
      "workingHoursId",
      "Overnight working hours (end at or before start) are not supported: the schedule must open and close inside one day",
      {
        startMinute: overnight.startMinute,
        endMinute: overnight.endMinute,
      },
    )
  }
}
