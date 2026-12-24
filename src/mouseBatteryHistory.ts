import { read, write } from './localState'
import { scale } from './hardwareHistory'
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
  unseen?: boolean // nothing read for BREAK before it (PC off): it may have charged on, or been unplugged long ago
  late?: boolean // that reading came over 3 h after unplugging (PC off, mouse asleep): jump unknown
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
const BREAK = 30 * 60 * 1000 // nothing read for longer: PC off, mouse asleep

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
    if (reading.at - previous.at > BREAK) cycle.unseen = true
    return [...cycles, cycle].slice(-MAX_CYCLES)
  }
  if (!open || open.done) return cycles // no unplug seen yet (first days): no cycle
  const next = { ...open, end: reading.at, endPercent: reading.percent }
  const since = reading.at - open.unplugged
  if (!open.settled && since >= HOUR) {
    // An hour later, the drain counts from here. Past 3 h, the mouse slept or the PC was off: the
    // jump would include that drain, so it stays unknown.
    Object.assign(next, { settled: true, start: reading.at, startPercent: reading.percent })
    if (since > 3 * HOUR) next.late = true
  }
  return [...cycles.slice(0, -1), next]
}

// Whether the last percent on the charger is known. Not when it charged on with the PC off: it then
// comes back higher than last read (cycles saved before the mark only show it that way).
const endSeen = (cycle: Cycle) => !cycle.unseen && cycle.startPercent <= cycle.lastCharging

// How much higher the percent read on the charger than after unplugging (never under 0: the
// charger only pushes it up). null: not settled yet, or unknown (its end not seen; late; before
// v2.3.6 a late one kept the unplug reading as start).
export function jump(cycle: Cycle): number | null {
  if (!endSeen(cycle) || !cycle.settled || cycle.late || cycle.start === cycle.unplugged) return null
  return cycle.lastCharging - cycle.startPercent
}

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

// Days left at the current drain (null: not known yet, or charging). In the hour after unplugging,
// from the corrected percent (the reading is still sliding down).
export function daysLeft(history: History): number | null {
  const last = history.readings[history.readings.length - 1]
  const rate = drainRate(history)
  if (!last || !rate) return null
  return (correctedNow(history, last) ?? last.percent) / rate
}

// The percent expected at that time (ms) at the current drain (null: not known, or charging)
export function percentAt(history: History, at: number): number | null {
  const last = history.readings[history.readings.length - 1]
  const rate = drainRate(history)
  if (!last || !rate) return null
  return (correctedNow(history, last) ?? last.percent) - (rate * (at - last.at)) / DAY
}

// The jump expected at the next unplug: the last 3 known averaged (null: fewer than 2 known)
function expectedJump(history: History): number | null {
  const jumps = history.cycles.map(jump).filter((n): n is number => n != null).slice(-3)
  return jumps.length < 2 ? null : average(jumps)
}

// The charges in the readings: [first, last] index of each run of charging readings
function charges(readings: Reading[]): [number, number][] {
  const list: [number, number][] = []
  readings.forEach((reading, index) => {
    if (!reading.charging) return
    const open = list[list.length - 1]
    if (open && open[1] === index - 1) open[1] = index
    else list.push([index, index])
  })
  return list
}

// How much the reading rose when this charge began (the reading before it, up to 3 h older; null:
// none, or it fell)
function plugJump(readings: Reading[], first: number): number | null {
  const before = readings[first - 1]
  if (!before || before.charging || readings[first].at - before.at > 3 * HOUR) return null
  const rise = readings[first].percent - before.percent
  return rise >= 0 ? rise : null
}

// How high a charging reading reads: this charge's plug-in jump at the start, sliding to the
// unplug jump as it nears 100 (the charger pushes less near full); either alone when the other isn't known
function chargeOffset(plug: number | null, unplug: number | null, first: number, percent: number): number | null {
  if (plug == null || unplug == null) return plug ?? unplug
  const progress = first >= 100 ? 1 : Math.min(1, Math.max(0, (percent - first) / (100 - first)))
  return plug + (unplug - plug) * progress
}

// The jump a cycle had (or is expected to have, while it settles), with the charge before it
function cycleJump(cycle: Cycle, expected: number | null, plug: number | null) {
  return jump(cycle) ?? expected ?? plug
}

// The latest reading corrected for the charger (null: no correction, show it as read): while
// charging, minus the charger's push; in the hour after unplugging, no higher than the
// percent the jump will leave
export function correctedNow(history: History, reading: Pick<Reading, 'percent' | 'charging'>): number | null {
  const readings = history.readings
  const expected = expectedJump(history)
  const all = charges(readings)
  const lastCharge = all[all.length - 1]
  const plug = lastCharge ? plugJump(readings, lastCharge[0]) : null
  if (reading.charging) {
    // This charge is the last run of readings when it's still going (else the reading is newer)
    const own = lastCharge && lastCharge[1] === readings.length - 1 ? lastCharge : null
    const offset = chargeOffset(own ? plug : null, expected, own ? readings[own[0]].percent : reading.percent, reading.percent)
    const corrected = offset == null ? reading.percent : Math.max(0, Math.round(reading.percent - offset))
    return corrected === reading.percent ? null : corrected
  }
  const open = history.cycles[history.cycles.length - 1]
  if (!open || open.done || open.settled || !endSeen(open)) return null
  const offset = cycleJump(open, expected, plug)
  if (offset == null) return null
  const cap = Math.max(0, Math.round(open.lastCharging - offset))
  return reading.percent > cap ? cap : null
}

// The readings as the graph draws them: charging ones minus the charger's push, the ones in the
// hour after unplugging no higher than where the jump left the percent
export function shownReadings(history: History): Reading[] {
  const readings = history.readings
  const expected = expectedJump(history)
  const shown = readings.map((r) => ({ ...r }))
  const cycleAt = new Map(history.cycles.map((c) => [c.unplugged, c]))
  const plugBefore = new Map<number, number | null>() // cycle's unplug time → its charge's plug-in jump
  for (const [first, last] of charges(readings)) {
    const plug = plugJump(readings, first)
    const after = readings[last + 1]
    const cycle = after && cycleAt.get(after.at)
    if (after) plugBefore.set(after.at, plug)
    const unplug = cycle ? (jump(cycle) ?? expected) : expected
    for (let i = first; i <= last; i++) {
      const offset = chargeOffset(plug, unplug, readings[first].percent, readings[i].percent)
      if (offset != null) shown[i].percent = Math.max(0, readings[i].percent - offset)
    }
  }
  for (const cycle of history.cycles) {
    if (!readings.length || cycle.end < readings[0].at || !endSeen(cycle)) continue // older than the readings kept, or nothing to go by
    const offset = cycleJump(cycle, expected, plugBefore.get(cycle.unplugged) ?? null)
    if (offset == null) continue
    const cap = Math.max(0, cycle.lastCharging - offset)
    shown.forEach((r) => {
      if (r.at >= cycle.unplugged && (!cycle.settled || r.at < cycle.start)) r.percent = Math.min(r.percent, cap)
    })
  }
  return shown
}

// What the graph shows of the readings (shown: as shownReadings gives them) since that time (ms):
// the unbroken stretches of the line, and when it was charging. A stretch ends where nothing was
// read for BREAK (PC off, mouse asleep). A line already running then starts at the edge, at the
// percent it had there.
export function graphParts(shown: Reading[], from: number, now: number): { stretches: Reading[][]; charging: [number, number][] } {
  const first = shown.findIndex((r) => r.at >= from)
  if (first < 0) return { stretches: [], charging: [] }
  const readings = shown.slice(first)
  const before = shown[first - 1]
  const stretches: Reading[][] = []
  if (before) {
    const after = readings[0]
    const percent = before.percent + ((after.percent - before.percent) * (from - before.at)) / (after.at - before.at)
    stretches.push([{ ...before, at: from, percent }])
  }
  const charging: [number, number][] = []
  const all = before ? [before, ...readings] : readings
  all.forEach((reading, index) => {
    const previous = all[index - 1]
    if (reading !== before) {
      if (!previous || reading.at - previous.at > BREAK) stretches.push([])
      stretches[stretches.length - 1].push(reading)
    }
    if (!reading.charging) return
    const next = all[index + 1]
    const end = next && next.at - reading.at <= BREAK ? next.at : Math.min(now, reading.at + BREAK)
    if (end <= from) return
    const open = charging[charging.length - 1]
    if (open && open[1] === reading.at) open[1] = end
    else charging.push([Math.max(from, reading.at), end])
  })
  return { stretches, charging }
}

// The graph's horizontal lines around these percents, zoomed in: every 5, 10 or 25 %, at least two
// spaces (one point lost isn't a cliff), never under 0 or over 100
export function percentScale(percents: number[]) {
  if (!percents.length) return { low: 0, high: 100, step: 25 }
  let { low, high, step } = scale(percents.map((n) => Math.max(0, Math.min(100, n))), [5, 10, 25], false)
  if (high - low === step) {
    if (low >= step) low -= step
    else high += step
  }
  if (high > 100) [low, high] = [low - step, high - step]
  return { low, high, step }
}

// While charging: when it should be full (ms; 0: probably full now; null: no past charge to tell).
// From the last 3 charges that got full (the number stopped rising for 20 min, or reached 100):
// their top number and how fast they rose to it.
export function fullAt(history: History, reading: Pick<Reading, 'percent' | 'at'>): number | null {
  const readings = history.readings
  const done = charges(readings)
    .filter(([, last]) => last < readings.length - 1) // unplugged since
    .map(([first, last]) => {
      const run = readings.slice(first, last + 1)
      if (run.some((r, i) => i > 0 && r.at - run[i - 1].at > 30 * 60 * 1000)) return null // PC off meanwhile
      const top = Math.max(...run.map((r) => r.percent))
      const reached = run.find((r) => r.percent === top)!
      const rise = top - run[0].percent
      if (rise < 10 || (top < 100 && run[run.length - 1].at - reached.at < 20 * 60 * 1000)) return null
      return { top, speed: rise / (reached.at - run[0].at) }
    })
    .filter((c): c is { top: number; speed: number } => c != null)
    .slice(-3)
  if (!done.length) return null
  const top = average(done.map((c) => c.top))!
  const speed = average(done.map((c) => c.speed))!
  return reading.percent >= top ? 0 : reading.at + (top - reading.percent) / speed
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
