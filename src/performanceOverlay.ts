import { useSyncExternalStore } from 'react'
import { invoke } from './invoke'
import { setUpHelper } from './adminHelper'
import { listen } from '@tauri-apps/api/event'
import { validIcons, type Icons } from './appIcons'
import { aimHighest, coachConfig, coachGames, gameName, startCoach } from './coach'
import { onHardwareChange, storedHardware } from './hardware'
import { decimal, percentText, subscribe as onLanguageChange, t } from './i18n'
import { write } from './localState'
import { askOpenApps, pickAppFile, sameExe, withNewGameIcons, withNewIcons, type OpenApp } from './openApps'
import { KEY, READINGS, storedOverlay, type LeftOutGame, type OverlayMenuChoice, type OverlayPlace, type PerformanceOverlaySettings, type Reading } from './overlaySettings'
import { isPcApp } from './platform'
import { workingShortcutText } from './shortcuts'
import { syncedList } from './syncedList'

// Performance overlay module (PC, Settings → Performance overlay): over a full-screen game, a small
// line with its frames per second (performance_overlay.rs, which finds the game and draws the line;
// the admin helper counts). Kept on this device, except the list of apps: a synced setting, as a backup for a new PC
// or a Windows reinstall (the phone ignores it), like Keyboard language's.

// An app added by hand: over it whatever it is (on), or never (off)
export interface OverlayApp {
  id: string
  exe: string // the program's file name
  name: string
  on: boolean
  icons: Icons
}

const list = syncedList('performanceoverlay') // the list (lower case: Dropbox lists file names in lower case)
let current = storedOverlay()
let apps: OverlayApp[] = []
let preview: OverlayMenuChoice['preview'] = null // a corner, size or opacity under the mouse in its menu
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
    hideKeys: workingShortcutText('hideOverlay') ?? '',
  }
}

function send() {
  if (!isPcApp()) return
  const { fahrenheit } = storedHardware()
  const config = { ...current, ...preview, neverRecord: current.neverRecord.map(({ exe }) => exe), fahrenheit, apps: apps.map(({ exe, on }) => ({ exe, on })), coach: coachConfig(), words: overlayWords() }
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

// Starts on. One line per program: in the list already, it stays as it is.
export function addOverlayApp({ exe, name, icons }: Pick<OpenApp, 'exe' | 'name' | 'icons'>, on = true) {
  if (!apps.some((app) => sameExe(app.exe, exe))) void saveApps([...apps, { id: crypto.randomUUID(), exe, name, on, icons }])
}

// "Never show over it" in its menu: its line in the list, switched off. Its icon comes right after, as
// reading it takes a moment and the overlay has to go at once.
function neverOver({ exe, name }: { exe: string; name: string }) {
  const listed = apps.find((app) => sameExe(app.exe, exe))
  if (listed) return switchOverlayApp(listed.id, false)
  addOverlayApp({ exe, name, icons: {} }, false)
  readAppsToAdd().catch(console.error)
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
  return open.filter((app) => !apps.some((listed) => sameExe(listed.exe, app.exe)))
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

const recorded = (app: { exe: string }) => !current.neverRecord.some((game) => sameExe(game.exe, app.exe))

// To pick one: the games the coach knows, the one played last first, then the other apps running now
export const playedToLeaveOut = (): OpenApp[] =>
  coachGames().filter(recorded).map((game) => ({ exe: game.exe, name: gameName(game), title: '', background: false, icons: game.icons ?? {} }))

export async function readAppsToLeaveOut(): Promise<OpenApp[]> {
  const open = await readOpenApps()
  return open.filter((app) => recorded(app) && !coachGames().some((game) => sameExe(game.exe, app.exe)))
}

export function leaveOut({ exe, name, icons }: LeftOutGame) {
  if (recorded({ exe })) savePerformanceOverlay({ neverRecord: [...current.neverRecord, { exe, name, icons }] })
}

export async function leaveOutFile() {
  const app = await pickAppFile()
  if (app) leaveOut(app)
}

export function recordAgain(exe: string) {
  savePerformanceOverlay({ neverRecord: current.neverRecord.filter((game) => !sameExe(game.exe, exe)) })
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

// A choice in its right-click menu (overlayMenu.tsx)
export function chooseInMenu({ change, preview: shown, never, highest, recorded }: OverlayMenuChoice) {
  if (change) {
    preview = null // drawn once, with the choice: not first as saved
    savePerformanceOverlay(change)
  } else if (shown !== undefined && shown !== preview) {
    preview = shown
    if (current.on) send()
  }
  if (never) neverOver(never)
  if (highest) aimHighest(highest.exe, highest.on)
  if (recorded?.on) recordAgain(recorded.exe)
  else if (recorded) leaveOut({ exe: recorded.exe, name: recorded.name, icons: {} })
}

// "Performance overlay settings…" in that menu: App opens Settings on its page
export function listenPerformanceOverlayOpen(open: () => void) {
  if (!isPcApp()) return () => {}
  const stop = listen('performance-overlay-open', open)
  return () => void stop.then((unlisten) => unlisten())
}

// Main window, once the database is open (main.tsx): turns it on, then follows the list, also when
// sync brings it. Not before: a game turned off in the list would be listened to for a moment.
export function startPerformanceOverlay() {
  if (!isPcApp()) return
  onLanguageChange(() => current.on && send())
  startCoach(() => current.on && send())
  void listen<OverlayMenuChoice>('performance-overlay-menu', ({ payload }) => chooseInMenu(payload))
  let { fahrenheit } = storedHardware()
  onHardwareChange((now) => {
    if (now.fahrenheit === fahrenheit) return
    fahrenheit = now.fahrenheit
    if (current.on) send()
  })
  list.follow((value) => showApps(validApps(value)))
}
