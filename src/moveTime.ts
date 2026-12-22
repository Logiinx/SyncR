import { countsFromNow, postponeUntil, readPostpone } from './postponeTime'

// Where a calendar event lands when it's moved (its menu's Move list, EventMove.tsx; dragged to
// another day, eventDrag.ts; RemindersView.tsx).
// The box reads the same words as a reminder card's Postpone (postponeTime.ts), but counts from the
// event where that makes sense: "3 days", "1 week", "2h" = later than it is now, "18:30" = the same day
// at that time. Real days stay real days, from today: "tomorrow", "fri", "24/12", "in 3 days".
// An all-day event stays all-day: only a day can be typed.

interface Moved {
  start: number
  allDay: boolean
}

// Why the event can't go there
export type MoveProblem = 'unknown' | 'impossible' | 'same' | 'no-time'

const MINUTE_MS = 60 * 1000
const MAX_AHEAD_MS = 366 * 24 * 60 * MINUTE_MS

// Counted on the calendar: a day with a clock change is 23 or 25 hours long
export function daysAfter(time: number, days: number, minutes?: number) {
  const date = new Date(time)
  date.setDate(date.getDate() + days)
  if (minutes !== undefined) date.setHours(0, minutes, 0, 0)
  return date.getTime()
}

// The same time of day on another day (any time of that day)
export function onDay(time: number, day: number) {
  const from = new Date(time)
  return new Date(day).setHours(from.getHours(), from.getMinutes(), 0, 0)
}

// Not into the past (an all-day event: today is fine), nor over a year away
export function canMoveTo(start: number, event: Moved, now: number) {
  const over = event.allDay ? start < new Date(now).setHours(0, 0, 0, 0) : start <= now
  return !over && start - now <= MAX_AHEAD_MS
}

// The typed text → the event's new start, or why not
export function readMove(input: string, event: Moved, now: number): { start: number } | { problem: MoveProblem } {
  const rule = readPostpone(input)
  if (!rule) return { problem: 'unknown' }
  if (event.allDay && (rule.kind === 'in' || rule.kind === 'at' || rule.time !== undefined)) return { problem: 'no-time' }
  const fromEvent = !countsFromNow(input)
  let start: number | undefined
  if (rule.kind === 'in' && fromEvent) start = event.start + rule.minutes * MINUTE_MS
  else if (rule.kind === 'days' && fromEvent) start = daysAfter(event.start, rule.days, rule.time)
  else if (rule.kind === 'at') start = daysAfter(event.start, 0, rule.time)
  // All-day: read as if at 23:59, so that today isn't over yet
  else start = postponeUntil(rule, now, event.allDay ? new Date(now).setHours(23, 59, 0, 0) : event.start)
  if (start === undefined) return { problem: 'impossible' }
  start = event.allDay ? new Date(start).setHours(0, 0, 0, 0) : Math.round(start / MINUTE_MS) * MINUTE_MS // Google keeps whole minutes
  if (!canMoveTo(start, event, now)) return { problem: 'impossible' }
  return start === event.start ? { problem: 'same' } : { start }
}
