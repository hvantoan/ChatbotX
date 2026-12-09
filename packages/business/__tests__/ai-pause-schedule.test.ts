import type { AiPauseScheduleDirection } from "@inboxos.io/database/partials"
import { describe, expect, test } from "vitest"
import {
  assertSingleDayIntervals,
  endOfLocalDay,
  evaluateAiPauseSchedule,
  findScheduleBoundary,
} from "../src/ai-pause/schedule"
import type {
  WorkingDateOverrides,
  WorkingInterval,
} from "../src/working-hours/duration"

const OVERNIGHT_INTERVALS = /Overnight working hours/

// 2026-10-05 is a Monday; the schedule below is open 09:00–17:00 UTC that day.
const MONDAY_9_TO_5: WorkingInterval[] = [
  { weekday: 1, startMinute: 9 * 60, endMinute: 17 * 60 },
]

const evaluate = (
  at: string,
  direction: AiPauseScheduleDirection,
  options: {
    intervals?: readonly WorkingInterval[]
    timezone?: string
    dateOverrides?: WorkingDateOverrides
  } = {},
) =>
  evaluateAiPauseSchedule({
    at: new Date(at),
    intervals: options.intervals ?? MONDAY_9_TO_5,
    timezone: options.timezone ?? "UTC",
    dateOverrides: options.dateOverrides,
    direction,
  })

describe("evaluateAiPauseSchedule — pause_during_hours", () => {
  test("pauses at the exact opening minute and lifts at the exact closing minute", () => {
    expect(evaluate("2026-10-05T09:00:00Z", "pause_during_hours")).toEqual({
      pausing: true,
      resumeAt: new Date("2026-10-05T17:00:00Z"),
    })
  })

  test("is not a pause source before the window opens", () => {
    expect(evaluate("2026-10-05T08:59:00Z", "pause_during_hours")).toEqual({
      pausing: false,
      resumeAt: null,
    })
  })

  test("the closing minute is outside (end-exclusive), so the schedule does not pause", () => {
    expect(evaluate("2026-10-05T17:00:00Z", "pause_during_hours")).toEqual({
      pausing: false,
      resumeAt: null,
    })
  })

  test("a closed day is not a pause source", () => {
    expect(evaluate("2026-10-06T12:00:00Z", "pause_during_hours")).toEqual({
      pausing: false,
      resumeAt: null,
    })
  })
})

describe("evaluateAiPauseSchedule — pause_outside_hours", () => {
  test("inside open hours it is not a pause source and never forces the AI to run", () => {
    expect(evaluate("2026-10-05T09:00:00Z", "pause_outside_hours")).toEqual({
      pausing: false,
      resumeAt: null,
    })
  })

  test("pauses before opening and lifts at the next open instant", () => {
    expect(evaluate("2026-10-05T08:59:00Z", "pause_outside_hours")).toEqual({
      pausing: true,
      resumeAt: new Date("2026-10-05T09:00:00Z"),
    })
  })

  test("after closing it lifts on the next open day", () => {
    expect(evaluate("2026-10-05T17:00:00Z", "pause_outside_hours")).toEqual({
      pausing: true,
      resumeAt: new Date("2026-10-12T09:00:00Z"),
    })
  })
})

describe("evaluateAiPauseSchedule — date overrides and timezone", () => {
  test("a date override closing the day makes it a closed day", () => {
    const closedMonday: WorkingDateOverrides = new Map([["2026-10-05", []]])
    expect(
      evaluate("2026-10-05T09:30:00Z", "pause_during_hours", {
        dateOverrides: closedMonday,
      }),
    ).toEqual({ pausing: false, resumeAt: null })
    expect(
      evaluate("2026-10-05T09:30:00Z", "pause_outside_hours", {
        dateOverrides: closedMonday,
      }),
    ).toEqual({
      pausing: true,
      resumeAt: new Date("2026-10-12T09:00:00Z"),
    })
  })

  test("a date override opens a day the weekly intervals close", () => {
    const openTuesday: WorkingDateOverrides = new Map([
      ["2026-10-06", [{ startMinute: 10 * 60, endMinute: 12 * 60 }]],
    ])
    expect(
      evaluate("2026-10-06T10:30:00Z", "pause_during_hours", {
        dateOverrides: openTuesday,
      }),
    ).toEqual({
      pausing: true,
      resumeAt: new Date("2026-10-06T12:00:00Z"),
    })
  })

  test("windows are evaluated in the given timezone, not UTC", () => {
    // 09:00–17:00 in Asia/Ho_Chi_Minh (UTC+7) = 02:00–10:00 UTC.
    expect(
      evaluate("2026-10-05T02:30:00Z", "pause_during_hours", {
        timezone: "Asia/Ho_Chi_Minh",
      }),
    ).toEqual({
      pausing: true,
      resumeAt: new Date("2026-10-05T10:00:00Z"),
    })
    expect(
      evaluate("2026-10-05T10:30:00Z", "pause_during_hours", {
        timezone: "Asia/Ho_Chi_Minh",
      }),
    ).toEqual({ pausing: false, resumeAt: null })
  })
})

describe("evaluateAiPauseSchedule — contiguous and DST-aware windows", () => {
  test("touching shifts are one open span, so the join is not a resume time", () => {
    const touching: WorkingInterval[] = [
      { weekday: 1, startMinute: 9 * 60, endMinute: 12 * 60 },
      { weekday: 1, startMinute: 12 * 60, endMinute: 17 * 60 },
    ]

    expect(
      evaluate("2026-10-05T10:00:00Z", "pause_during_hours", {
        intervals: touching,
      }),
    ).toEqual({
      pausing: true,
      resumeAt: new Date("2026-10-05T17:00:00Z"),
    })
    expect(
      evaluate("2026-10-05T12:00:00Z", "pause_during_hours", {
        intervals: touching,
      }),
    ).toEqual({
      pausing: true,
      resumeAt: new Date("2026-10-05T17:00:00Z"),
    })
  })

  test("touching date-override ranges merge the same way", () => {
    const override: WorkingDateOverrides = new Map([
      [
        "2026-10-05",
        [
          { startMinute: 9 * 60, endMinute: 12 * 60 },
          { startMinute: 12 * 60, endMinute: 17 * 60 },
        ],
      ],
    ])

    expect(
      evaluate("2026-10-05T10:00:00Z", "pause_during_hours", {
        intervals: [],
        dateOverrides: override,
      }),
    ).toEqual({
      pausing: true,
      resumeAt: new Date("2026-10-05T17:00:00Z"),
    })
  })

  test("a window ending at midnight continues into a next-day range starting at midnight", () => {
    const overnightEdges: WorkingInterval[] = [
      { weekday: 1, startMinute: 18 * 60, endMinute: 24 * 60 },
      { weekday: 2, startMinute: 0, endMinute: 6 * 60 },
    ]

    expect(
      evaluate("2026-10-05T20:00:00Z", "pause_during_hours", {
        intervals: overnightEdges,
      }),
    ).toEqual({
      pausing: true,
      resumeAt: new Date("2026-10-06T06:00:00Z"),
    })
  })

  test("an ambiguous fall-back wall time opens only at its first occurrence", () => {
    const ambiguous: WorkingInterval[] = [
      { weekday: 0, startMinute: 60, endMinute: 90 },
    ]

    expect(
      evaluate("2026-11-01T05:15:00Z", "pause_during_hours", {
        intervals: ambiguous,
        timezone: "America/New_York",
      }),
    ).toEqual({
      pausing: true,
      resumeAt: new Date("2026-11-01T05:30:00Z"),
    })
    // The second 01:15 (06:15Z) is outside the real-time interval: the
    // documented policy chooses the first occurrence of an ambiguous endpoint.
    expect(
      evaluate("2026-11-01T06:15:00Z", "pause_during_hours", {
        intervals: ambiguous,
        timezone: "America/New_York",
      }),
    ).toEqual({ pausing: false, resumeAt: null })
  })

  test("a range entirely inside a spring-forward gap never opens", () => {
    const gap: WorkingInterval[] = [
      { weekday: 0, startMinute: 2 * 60, endMinute: 3 * 60 },
    ]

    expect(
      evaluate("2026-03-08T07:00:00Z", "pause_during_hours", {
        intervals: gap,
        timezone: "America/New_York",
      }),
    ).toEqual({ pausing: false, resumeAt: null })
    // The zero-length occurrence is skipped; the next real opening is the
    // following Sunday at 02:00 EDT (06:00Z).
    expect(
      evaluate("2026-03-08T07:00:00Z", "pause_outside_hours", {
        intervals: gap,
        timezone: "America/New_York",
      }),
    ).toEqual({
      pausing: true,
      resumeAt: new Date("2026-03-15T06:00:00Z"),
    })
  })
})

describe("evaluateAiPauseSchedule — degenerate schedules", () => {
  test("a schedule with no intervals never pauses during hours", () => {
    expect(
      evaluate("2026-10-05T09:00:00Z", "pause_during_hours", {
        intervals: [],
      }),
    ).toEqual({ pausing: false, resumeAt: null })
  })

  test("a schedule with no open instant ever pauses outside hours with no end", () => {
    expect(
      evaluate("2026-10-05T09:00:00Z", "pause_outside_hours", {
        intervals: [],
      }),
    ).toEqual({ pausing: true, resumeAt: null })
  })
})

describe("findScheduleBoundary", () => {
  test("returns null when no boundary exists in the scan window", () => {
    expect(
      findScheduleBoundary({
        at: new Date("2026-10-05T09:00:00Z"),
        intervals: [],
        timezone: "UTC",
        want: "open",
      }),
    ).toBeNull()
  })

  test("the scan window is bounded, so a far-future override is not chased forever", () => {
    const farOverride: WorkingDateOverrides = new Map([
      ["2026-12-07", [{ startMinute: 0, endMinute: 60 }]],
    ])
    expect(
      findScheduleBoundary({
        at: new Date("2026-10-05T09:00:00Z"),
        intervals: [],
        timezone: "UTC",
        dateOverrides: farOverride,
        want: "open",
      }),
    ).toBeNull()
  })
})

describe("endOfLocalDay", () => {
  test("is 23:59:59 in the given timezone", () => {
    expect(
      endOfLocalDay(new Date("2026-10-05T09:00:00Z"), "UTC").toISOString(),
    ).toBe("2026-10-05T23:59:59.000Z")
    expect(
      endOfLocalDay(
        new Date("2026-10-05T09:00:00Z"),
        "Asia/Ho_Chi_Minh",
      ).toISOString(),
    ).toBe("2026-10-05T16:59:59.000Z")
  })
})

describe("assertSingleDayIntervals", () => {
  test("accepts a same-day range, including one ending at midnight", () => {
    expect(() =>
      assertSingleDayIntervals([
        { startMinute: 0, endMinute: 1440 },
        { startMinute: 540, endMinute: 1020 },
      ]),
    ).not.toThrow()
  })

  test("rejects an overnight shift with a validation error", () => {
    expect(() =>
      assertSingleDayIntervals([{ startMinute: 22 * 60, endMinute: 6 * 60 }]),
    ).toThrowError(OVERNIGHT_INTERVALS)
    expect(() =>
      assertSingleDayIntervals([{ startMinute: 540, endMinute: 540 }]),
    ).toThrowError(OVERNIGHT_INTERVALS)
  })
})
