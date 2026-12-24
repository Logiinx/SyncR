import { read, write } from './localState'
import type { HardwareReadings, Sensor } from './hardware'

// The hardware graph's history (PC, this device only, never synced): the highest of each minute of
// the last 24 hours, for the ticked temperatures, power and loads. The main window adds each reading
// (hardware.ts). A minute without readings (PC asleep, module off) has no row: a hole in the graph.

// A row's values, in this order. Saved as such: never reorder, add new ones at the end.
export const HISTORY_SENSORS = ['cpuTemp', 'gpuTemp', 'gpuMemTemp', 'cpuPower', 'gpuPower', 'cpuLoad', 'gpuLoad'] as const
export type HistorySensor = (typeof HISTORY_SENSORS)[number]
export type Row = [minute: number, ...values: (number | null)[]] // minutes since 1970; null: not ticked or not given

export const HISTORY_KEY = 'syncr.hardware.history'
const MINUTE = 60 * 1000
export const KEEP = 24 * 60 // minutes
const SAVE_EVERY = 5 // minutes: a crash loses at most this much, and the disk isn't written every minute

let rows: Row[] | null = null // oldest first; null: not loaded yet
let savedAt = 0 // the minute of the last save

// What was saved, without what's too old, or ahead (the PC's clock was set back)
export function loadHistory(now = Date.now()): Row[] {
  const minute = Math.floor(now / MINUTE)
  const stored = read<unknown>(HISTORY_KEY, [])
  if (!Array.isArray(stored)) return []
  return (stored as Row[]).filter((row) => Array.isArray(row) && row[0] > minute - KEEP && row[0] <= minute)
}

// These rows with this reading added (a new list: the old one and its rows stay as they were)
export function addReading(before: Row[], r: Pick<HardwareReadings, HistorySensor | 'at'>, shown: readonly Sensor[]): Row[] {
  const values = HISTORY_SENSORS.map((sensor) => (shown.includes(sensor) && r[sensor] !== null ? Math.round(r[sensor] * 10) / 10 : null))
  if (values.every((n) => n === null)) return before
  const minute = Math.floor(r.at / MINUTE)
  // Too old, or ahead (the clock was set back)
  const kept = before.filter((row) => row[0] > minute - KEEP && row[0] <= minute)
  const last = kept[kept.length - 1]
  if (last?.[0] !== minute) return [...kept, [minute, ...values]]
  const highest = values.map((n, i) => {
    const old = last[i + 1] ?? null
    return n === null ? old : old === null ? n : Math.max(old, n)
  })
  return [...kept.slice(0, -1), [minute, ...highest]]
}

export function recordReading(r: Pick<HardwareReadings, HistorySensor | 'at'>, shown: readonly Sensor[]) {
  const before = rows ?? loadHistory(r.at)
  const next = addReading(before, r, shown)
  if (next === before) return
  rows = next
  const minute = Math.floor(r.at / MINUTE)
  if (Math.abs(minute - savedAt) >= SAVE_EVERY) saveHistory(minute)
}

// Also when the module is turned off and when the page closes
export function saveHistory(minute = Math.floor(Date.now() / MINUTE)) {
  if (!rows) return
  savedAt = minute
  write(HISTORY_KEY, rows)
}

// The graph (HardwareGraph.tsx), cut in slices: 24 hours of 5 minutes, about one pixel each, or the
// last hour minute by minute

export interface Span {
  slice: number // minutes in a slice
  count: number // slices
}
export const SPANS = { hour: { slice: 1, count: 60 }, day: { slice: 5, count: KEEP / 5 } } satisfies Record<string, Span>

// When a slice starts, the last one being the one we're in (index count - 1)
export const sliceTime = (index: number, now: number, { slice, count }: Span) => (Math.floor(now / MINUTE / slice) - (count - 1) + index) * slice * MINUTE
// Which slice a moment is in: under 0 when it's older than the first one
export const sliceAt = (at: number, now: number, { slice, count }: Span) => Math.floor(at / MINUTE / slice) - Math.floor(now / MINUTE / slice) + count - 1

// A sensor's highest in each slice, so a short peak never disappears; null: nothing recorded
export function slices(all: Row[], sensor: HistorySensor, now: number, span: Span): (number | null)[] {
  const column = HISTORY_SENSORS.indexOf(sensor) + 1
  const out: (number | null)[] = Array(span.count).fill(null)
  for (const row of all) {
    const index = sliceAt(row[0] * MINUTE, now, span)
    const n = row[column] ?? null
    if (n === null || index < 0 || index >= span.count) continue
    out[index] = Math.max(out[index] ?? n, n)
  }
  return out
}

// A sensor's highest since a moment, and when (the first time it got there); null: nothing recorded
export function highest(all: Row[], sensor: HistorySensor, since = 0): { value: number; at: number } | null {
  const column = HISTORY_SENSORS.indexOf(sensor) + 1
  let best: { value: number; at: number } | null = null
  for (const row of all) {
    const n = row[column] ?? null
    if (n !== null && row[0] * MINUTE >= since && (best === null || n > best.value)) best = { value: n, at: row[0] * MINUTE }
  }
  return best
}

// The graph's horizontal lines: from the lowest to the highest value, on round numbers, with the
// smallest of these steps that needs at most 5 spaces
export function scale(values: number[], steps: number[], fromZero: boolean) {
  const top = Math.max(...values)
  const bottom = fromZero ? 0 : Math.min(...values)
  const fit = (step: number) => {
    const low = Math.floor(bottom / step) * step
    return { low, high: Math.max(Math.ceil(top / step) * step, low + step), step }
  }
  return steps.map(fit).find(({ low, high, step }) => (high - low) / step <= 5) ?? fit(steps[steps.length - 1])
}
