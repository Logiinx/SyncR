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
// Charged with the PC off (or on another plug), no charging reading is ever seen: the percent coming
// back higher tells it (chargedUnseen).

export interface Reading {
  at: number // ms
  percent: number
  charging: boolean
  mv: number
}

export interface Cycle {
  unplugged: number // first reading without the charger (ms)
  lastCharging: number // the percent just before, still on the charger (the whole charge unseen: the first one after)
  start: number // where the drain counts from: an hour after unplugging, while that reading isn't there the first one
  startPercent: number
  settled: boolean // start is the reading an hour after unplugging
  unseen?: boolean // nothing read for BREAK before it (PC off), or the whole charge unseen: it may have charged on, or been unplugged long ago
  late?: boolean // that reading came over 3 h after unplugging (PC off, mouse asleep): jump unknown
  end: number // its latest reading (ms)
  endPercent: number
  done: boolean // plugged in again
  used?: number // hours the mouse was awake since unplugging (missing: older than the readings kept)
  curve?: CurvePoint[] // how it went down, one point per half hour of use (kept on the last KEEP_CURVES)
}

export type CurvePoint = [mv: number, percent: number]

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
const CURVE_STEP = 0.5 // hours of use between two points of a curve
const KEEP_CURVES = 10 // saved
const USE_CURVES = 5 // the latest that go low enough, for the time left
const FULL = 90 // a curve counts from this percent or more
const HIGHEST_LOW = 50 // the highest low level Settings offers (LOW_LEVELS)
const NEAR_LOW = 15 // down to this close to the low level: the rest is a straight line
const COMPARE = 20 // two charges are compared over this many points at least
const NEXT_LEVEL = 10 // points at most between two neighboring levels (the mouse tells by 5)
const SLEPT = 2 * HOUR // nothing read for longer: the graph says so under the mouse
// Off the charger, a percent back up by this much means a charge nobody saw. The mouse tells by 5 and
// never went up by itself in 3 weeks of real readings; one step may still be its voltage at rest.
export const CHARGED_RISE = 10

export const loadHistory = () => withUse(withUnseen(read<History>(HISTORY_KEY, { readings: [], cycles: [] })))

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
  let readings = history.readings
  const latest = readings[readings.length - 1]
  // The PC's clock was ahead when these were saved: they go, else nothing is added until that time comes
  if (latest && latest.at - reading.at > EVERY) {
    readings = readings.filter((r) => r.at < reading.at)
    history = { readings, cycles: history.cycles.filter((c) => c.unplugged < reading.at).map((c) => (c.end > reading.at ? { ...c, end: reading.at } : c)) }
  }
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
    return open && !open.done ? dropCurves([...cycles.slice(0, -1), { ...open, done: true }]) : cycles
  }
  if (previous?.charging) {
    // Unplugged (seen happening): a new cycle
    const cycle = newCycle(reading, previous.percent)
    if (reading.at - previous.at > BREAK) cycle.unseen = true
    return [...cycles, cycle].slice(-MAX_CYCLES)
  }
  if (chargedUnseen(previous, reading)) {
    // The running cycle ended at its last reading, the new one counts from here
    const before = open && !open.done ? dropCurves([...cycles.slice(0, -1), { ...open, done: true }]) : cycles
    return [...before, { ...newCycle(reading, reading.percent), unseen: true }].slice(-MAX_CYCLES)
  }
  if (!open || open.done) return cycles // no unplug seen yet (first days): no cycle
  const next = { ...open, end: reading.at, endPercent: reading.percent, ...addUse(open, previous, reading) }
  const since = reading.at - open.unplugged
  if (!open.settled && since >= HOUR) {
    // An hour later, the drain counts from here. Past 3 h, the mouse slept or the PC was off: the
    // jump would include that drain, so it stays unknown.
    Object.assign(next, { settled: true, start: reading.at, startPercent: reading.percent })
    if (since > 3 * HOUR) next.late = true
  }
  return [...cycles.slice(0, -1), next]
}

const newCycle = (reading: Reading, lastCharging: number): Cycle => ({
  unplugged: reading.at,
  lastCharging,
  start: reading.at,
  startPercent: reading.percent,
  settled: false,
  end: reading.at,
  endPercent: reading.percent,
  done: false,
  used: 0,
  curve: [],
})

const chargedUnseen = (previous: Reading | undefined, reading: Reading) =>
  !!previous && !previous.charging && !reading.charging && reading.percent - previous.percent >= CHARGED_RISE

// Cycles saved before unseen charges were told ran on through them: cut there, by going through
// their readings again (while these are kept)
function withUnseen(history: History): History {
  const { readings, cycles } = history
  const cut = cycles.flatMap((cycle) => {
    const first = readings.findIndex((r) => r.at === cycle.unplugged)
    if (first < 0) return [cycle]
    const own = readings.slice(first).filter((r) => r.at <= cycle.end)
    if (!own.some((r, index) => chargedUnseen(own[index - 1], r))) return [cycle]
    let parts: Cycle[] = [{ ...newCycle(own[0], cycle.lastCharging), ...(cycle.unseen && { unseen: true }) }]
    own.slice(1).forEach((r, index) => (parts = updateCycles(parts, own[index], r)))
    if (cycle.done) parts[parts.length - 1] = { ...parts[parts.length - 1], done: true }
    return parts
  })
  return cut.length === cycles.length ? history : { readings, cycles: dropCurves(cut) }
}

// The cycle's hours of use and curve with this reading. Asleep, the mouse uses almost nothing, so
// only the time between readings close together counts.
function addUse({ used, curve }: Pick<Cycle, 'used' | 'curve'>, previous: Reading | undefined, reading: Reading): Pick<Cycle, 'used' | 'curve'> {
  if (used == null || !previous || reading.at - previous.at > BREAK) return { used, curve }
  const now = used + (reading.at - previous.at) / HOUR
  // No voltage read: no curve (the points already there would be missing a part)
  if (!curve || !reading.mv) return { used: now, curve: undefined }
  const point = Math.floor(now / CURVE_STEP) > Math.floor(used / CURVE_STEP)
  return { used: now, curve: point ? [...curve, [reading.mv, reading.percent]] : curve }
}

// The hours of use and curves of charges saved before these existed, from their readings while these are kept
function withUse(history: History): History {
  const { readings, cycles } = history
  const missing = (c: Cycle) => c.used == null && readings.length > 0 && c.unplugged >= readings[0].at
  if (!cycles.some(missing)) return history
  const filled = cycles.map((cycle) => {
    if (!missing(cycle)) return cycle
    const own = readings.filter((r) => r.at >= cycle.unplugged && r.at <= cycle.end)
    let use: Pick<Cycle, 'used' | 'curve'> = { used: 0, curve: [] }
    own.forEach((reading, index) => (use = addUse(use, own[index - 1], reading)))
    return { ...cycle, ...use }
  })
  return { readings, cycles: dropCurves(filled) }
}

// Only the last curves worth learning from stay (1–2 KB each)
function dropCurves(cycles: Cycle[]): Cycle[] {
  const keep = cycles.filter((c) => c.done && c.curve && c.startPercent >= FULL && c.endPercent <= HIGHEST_LOW + NEAR_LOW).slice(-KEEP_CURVES)
  return cycles.map((c) => (!c.curve || !c.done || keep.includes(c) ? c : { ...c, curve: undefined }))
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

// The drain per day while no past charge can tell: the running cycle's, before it says enough the
// last 3 cycles' average
function drainRate(history: History): number | null {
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

export interface TimeLeft {
  at: number // when it should get to the low level (ms)
  hours: number | null // hours of use until then (null: not known, from the drain per day)
  path: [at: number, percent: number][] // the way down from now, to the low level
}

// When the battery gets to the low level (null: charging, or not known yet), counted from now: since
// the last reading the mouse slept. Learned from past charges: the percent falls slowly, then fast,
// then slowly, so a straight line misses by days. The hours of use they had left at the same voltage
// (finer than the percent, which moves by 5), over the usual hours of use a day.
export function timeLeft(history: History, low: number, now = Date.now()): TimeLeft | null {
  const last = history.readings[history.readings.length - 1]
  if (!last || last.charging) return null
  const percent = correctedNow(history, last) ?? last.percent
  if (percent <= low) return { at: now, hours: 0, path: [] }
  const past = last.mv ? history.cycles.filter((c) => c.done && c.curve?.length && c.startPercent >= FULL && c.endPercent <= low + NEAR_LOW).slice(-USE_CURVES) : []
  if (!past.length) {
    const rate = drainRate(history)
    if (!rate) return null
    const at = now + ((percent - low) / rate) * DAY
    return { at, hours: null, path: [[now, percent], [at, low]] }
  }
  const usePerMs = sum(past.map((c) => c.used!)) / sum(past.map((c) => c.end - c.unplugged))
  const hoursTo = (level: number) => average(past.map((c) => useUntil(c, last.mv, level)))!
  const when = (level: number) => now + hoursTo(level) / usePerMs
  const levels = [...new Set(past.flatMap((c) => c.curve!.map((point) => point[1])))].filter((n) => n < percent && n > low).sort((a, b) => b - a)
  return { at: when(low), hours: hoursTo(low), path: [[now, percent], ...[...levels, low].map((n): [number, number] => [when(n), n])] }
}

// The hours of use from this voltage down to this percent, in that charge: the time it spent at this
// voltage or under while above that percent (so a noisy voltage doesn't matter). Lower than it went:
// on in a straight line, at its average drain.
function useUntil(cycle: Cycle, mv: number, level: number): number {
  let points = 0
  for (const [v, p] of cycle.curve!) if (p > level) points += v < mv ? 1 : v === mv ? 0.5 : 0
  const beyond = Math.max(0, cycle.endPercent - level)
  return points * CURVE_STEP + (beyond * cycle.used!) / (cycle.startPercent - cycle.endPercent)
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

// The same readings as one line going down, not in steps: the mouse only tells its percent by 5, so
// each level counts from when it first showed, and between two of them the line follows the time in
// use (flat while the mouse sleeps). The latest level stays flat: nobody knows yet where it's going.
// So does one before a bigger fall (nothing read for days): it wasn't there yet when last read.
export function smoothed(shown: Reading[]): Reading[] {
  const smooth = shown.map((r) => ({ ...r }))
  for (let first = 0, next = 0; first < shown.length; first = next) {
    const { percent, charging } = shown[first]
    const used = [0] // ms in use since the level first showed, for each of its readings
    for (next = first + 1; next < shown.length; next++) {
      const time = shown[next].at - shown[next - 1].at
      used.push(used[used.length - 1] + (time <= BREAK ? time : 0))
      if (shown[next].percent !== percent || shown[next].charging !== charging) break
    }
    const all = used[used.length - 1]
    if (next === shown.length || shown[next].charging !== charging || !all || Math.abs(shown[next].percent - percent) > NEXT_LEVEL) continue
    for (let i = first + 1; i < next; i++) smooth[i].percent += ((shown[next].percent - percent) * used[i - first]) / all
  }
  return smooth
}

// When the last charge seen began, where "This charge" starts: the first reading on the charger
// before the last unplug, or the first one kept when that's older (null: no charge seen yet).
// Plugged in again: still the one before, until the mouse is unplugged.
export function chargeStart(history: History): number | null {
  const { readings } = history
  const unplugged = lastCharged(history)
  if (unplugged === null || !readings.length) return null
  let index = Math.max(0, readings.findIndex((r) => r.at === unplugged))
  while (index > 0 && readings[index - 1].charging) index--
  return readings[index].at
}

// What the graph says about a moment under the mouse
export type Moment =
  | { kind: 'reading'; at: number; percent: number; said: Reading } // the nearest one; said: as the mouse gave it
  | { kind: 'asleep'; at: number; percent: number; from: number; to: number } // nothing read between these two
  | { kind: 'guess'; at: number; percent: number }

// readings: as saved; shown: the same, as shownReadings gives them; path: the way down from now
// (TimeLeft). null: before the first reading.
export function momentAt(readings: Reading[], shown: Reading[], path: [number, number][], at: number, now: number): Moment | null {
  if (at > now && path.length) return { kind: 'guess', at, percent: lineAt(path, at) }
  if (!shown.length || shown[0].at - at > SLEPT) return null
  const after = shown.findIndex((r) => r.at >= at)
  const before = after < 0 ? shown.length - 1 : Math.max(0, after - 1)
  const from = shown[before].at
  const to = after < 0 ? now : shown[after].at
  // Close to an end of the hole: the reading there
  if (to - from > SLEPT && at - from > EVERY && (after < 0 || to - at > EVERY)) return { kind: 'asleep', at, percent: shown[before].percent, from, to }
  const index = after >= 0 && to - at < at - from ? after : before
  return { kind: 'reading', at: shown[index].at, percent: shown[index].percent, said: readings[index] }
}

// How high a line is at that time (before its start or after its end: as there)
export function lineAt(line: [at: number, percent: number][], at: number): number {
  const next = line.findIndex((point) => point[0] >= at)
  if (next < 0) return line[line.length - 1][1]
  if (next === 0) return line[0][1]
  const [[a, from], [b, to]] = [line[next - 1], line[next]]
  return from + ((to - from) * (at - a)) / (b - a)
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

const sum = (numbers: number[]) => numbers.reduce((a, b) => a + b, 0)

function average(numbers: number[]): number | null {
  return numbers.length ? sum(numbers) / numbers.length : null
}

// While charging: when this charge began (its first charging reading; null when not charging)
export function chargingSince(history: History): number | null {
  const readings = history.readings
  if (!readings[readings.length - 1]?.charging) return null
  let index = readings.length - 1
  while (index > 0 && readings[index - 1].charging) index--
  return readings[index].at
}

// A cycle that drained much faster than usual, shown in orange in the pop-up's Charges: the others
// took over 1.5 × its hours of use (their middle value, from 3 others on) for the same part of the
// way down. Each is compared from the lower start to the higher end, as the percent doesn't fall
// evenly: a running or half used charge can't be told by its drain per day.
export function drainedFast(cycle: Cycle, cycles: Cycle[]): boolean {
  if (!cycle.used || cycle.startPercent < FULL) return false
  const times: number[] = []
  for (const other of cycles) {
    if (other === cycle || !other.done || !other.curve || other.startPercent < FULL) continue
    const top = Math.min(cycle.startPercent, other.startPercent)
    const bottom = Math.max(cycle.endPercent, other.endPercent)
    if (top - bottom < COMPARE) continue
    // Its curve gone (plugged in early): all its hours, a little more than that part took
    const own = cycle.curve ? hoursBetween(cycle.curve, top, bottom) : cycle.used
    times.push(hoursBetween(other.curve, top, bottom) / Math.max(own, CURVE_STEP))
  }
  if (times.length < 3) return false
  times.sort((a, b) => a - b)
  const half = times.length / 2
  return (times[Math.ceil(half) - 1] + times[Math.floor(half)]) / 2 > 1.5
}

// The hours of use a curve spent between these two percents (not at them: it may have begun or
// ended partway through)
const hoursBetween = (curve: CurvePoint[], top: number, bottom: number) => curve.filter(([, percent]) => percent < top && percent > bottom).length * CURVE_STEP
