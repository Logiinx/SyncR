import { read, write } from './localState'
import type { MouseBatteryStatus } from './mouseBattery'

// The mouse battery's history (PC, this device only, never synced), for the pop-up over the strip:
// the readings of the last 30 days, and one line per charge cycle, kept for good. The main window
// adds each check (mouseBattery.ts); the pop-up reads it from localStorage.
// The mouse turns its voltage into a percent, and the charger pushes the voltage up: plugged in, it
// reads 10–15 points high, and it slides back down for a while after unplugging. So a cycle's
// "jump" is measured from the last charging reading to the first one an hour after unplugging, and
// the drain per day starts from there.

export interface Reading {
  at: number // ms
  percent: number
  charging: boolean
  mv: number
}

export interface Cycle {
  unplugged: number // first reading without the charger (ms)
  lastCharging: number // the percent just before, still on the charger
  start: number // where the drain counts from: an hour after unplugging, while that reading isn't there the first one
  startPercent: number
  settled: boolean // start is the reading an hour after unplugging
  end: number // its latest reading (ms)
  endPercent: number
  done: boolean // plugged in again
}

export interface History {
  readings: Reading[]
  cycles: Cycle[] // oldest first
}

export const HISTORY_KEY = 'syncr.mouseBattery.history'
const DAY = 24 * 3600 * 1000
const HOUR = 3600 * 1000
const KEEP = 30 * DAY
const EVERY = 10 * 60 * 1000 // a reading with nothing new is saved at most this often
const MAX_CYCLES = 500

export const loadHistory = () => read<History>(HISTORY_KEY, { readings: [], cycles: [] })

// A check from Rust: saved when the mouse answered with something new
export function recordStatus(status: MouseBatteryStatus) {
  const { last, answering } = status
  if (!answering || !last) return
  const history = loadHistory()
  const next = addReading(history, { at: last.at, percent: last.percent, charging: last.charging, mv: last.millivolts })
  if (next !== history) write(HISTORY_KEY, next)
}

// Pure: the history with this reading in it (the same object when there's nothing to save)
export function addReading(history: History, reading: Reading): History {
  const readings = history.readings
  const previous = readings[readings.length - 1]
  if (previous && reading.at <= previous.at) return history // the same check again
  const changed = !previous || previous.percent !== reading.percent || previous.charging !== reading.charging
  if (!changed && reading.at - previous.at < EVERY) return history
  return {
    readings: [...readings, reading].filter((r) => r.at > reading.at - KEEP),
    cycles: updateCycles(history.cycles, previous, reading),
  }
}

function updateCycles(cycles: Cycle[], previous: Reading | undefined, reading: Reading): Cycle[] {
  const open = cycles[cycles.length - 1]
  if (reading.charging) {
    // Plugged in: the running cycle ends at its last reading
    return open && !open.done ? [...cycles.slice(0, -1), { ...open, done: true }] : cycles
  }
  if (previous?.charging) {
    // Unplugged (seen happening): a new cycle
    const cycle: Cycle = {
      unplugged: reading.at,
      lastCharging: previous.percent,
      start: reading.at,
      startPercent: reading.percent,
      settled: false,
      end: reading.at,
      endPercent: reading.percent,
      done: false,
    }
    return [...cycles, cycle].slice(-MAX_CYCLES)
  }
  if (!open || open.done) return cycles // no unplug seen yet (first days): no cycle
  const next = { ...open, end: reading.at, endPercent: reading.percent }
  const since = reading.at - open.unplugged
  if (!open.settled && since >= HOUR) {
    next.settled = true
    // An hour later (up to 3 h: past that, the mouse slept and it would count drain as jump)
    if (since <= 3 * HOUR) Object.assign(next, { start: reading.at, startPercent: reading.percent })
  }
  return [...cycles.slice(0, -1), next]
}

// How much higher the percent read on the charger than after unplugging (positive: it read high)
export const jump = (cycle: Cycle) => cycle.lastCharging - cycle.startPercent

// Percent per day lost over a cycle (null: too short to say: under 6 h or under 2 points)
export function perDay(cycle: Cycle): number | null {
  const time = cycle.end - cycle.start
  const drop = cycle.startPercent - cycle.endPercent
  if (time < 6 * HOUR || drop < 2) return null
  return (drop / time) * DAY
}

// The current drain per day: the running cycle's, before it says enough the last 3 cycles' average
export function drainRate(history: History): number | null {
  const last = history.readings[history.readings.length - 1]
  if (!last || last.charging) return null
  const open = history.cycles[history.cycles.length - 1]
  const own = open && !open.done ? perDay(open) : null
  if (own != null) return own
  return average(
    history.cycles
      .filter((c) => c.done)
      .map(perDay)
      .filter((n): n is number => n != null)
      .slice(-3),
  )
}

// Days left at the current drain (null: not known yet, or charging)
export function daysLeft(history: History): number | null {
  const last = history.readings[history.readings.length - 1]
  const rate = drainRate(history)
  if (!last || !rate) return null
  return last.percent / rate
}

// While charging: the reading minus the average jump of the last 3 unplugs (null: fewer than 2 known)
export function correctedPercent(history: History, reading: number): number | null {
  const jumps = history.cycles.filter((c) => c.settled).map(jump).slice(-3)
  if (jumps.length < 2) return null
  return Math.max(0, Math.round(reading - (average(jumps) ?? 0)))
}

// When the mouse was last unplugged (null: not seen yet)
export function lastCharged(history: History): number | null {
  return history.cycles[history.cycles.length - 1]?.unplugged ?? null
}

function average(numbers: number[]): number | null {
  return numbers.length ? numbers.reduce((a, b) => a + b, 0) / numbers.length : null
}

// While charging: when this charge began (its first charging reading; null when not charging)
export function chargingSince(history: History): number | null {
  const readings = history.readings
  if (!readings[readings.length - 1]?.charging) return null
  let index = readings.length - 1
  while (index > 0 && readings[index - 1].charging) index--
  return readings[index].at
}

// A cycle that drained much faster than usual (1.5 × the middle value of the others, from 3 known
// others on), shown in orange in the pop-up's Charges
export function drainedFast(cycle: Cycle, cycles: Cycle[]): boolean {
  const own = perDay(cycle)
  const others = cycles
    .filter((c) => c !== cycle)
    .map(perDay)
    .filter((n): n is number => n != null)
    .sort((a, b) => a - b)
  if (own == null || others.length < 3) return false
  const middle = others.length % 2 ? others[(others.length - 1) / 2] : (others[others.length / 2 - 1] + others[others.length / 2]) / 2
  return own > middle * 1.5
}
