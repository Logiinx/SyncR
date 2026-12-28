import { useSyncExternalStore } from 'react'
import { invoke } from './invoke'
import { setUpHelper } from './adminHelper'
import { validIcons, type Icons } from './appIcons'
import { coachConfig, coachGames, gameName, startCoach } from './coach'
import type { PopupCorner } from './desktop'
import { onHardwareChange, storedHardware } from './hardware'
import { decimal, percentText, subscribe as onLanguageChange, t } from './i18n'
import { read, write } from './localState'
import { askOpenApps, pickAppFile, withNewGameIcons, withNewIcons, type OpenApp } from './openApps'
import { isPcApp } from './platform'
import { syncedList } from './syncedList'

// Performance overlay module (PC, Settings → Performance overlay): over a full-screen game, a small
// line with its frames per second (performance_overlay.rs, which finds the game and draws the line;
// the admin helper counts). Kept on this device, except the list of apps: a synced setting, as a backup for a new PC
// or a Windows reinstall (the phone ignores it), like Keyboard language's.

// What it can show besides the frames per second, always there (performance_overlay.rs has the same
// names). The last 10 seconds: unfolded only.
export const READINGS = ['real', 'low1', 'low01', 'time', 'limitedBy', 'graph', 'dlssVersion', 'dlssPreset', 'cpuTemp', 'cpuLoad', 'gpuTemp', 'gpuLoad', 'gpuMemUsed'] as const
export type Reading = (typeof READINGS)[number]
export type OverlayPlace = 'line' | 'unfolded'

export interface PerformanceOverlaySettings {
  on: boolean
  size: number // in %, on top of Windows' scaling of the screen (SIZES)
  word: boolean // "FPS" after the number
  line: Reading[] // ticked for the line
  unfolded: Reading[] // ticked for the unfolded box
  everyMs: number // between two numbers (SPEEDS)
  otherScreen: boolean // on another screen than the game's: no delay added to the game
  corner: PopupCorner
  edge: number // from the screen's sides, in px (EDGES)
  always: boolean // also while other windows cover the game, or it's minimized
  background: number // how solid its box is, in % (BACKGROUNDS)
  hideFromCapture: boolean // recordings and screenshots don't see it
  record: boolean // what the coach sees and says is saved (recordings.ts)
  neverRecord: LeftOutGame[] // but not in these games
}

// A game left out of the recordings (mockup .claude/mockups/recording-exclude.html, round 2)
export interface LeftOutGame {
  exe: string // the program's file name
  name: string
  icons: Icons
}

// An app added by hand: over it whatever it is (on), or never (off)
export interface OverlayApp {
  id: string
  exe: string // the program's file name
  name: string
  on: boolean
  icons: Icons
}

export const SIZES = [100, 125, 150, 175, 200]
export const SPEEDS = [250, 500, 1000, 2000]
export const EDGES = [0, 4, 8, 12]
export const BACKGROUNDS = [100, 80, 60, 40, 20] // no 0: the text couldn't be read over a bright game
export const CORNERS: [PopupCorner, () => string][] = [
  ['top-left', () => t('Top left')],
  ['top-right', () => t('Top right')],
  ['bottom-left', () => t('Bottom left')],
  ['bottom-right', () => t('Bottom right')],
]

const KEY = 'syncr.performanceOverlay'
const list = syncedList('performanceoverlay') // the list (lower case: Dropbox lists file names in lower case)
const DEFAULTS: PerformanceOverlaySettings = {
  on: false,
  size: 125,
  word: true,
  line: ['real', 'limitedBy'],
  unfolded: [...READINGS],
  everyMs: 1000,
  otherScreen: false,
  corner: 'top-left',
  edge: 12,
  always: false,
  background: 80,
  hideFromCapture: false,
  record: false,
  neverRecord: [],
}

// The switches there were before each reading had its two checkboxes (2026-12-24)
interface Before {
  real?: boolean
  detailed?: boolean
  hardware?: boolean
  dlssVersion?: boolean
  dlssPreset?: boolean
}

function fromSwitches({ real, detailed, hardware, dlssVersion, dlssPreset }: Before): Record<OverlayPlace, string[]> {
  if ([real, detailed, hardware, dlssVersion, dlssPreset].every((saved) => saved === undefined)) return DEFAULTS
  const first = real === false ? [] : ['real']
  const both = [...first, 'low1', 'low01', 'time', ...(dlssVersion ? ['dlssVersion'] : []), ...(dlssPreset ? ['dlssPreset'] : []), ...(hardware ? ['cpuTemp', 'gpuTemp', 'gpuMemUsed'] : [])]
  return { line: detailed ? both : first, unfolded: [...both, 'graph', ...(hardware ? ['cpuLoad', 'gpuLoad'] : [])] }
}

// What was saved, without anything Rust wouldn't know (an older or newer version)
export function savedOverlay(saved: Partial<PerformanceOverlaySettings> & Before): PerformanceOverlaySettings {
  const { real, detailed, hardware, dlssVersion, dlssPreset, ...rest } = saved
  const before = fromSwitches({ real, detailed, hardware, dlssVersion, dlssPreset })
  const known = (list: unknown, otherwise: string[]) => READINGS.filter((reading) => (Array.isArray(list) ? list : otherwise).includes(reading))
  const neverRecord = (Array.isArray(rest.neverRecord) ? rest.neverRecord : [])
    .filter((game) => typeof game?.exe === 'string')
    .map(({ exe, name, icons }) => ({ exe, name: typeof name === 'string' ? name : exe, icons: validIcons(icons) }))
  return { ...DEFAULTS, ...rest, neverRecord, line: known(rest.line, before.line).filter((reading) => reading !== 'graph'), unfolded: known(rest.unfolded, before.unfolded) }
}

let current = savedOverlay(read(KEY, {}))
let apps: OverlayApp[] = []
const listeners = new Set<() => void>()

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function usePerformanceOverlay() {
  return useSyncExternalStore(subscribe, () => current)
}

export function useOverlayApps() {
  return useSyncExternalStore(subscribe, () => apps)
}

// Most readings have words or decimals. Rust fills what is between { }. Also for the drawings in
// Settings (PerformanceOverlayDrawings.tsx).
export function overlayWords() {
  const { fahrenheit } = storedHardware() // the unit chosen for the hardware widget
  return {
    low1: t('1% low'),
    low01: t('0.1% low'),
    time: t('Frame time'),
    point: decimal(1.5, 1)[1],
    short1: percentText(1),
    short01: percentText(decimal(0.1, 1)),
    degrees: fahrenheit ? t('{n} °F') : t('{n} °C'),
    percent: t('{percent}%'),
    memory: t('{n} GB'),
    memoryOf: t('{used} / {total} GB'),
    preset: t('Preset {letter}'),
    ownPreset: t('game’s preset'),
    off: t('Off'),
    limit: t('Limit'),
    limitedBy: t('Limited by'),
    lastMinute: t('Last minute'),
    frameLimit: t('Frame limit'),
    marked: t('Moment marked, {time}'),
    notRecorded: t('This game isn’t recorded'),
  }
}

function send() {
  if (!isPcApp()) return
  const { fahrenheit } = storedHardware()
  const config = { ...current, neverRecord: current.neverRecord.map(({ exe }) => exe), fahrenheit, apps: apps.map(({ exe, on }) => ({ exe, on })), coach: coachConfig(), words: overlayWords() }
  invoke('performance_overlay_config', { config }).catch(console.error)
}

export function savePerformanceOverlay(change: Partial<PerformanceOverlaySettings>) {
  current = { ...current, ...change }
  write(KEY, current)
  listeners.forEach((listener) => listener())
  send()
}

export function tickReading(place: OverlayPlace, reading: Reading, on: boolean) {
  savePerformanceOverlay({ [place]: READINGS.filter((other) => (other === reading ? on : current[place].includes(other))) })
}

// Turning it on sets up the admin helper if it isn't yet (one admin prompt); said No: its row on the
// page offers "Set up"
export function togglePerformanceOverlay(on: boolean) {
  savePerformanceOverlay({ on })
  if (on) void setUpHelper(true)
}

async function saveApps(next: OverlayApp[]) {
  showApps(next)
  await list.save(next)
}

function showApps(list: OverlayApp[]) {
  apps = list
  listeners.forEach((listener) => listener())
  if (current.on) send()
}

const sameExe = (a: { exe: string }, b: { exe: string }) => a.exe.toLowerCase() === b.exe.toLowerCase()

// Starts on. One line per program: in the list already, it stays as it is.
export function addOverlayApp({ exe, name, icons }: OpenApp) {
  if (!apps.some((app) => sameExe(app, { exe }))) void saveApps([...apps, { id: crypto.randomUUID(), exe, name, on: true, icons }])
}

export function switchOverlayApp(id: string, on: boolean) {
  void saveApps(apps.map((app) => (app.id === id ? { ...app, on } : app)))
}

export function deleteOverlayApp(id: string) {
  void saveApps(apps.filter((app) => app.id !== id))
}

// The apps running now that aren't in the list yet (nor SyncR, or its test app: the line never shows
// over SyncR itself)
export async function readAppsToAdd(): Promise<OpenApp[]> {
  const open = await readOpenApps()
  return open.filter((app) => !apps.some((listed) => sameExe(listed, app)))
}

// All of them but SyncR. Both lists get the icon sizes they miss.
async function readOpenApps() {
  const open = await askOpenApps()
  const filled = withNewIcons(apps, open)
  if (filled) void saveApps(filled)
  const games = withNewGameIcons(current.neverRecord, open)
  if (games) savePerformanceOverlay({ neverRecord: games })
  return open.apps.filter((app) => !/^syncr(-test)?\.exe$/i.test(app.exe))
}

// --- The games left out of the recordings ---

const recorded = (app: { exe: string }) => !current.neverRecord.some((game) => sameExe(game, app))

// To pick one: the games the coach knows, the one played last first, then the other apps running now
export const playedToLeaveOut = (): OpenApp[] =>
  coachGames().filter(recorded).map((game) => ({ exe: game.exe, name: gameName(game), title: '', background: false, icons: game.icons ?? {} }))

export async function readAppsToLeaveOut(): Promise<OpenApp[]> {
  const open = await readOpenApps()
  return open.filter((app) => recorded(app) && !coachGames().some((game) => sameExe(game, app)))
}

export function leaveOut({ exe, name, icons }: OpenApp) {
  if (recorded({ exe })) savePerformanceOverlay({ neverRecord: [...current.neverRecord, { exe, name, icons }] })
}

export async function leaveOutFile() {
  const app = await pickAppFile()
  if (app) leaveOut(app)
}

export function recordAgain(exe: string) {
  savePerformanceOverlay({ neverRecord: current.neverRecord.filter((game) => !sameExe(game, { exe })) })
}

// A program that isn't running
export async function addOverlayFile() {
  const app = await pickAppFile()
  if (app) addOverlayApp(app)
}

// What was saved, without anything broken (an older or newer version)
function validApps(value: unknown): OverlayApp[] {
  if (!Array.isArray(value)) return []
  return value
    .filter((app) => typeof app?.id === 'string' && typeof app.exe === 'string')
    .map((app) => ({ id: app.id, exe: app.exe, name: typeof app.name === 'string' ? app.name : app.exe, on: app.on !== false, icons: validIcons(app.icons) }))
}

// Main window, once the database is open (main.tsx): turns it on, then follows the list, also when
// sync brings it. Not before: a game turned off in the list would be listened to for a moment.
export function startPerformanceOverlay() {
  if (!isPcApp()) return
  onLanguageChange(() => current.on && send())
  startCoach(() => current.on && send())
  let { fahrenheit } = storedHardware()
  onHardwareChange((now) => {
    if (now.fahrenheit === fahrenheit) return
    fahrenheit = now.fahrenheit
    if (current.on) send()
  })
  list.follow((value) => showApps(validApps(value)))
}
