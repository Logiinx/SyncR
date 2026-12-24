import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { isLocked } from './appLock'
import { db } from './db'
import { onHardwareChange, type MenuChoice } from './hardware'
import { KEEP } from './hardwareHistory'
import { isPcApp } from './platform'

// Which apps worked the CPU and GPU in each minute of the last 24 hours (PC, this device only, never
// synced), so the hardware graph can say what caused a jump (hardwareCauses.ts). Rust sends the
// busiest ones every 5 seconds while the module is on (hardware_apps.rs).
// They tell which apps are used and when: kept in the encrypted database, never in localStorage like
// the readings. While SyncR waits for the PIN they're only in memory.

// As hardware_apps.rs sends them: averages since the reading before
export interface AppsReading {
  at: number
  apps: { file: string; name: string | null; cpu: number; gpu: number; opened: number }[]
  closed: string[]
}

export interface AppMinute {
  minute: number // since 1970
  reads: number // how many readings are added up in it
  apps: Record<string, [cpu: number, gpu: number, opened: number]> // by file: its % added up, and the minute it opened
  closed: string[] // files
}

// An hour of them: a row in the database, so a save writes only the last one or two
export interface AppsHour {
  id: number // hours since 1970
  minutes: AppMinute[]
  names: Record<string, string> // the apps' own names, by file
}

// What the graph's window gets when it asks (it can't open the database): the minutes from the one it
// asked for. Locked: no app is named.
export type AppsAnswer = { locked: true } | { locked: false; since: number; minutes: AppMinute[]; names: Record<string, string> }

const MINUTE = 60 * 1000
const SAVE_EVERY = 5 // minutes, like the readings (hardwareHistory.ts)
const LEAST = 0.5 // %: under this over a whole minute, an app isn't kept
const CLOSED_AFTER = 10 // minutes: an app not busy for longer isn't told when it closes

const hourOf = (minute: number) => Math.floor(minute / 60)
const tenth = (n: number) => Math.round(n * 10) / 10
const inTime = (list: AppMinute[], now: number) => list.filter(({ minute }) => minute > now - KEEP && minute <= now)

// A finished minute without the apps that did next to nothing
function tidied(one: AppMinute): AppMinute {
  const apps = Object.entries(one.apps).filter(([, [cpu, gpu]]) => Math.max(cpu, gpu) / one.reads >= LEAST)
  return { ...one, apps: Object.fromEntries(apps) }
}

// These minutes (oldest first) with this reading added: a new list, the old one stays as it was
export function addApps(before: AppMinute[], r: AppsReading): AppMinute[] {
  const minute = Math.floor(r.at / MINUTE)
  const kept = inTime(before, minute) // not the ones ahead: the clock was set back
  const last = kept[kept.length - 1]
  const same = last?.minute === minute
  const recent = new Set(kept.filter((one) => one.minute >= minute - CLOSED_AFTER).flatMap((one) => Object.keys(one.apps)))
  const now: AppMinute = same ? { ...last, apps: { ...last.apps }, closed: [...last.closed] } : { minute, reads: 0, apps: {}, closed: [] }
  now.reads++
  for (const { file, cpu, gpu, opened } of r.apps) {
    const [cpuBefore, gpuBefore] = now.apps[file] ?? [0, 0]
    now.apps[file] = [tenth(cpuBefore + cpu), tenth(gpuBefore + gpu), Math.floor(opened / MINUTE)]
  }
  for (const file of r.closed) if (recent.has(file) && !now.closed.includes(file)) now.closed.push(file)
  if (same) return [...kept.slice(0, -1), now]
  return last ? [...kept.slice(0, -1), tidied(last), now] : [now]
}

// The saved minutes with those recorded since (SyncR restarted: the same minute can be in both)
export function joinApps(saved: AppMinute[], since: AppMinute[], now: number): AppMinute[] {
  const all = new Map(saved.map((one) => [one.minute, one]))
  for (const one of since) {
    const old = all.get(one.minute)
    if (!old) {
      all.set(one.minute, one)
      continue
    }
    const apps = { ...old.apps }
    for (const [file, [cpu, gpu, opened]] of Object.entries(one.apps)) {
      apps[file] = [tenth((apps[file]?.[0] ?? 0) + cpu), tenth((apps[file]?.[1] ?? 0) + gpu), opened]
    }
    all.set(one.minute, { minute: one.minute, reads: old.reads + one.reads, apps, closed: [...new Set([...old.closed, ...one.closed])] })
  }
  return inTime([...all.values()], now).sort((a, b) => a.minute - b.minute)
}

let minutes: AppMinute[] = []
let names: Record<string, string> = {}
let keeping = false // the database is open and its minutes are in the list
let savedAt = 0 // the minute of the last save

export function appsSince(since: number): AppsAnswer {
  if (isLocked()) return { locked: true }
  const list = minutes.filter(({ minute }) => minute >= since)
  const files = new Set(list.flatMap((one) => Object.keys(one.apps)))
  return { locked: false, since, minutes: list, names: Object.fromEntries(Object.entries(names).filter(([file]) => files.has(file))) }
}

// Main window only (main.tsx), at start
export function startHardwareApps() {
  if (!isPcApp()) return
  void listen<AppsReading>('hardware-apps', ({ payload }) => recordApps(payload))
  void listen<MenuChoice>('hardware-menu', ({ payload }) => {
    if (payload.apps !== undefined) invoke('hardware_graph_apps', { answer: appsSince(payload.apps) }).catch(console.error)
  })
  onHardwareChange(({ on }) => {
    if (!on) void saveApps().catch(console.error)
  })
}

export function recordApps(r: AppsReading) {
  minutes = addApps(minutes, r)
  for (const { file, name } of r.apps) if (name) names[file] = name
  const minute = Math.floor(r.at / MINUTE)
  if (Math.abs(minute - savedAt) >= SAVE_EVERY) void saveApps(minute).catch(console.error)
}

// Once the database is open (the PIN typed). Every hour the old ones go, also with the module off:
// nothing older than 24 hours stays.
export async function keepHardwareApps() {
  if (!isPcApp()) return
  const hours = await db.hardwareApps.toArray()
  const now = Math.floor(Date.now() / MINUTE)
  minutes = joinApps(hours.flatMap((hour) => hour.minutes), minutes, now)
  names = { ...Object.assign({}, ...hours.map((hour) => hour.names)), ...names }
  keeping = true
  savedAt = 0
  await saveApps(now)
  setInterval(() => void saveApps().catch(console.error), 60 * MINUTE)
}

export async function saveApps(now = Math.floor(Date.now() / MINUTE)) {
  if (!keeping) return
  // The hours changed since the last save, and the oldest one, which loses its first minutes
  const from = hourOf(Math.min(savedAt, now))
  savedAt = now
  minutes = inTime(minutes, now)
  const files = new Set(minutes.flatMap((one) => Object.keys(one.apps)))
  names = Object.fromEntries(Object.entries(names).filter(([file]) => files.has(file)))
  const hours = new Map<number, AppsHour>()
  for (const one of minutes) {
    const id = hourOf(one.minute)
    if (id < from && id !== hourOf(minutes[0].minute)) continue
    const hour = hours.get(id) ?? { id, minutes: [], names: {} }
    hour.minutes.push(one)
    for (const file of Object.keys(one.apps)) if (names[file]) hour.names[file] = names[file]
    hours.set(id, hour)
  }
  const kept = new Set(minutes.map((one) => hourOf(one.minute)))
  await db.transaction('rw', db.hardwareApps, async () => {
    const old = (await db.hardwareApps.toCollection().primaryKeys()).filter((id) => !kept.has(id))
    await db.hardwareApps.bulkDelete(old)
    await db.hardwareApps.bulkPut([...hours.values()])
  })
}
