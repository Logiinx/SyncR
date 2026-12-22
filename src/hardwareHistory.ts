import { read, write } from './localState'
import type { HardwareReadings, Sensor } from './hardware'

// The hardware graph's history (PC, this device only, never synced): the highest of each minute of
// the last 24 hours, for the ticked temperatures and power. The main window adds each reading
// (hardware.ts). A minute without readings (PC asleep, module off) has no row: a hole in the graph.

// A row's values, in this order. Saved as such: never reorder, add new ones at the end.
export const HISTORY_SENSORS = ['cpuTemp', 'gpuTemp', 'gpuMemTemp', 'cpuPower', 'gpuPower'] as const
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

export function recordReading(r: Pick<HardwareReadings, HistorySensor | 'at'>, shown: readonly Sensor[]) {
  const values = HISTORY_SENSORS.map((sensor) => (shown.includes(sensor) && r[sensor] !== null ? Math.round(r[sensor] * 10) / 10 : null))
  if (values.every((n) => n === null)) return
  const minute = Math.floor(r.at / MINUTE)
  rows ??= loadHistory(r.at)
  while (rows.length > 0 && rows[rows.length - 1][0] > minute) rows.pop() // the clock was set back
  while (rows.length > 0 && rows[0][0] <= minute - KEEP) rows.shift()
  const last = rows[rows.length - 1]
  if (last?.[0] === minute) {
    values.forEach((n, i) => {
      const before = last[i + 1] ?? null
      last[i + 1] = n === null ? before : before === null ? n : Math.max(before, n)
    })
  } else {
    rows.push([minute, ...values])
  }
  if (Math.abs(minute - savedAt) >= SAVE_EVERY) saveHistory(minute)
}

// Also when the module is turned off and when the page closes
export function saveHistory(minute = Math.floor(Date.now() / MINUTE)) {
  if (!rows) return
  savedAt = minute
  write(HISTORY_KEY, rows)
}
