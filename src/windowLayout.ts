import { useSyncExternalStore } from 'react'
import { liveQuery } from 'dexie'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { changed, db } from './db'
import { read, write } from './localState'
import { isPcApp } from './platform'
import { currentZoom } from './appearance'
import { subscribe as onLanguageChange, t } from './i18n'

// Window Layout module (PC, Settings → Window Layout): saved places for other apps' windows. The
// work is in Rust (window_layout.rs): Ctrl+Alt+S there sends the window in front here, which adds
// or updates its app in the list. The list is a synced setting (a backup for a new PC or a Windows
// reinstall; the phone ignores it); on or off stays on this device.

export interface WindowPlace {
  screen: string // the monitor's device path (screens.rs)
  x: number // the visible frame, from the monitor's top left, screen pixels
  y: number
  width: number
  height: number
  maximized: boolean // then x… are its normal place, borders included
}

export interface WindowApp {
  id: string
  exe: string // the program's file name, "Discord.exe"
  name: string // its own name, "Discord"
  title: string // the title to match (filled in with the window's title when saved)
  matchTitle: boolean // off: any title
  exactTitle: boolean // the whole title, else a part of it
  savedTitle: string // the window's title when last saved (shown in the ⓘ)
  position: boolean // put back in its place
  size: boolean // given back its size (both off: turned off, kept in the list)
  remember: boolean // "Where I left it": saved each time the user moves or closes it (window_layout.rs), else fixed
  place: WindowPlace
  icons: Record<string, string> // its icon, a PNG data URL per pixel size (none yet: its letter)
}

// The sizes icons are drawn at in Settings (WindowLayoutSettings.tsx), in the page's pixels
export const ICON_SIZES = { list: 20, picture: 12 }

interface Settings {
  on: boolean
  hideBorders: boolean // corner shortcuts: the window’s invisible border goes past the screen edge
  apps: WindowApp[]
}

const KEY = 'syncr.windowLayout' // on or off and hideBorders, this device
const SETTING = 'windowlayout' // the list (lower case: Dropbox lists file names in lower case)

const device = read<{ on?: boolean; hideBorders?: boolean }>(KEY, {})
let current: Settings = { on: device.on === true, hideBorders: device.hideBorders === true, apps: [] }
let loaded = false // the list read from the database (until then, nothing is sent)
const listeners = new Set<() => void>()

function update(change: Partial<Settings>) {
  current = { ...current, ...change }
  listeners.forEach((listener) => listener())
  send()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useWindowLayout() {
  return useSyncExternalStore(subscribe, () => current)
}

export function setWindowLayoutOn(on: boolean) {
  write(KEY, { on, hideBorders: current.hideBorders })
  if (!on) setTaken([])
  update({ on })
}

// A tool (a Windhawk mod) may hide window borders: the 1–2 px a window keeps around it then look
// like a gap at the screen edge, so the corner shortcuts push them past it (window_layout.rs to_corner)
export function setHideBorders(hideBorders: boolean) {
  write(KEY, { on: current.on, hideBorders })
  update({ hideBorders })
}

// The shortcuts another app already has (window_layout.rs register_keys), by name: "save",
// "restore", "restoreAll", "home", "pageUp", "end", "pageDown". Memory only.
let takenKeys: string[] = []

function setTaken(keys: string[]) {
  takenKeys = keys
  listeners.forEach((listener) => listener())
}

export function useTakenKeys() {
  return useSyncExternalStore(subscribe, () => takenKeys)
}

// Settings → Window Layout opened: the taken ones are tried again (the other app may have let go)
export function retryTakenKeys() {
  if (isPcApp() && current.on) invoke('window_layout_retry_keys').catch(console.error)
}

export function changeWindowApp(id: string, change: Partial<WindowApp>) {
  void saveApps(current.apps.map((app) => (app.id === id ? { ...app, ...change } : app)))
}

export function deleteWindowApp(id: string) {
  void saveApps(current.apps.filter((app) => app.id !== id))
}

async function saveApps(apps: WindowApp[]) {
  update({ apps })
  const change = { value: apps, updatedAt: Date.now() }
  if (!(await db.settings.update(SETTING, change))) await db.settings.put({ name: SETTING, ...change })
  changed()
}

let sentZoom = 0 // SyncR's scale in the last config (the icon sizes follow it)

// The pictures stay here: Rust only gets which sizes each app has
function send() {
  if (!isPcApp() || !loaded) return
  sentZoom = currentZoom()
  const apps = current.apps.map(({ icons, ...app }) => ({ ...app, iconSizes: Object.keys(icons).map(Number) }))
  const iconSizes = Object.values(ICON_SIZES).map((size) => size * sentZoom)
  invoke('window_layout_config', { config: { on: current.on, hideBorders: current.hideBorders, apps, words: badgeWords(), iconSizes } }).catch(console.error)
}

// Settings opened: SyncR's scale may have changed since, so the icons wanted are other sizes
export function checkIconSizes() {
  if (currentZoom() !== sentZoom) send()
}

// The icon to draw at size (page pixels): the one saved at exactly that many screen pixels (the
// same sum as window_layout.rs wanted_sizes), else the closest bigger, else the biggest
export function iconFor(app: WindowApp, size: number): string | undefined {
  const wanted = Math.round(size * currentZoom() * window.devicePixelRatio)
  const sizes = Object.keys(app.icons).map(Number).sort((a, b) => a - b)
  const best = sizes.includes(wanted) ? wanted : (sizes.find((saved) => saved > wanted) ?? sizes.at(-1))
  return best === undefined ? undefined : app.icons[best]
}

// An icon's pixels from Rust (red green blue alpha, base64) as a PNG data URL
interface Icon {
  size: number
  pixels: string
}

function pngs(icons: Icon[]): Record<string, string> {
  const found: Record<string, string> = {}
  for (const { size, pixels } of icons) {
    const bytes = Uint8ClampedArray.from(atob(pixels), (c) => c.charCodeAt(0))
    if (bytes.length !== size * size * 4) continue
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = size
    canvas.getContext('2d')?.putImageData(new ImageData(bytes, size, size), 0, 0)
    found[size] = canvas.toDataURL('image/png') // i18n-ok
  }
  return found
}

// The badge's words after a shortcut (window_layout.rs: "✓ Saved · Discord", "✓ Bottom left · Discord", "✓ Put back · 3
// windows"). Only 1 window takes the singular: 0 has its own words.
const badgeWords = () => ({
  saved: t('Saved|window badge'),
  putBack: t('Put back|window badge'),
  notSaved: t('Not saved|window badge'),
  turnedOff: t('Turned off|window badge'),
  screenNotConnected: t('Screen not connected'),
  noneOpen: t('No saved window open'),
  oneWindow: t('{n} window'),
  windows: t('{n} windows'),
  bottomLeft: t('Bottom left|window badge'),
  bottomRight: t('Bottom right|window badge'),
  topLeft: t('Top left|window badge'),
  topRight: t('Top right|window badge'),
  admin: t('Can’t move: runs as administrator'),
})

// What was saved, without anything broken (an older or newer version)
function validApps(value: unknown): WindowApp[] {
  if (!Array.isArray(value)) return []
  return value
    .filter((app) => typeof app?.id === 'string' && typeof app.exe === 'string' && typeof app.place?.screen === 'string')
    .map(upgraded)
}

// Saved before step 1d (2026-12-14): "size only" became the Position and Size switches, and a typed
// title (matched when not empty) the "Match the title" switch, the box filled in with the title
// when it was saved
function upgraded(app: WindowApp & { sizeOnly?: boolean }): WindowApp {
  const { sizeOnly, ...rest } = app
  const title = typeof app.title === 'string' ? app.title.trim() : ''
  const savedTitle = typeof app.savedTitle === 'string' ? app.savedTitle : ''
  return {
    ...rest,
    title: title || savedTitle,
    matchTitle: typeof app.matchTitle === 'boolean' ? app.matchTitle : title !== '',
    exactTitle: app.exactTitle === true,
    savedTitle,
    position: typeof app.position === 'boolean' ? app.position : !sizeOnly,
    size: typeof app.size === 'boolean' ? app.size : true,
    remember: app.remember === true, // before step 2: all fixed
    icons: validIcons(app.icons),
  }
}

// Saved before step 1e (2026-12-15): no icons (filled when the app's window next opens)
function validIcons(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object') return {}
  return Object.fromEntries(Object.entries(value).filter(([size, url]) => Number(size) > 0 && typeof url === 'string' && url.startsWith('data:image/png'))) // i18n-ok
}

// Not turned off (both switches off: kept in the list, its windows left alone)
export const appOn = (app: WindowApp) => app.position || app.size

// What Ctrl+Alt+S sends (window_layout.rs Saved)
interface Saved {
  id: string | null
  exe: string
  name: string
  title: string
  place: WindowPlace
  icons: Icon[] // at every size wanted now (taken again: the app may have a new icon)
}

function saved({ id, exe, name, title, place, icons: taken }: Saved) {
  const icons = pngs(taken)
  const known = id ? current.apps.find((app) => app.id === id) : undefined
  // Saved again: the box follows the new title, unless it's being matched
  const box = (app: WindowApp) => (app.matchTitle ? app.title : title)
  if (known) return void saveApps(current.apps.map((app) => (app === known ? { ...app, name, title: box(app), savedTitle: title, place, icons } : app)))
  const app: WindowApp = { id: crypto.randomUUID(), exe, name, title, matchTitle: false, exactTitle: false, savedTitle: title, position: true, size: true, remember: false, place, icons }
  void saveApps([...current.apps, app])
}

// A "Where I left it" window was moved, sized or closed (window_layout.rs send_place)
function moved({ id, place }: { id: string; place: WindowPlace }) {
  if (!current.apps.some((app) => app.id === id && app.remember)) return
  void saveApps(current.apps.map((app) => (app.id === id ? { ...app, place } : app)))
}

// Sizes a saved app didn't have yet (window_layout.rs fill_icons). Sizes no longer wanted (an old
// scale's) are dropped, so they don't pile up in the synced list.
function moreIcons({ id, icons, wanted }: { id: string; icons: Icon[]; wanted: number[] }) {
  const added = pngs(icons)
  if (Object.keys(added).length === 0) return
  const kept = (app: WindowApp) => Object.fromEntries(Object.entries({ ...app.icons, ...added }).filter(([size]) => wanted.includes(Number(size))))
  void saveApps(current.apps.map((app) => (app.id === id ? { ...app, icons: kept(app) } : app)))
}

// Main window, once the database is open (main.tsx): follows the list, also when sync brings it.
// Also in the dev server, to try Settings in the pane (nothing is sent there).
export function followWindowLayout() {
  if (!isPcApp() && !import.meta.env.DEV) return
  liveQuery(() => db.settings.get(SETTING)).subscribe((row) => {
    loaded = true
    update({ apps: validApps(row?.value) })
  })
  if (isPcApp()) {
    void listen<Saved>('window-layout-saved', (event) => saved(event.payload))
    void listen<{ id: string; place: WindowPlace }>('window-layout-moved', (event) => moved(event.payload))
    void listen<{ id: string; icons: Icon[]; wanted: number[] }>('window-layout-icons', (event) => moreIcons(event.payload))
    void listen<string[]>('window-layout-taken', (event) => setTaken(current.on ? event.payload : []))
  }
  onLanguageChange(send)
}
