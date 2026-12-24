import type { AppMinute } from './hardwareApps'
import { HISTORY_SENSORS, type HistorySensor, type Row } from './hardwareHistory'

// The hardware graph's big jumps, up or down, and the app that most likely caused each: the one whose
// share of the CPU or GPU changed the most when it began. Windows gives no app's watts or degrees, so
// it's the likely cause, never a certain one.

export interface Jump {
  minute: number // since 1970: when it began
  up: boolean
  size: number // 1: just big enough to tell; for choosing between two too close to each other
  // opened, closed, or it got busy or calmed down while open; none: no app stands out (heat: only
  // temperatures moved, so it may be the fans or the room)
  cause: { kind: 'opened' | 'closed' | 'busy' | 'calm'; file: string } | { kind: 'none'; heat: boolean }
}

// How much a reading must change, from 3 minutes to the next 3, to be a jump
const BIG: Record<HistorySensor, number> = { cpuTemp: 10, gpuTemp: 8, gpuMemTemp: 8, cpuPower: 25, gpuPower: 50, cpuLoad: 20, gpuLoad: 25 }
const RESTLESS = 3 // times how much it usually moves in a minute: up and down all the time isn't a jump
const USUAL = 30 // minutes before, to know how much that is
export const SPAN = 3 // minutes compared on each side: a peak of one minute isn't a jump
// How much an app's share must change to be a cause, in points. A program busy on one core of 16 is
// only 6 % of the CPU, and heats it already.
const LEAST_CPU = 4
const LEAST_GPU = 8
const STANDS_OUT = 0.4 // of all the apps' changes the same way: less, and none stands out
const LATE = 4 // minutes: a temperature follows its cause late
const SAME = 4 // minutes: jumps the same way this close are one (the load, then the temperature)
const OPENING = 5 // minutes: an app busy this soon after it opened, a game that was loading
const WITHOUT = 1.5 // a jump no app explains must be this much bigger: a small one says nothing
const WARMING = 10 // minutes: just woken or turned on, the PC warms up by itself, no jump to explain

const middle = (list: number[]) => {
  const sorted = [...list].sort((a, b) => a - b)
  const half = sorted.length >> 1
  return sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2
}

const average = (list: number[]) => list.reduce((sum, n) => sum + n, 0) / list.length

// A sensor's jumps: where the 3 minutes after differ the most from the 3 before. Never across a hole
// (PC asleep, module off).
function jumpsOf(rows: Map<number, Row>, minutes: number[], sensor: HistorySensor) {
  const column = HISTORY_SENSORS.indexOf(sensor) + 1
  const valueAt = (minute: number) => rows.get(minute)?.[column] ?? null
  // Going away from the middle, up to the first hole
  const side = (start: number, step: 1 | -1) => {
    const list: number[] = []
    for (let i = 0; i < SPAN; i++) {
      const n = valueAt(start + i * step)
      if (n === null) break
      list.push(n)
    }
    return list
  }
  const usualMove = (minute: number) => {
    let [sum, count] = [0, 0]
    for (let m = minute - USUAL; m < minute - 1; m++) {
      const [a, b] = [valueAt(m), valueAt(m + 1)]
      if (a === null || b === null) continue
      sum += Math.abs(b - a)
      count++
    }
    return count > 0 ? sum / count : 0
  }
  // step: the same from the averages, which is the biggest right where it changes (the middles are
  // often equal a minute around it)
  const found: { minute: number; change: number; step: number }[] = []
  let last: (typeof found)[number] | null = null // the biggest of the run it's in
  let lastMinute = 0
  for (const minute of minutes) {
    const before = side(minute - 1, -1)
    const after = side(minute, 1)
    if (before.length < 2 || after.length < 2) continue
    const change = middle(after) - middle(before)
    if (Math.abs(change) < BIG[sensor]) continue
    if (Math.abs(change) < RESTLESS * usualMove(minute)) continue
    const step = Math.abs(average(after) - average(before))
    if (last && minute === lastMinute + 1 && change > 0 === last.change > 0) {
      if (step > last.step) Object.assign(last, { minute, change, step })
    } else found.push((last = { minute, change, step }))
    lastMinute = minute
  }
  return found
}

interface Suspect {
  file: string
  minute: number // when its share changed
  change: number // in points, always positive
}

// The app whose share changed the most, the same way as the jump, at its minute or a little before.
// null: none stands out; undefined: nothing recorded about apps then.
function suspect(apps: Map<number, AppMinute>, jump: { minute: number; change: number }, gpu: boolean): Suspect | null | undefined {
  const share = (from: number) => {
    const list = Array.from({ length: SPAN }, (_, i) => apps.get(from + i)).filter((one) => one !== undefined)
    const sums = new Map<string, number>()
    for (const one of list) {
      for (const [file, values] of Object.entries(one.apps)) sums.set(file, (sums.get(file) ?? 0) + values[gpu ? 1 : 0] / one.reads / list.length)
    }
    return list.length > 0 ? sums : null
  }
  let known = false
  let best: Suspect | null = null
  for (let minute = jump.minute; minute >= jump.minute - LATE; minute--) {
    const before = share(minute - SPAN)
    const after = share(minute)
    if (!before || !after) continue
    known = true
    const changes = [...new Set([...before.keys(), ...after.keys()])]
      .map((file) => ({ file, minute, change: ((after.get(file) ?? 0) - (before.get(file) ?? 0)) * Math.sign(jump.change) }))
      .filter(({ change }) => change > 0)
    const all = changes.reduce((sum, { change }) => sum + change, 0)
    for (const one of changes) {
      if (one.change >= (gpu ? LEAST_GPU : LEAST_CPU) && one.change >= all * STANDS_OUT && one.change > (best?.change ?? 0)) best = one
    }
  }
  return known ? best : undefined
}

// The jumps in these readings, oldest first, with their causes. Not told: those from when no app was
// recorded (before this version, or SyncR just started).
export function findJumps(rows: Row[], apps: AppMinute[]): Jump[] {
  const byMinute = new Map(rows.map((row) => [row[0], row]))
  const appsAt = new Map(apps.map((one) => [one.minute, one]))
  const minutes = [...byMinute.keys()].sort((a, b) => a - b)

  const all = HISTORY_SENSORS.flatMap((sensor) =>
    jumpsOf(byMinute, minutes, sensor).flatMap((jump) => {
      const app = suspect(appsAt, jump, sensor.startsWith('gpu'))
      if (app === undefined) return []
      return [{ minute: app?.minute ?? jump.minute, up: jump.change > 0, size: Math.abs(jump.change) / BIG[sensor], heat: sensor.endsWith('Temp'), app }]
    }),
  ).sort((a, b) => a.minute - b.minute)

  // The same jump seen by several sensors: the app that changed the most is the cause
  const groups: (typeof all)[] = []
  for (const one of all) {
    const group = groups.findLast((group) => group[0].up === one.up)
    if (group && one.minute - group[0].minute <= SAME) group.push(one)
    else groups.push([one])
  }
  return groups.flatMap((group): Jump[] => {
    const size = Math.max(...group.map((one) => one.size))
    const { up } = group[0]
    const app = group.reduce<Suspect | null>((best, one) => (one.app && one.app.change > (best?.change ?? 0) ? one.app : best), null)
    if (!app) {
      const { minute } = group[0]
      const awake = Array.from({ length: WARMING }, (_, i) => minute - 1 - i).every((one) => byMinute.has(one))
      return size >= WITHOUT && awake ? [{ minute, up, size, cause: { kind: 'none', heat: group.every((one) => one.heat) } }] : []
    }
    return [{ minute: app.minute, up, size, cause: { kind: kindOf(appsAt, app, up), file: app.file } }]
  })
}

function kindOf(apps: Map<number, AppMinute>, { file, minute }: Suspect, up: boolean) {
  const around = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => apps.get(minute + from + i)).filter((one) => one !== undefined)
  if (!up) return around(-1, SPAN).some((one) => one.closed.includes(file)) ? 'closed' : 'calm'
  const opened = around(0, SPAN).map((one) => one.apps[file]?.[2]).find((at) => at !== undefined)
  return opened !== undefined && opened >= minute - OPENING ? 'opened' : 'busy'
}
