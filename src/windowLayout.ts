import { useSyncExternalStore } from 'react'
import { liveQuery } from 'dexie'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { changed, db } from './db'
import { read, write } from './localState'
import { isPcApp } from './platform'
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
  place: WindowPlace
}

interface Settings {
  on: boolean
  apps: WindowApp[]
}

const KEY = 'syncr.windowLayout' // on or off, this device
const SETTING = 'windowlayout' // the list (lower case: Dropbox lists file names in lower case)

let current: Settings = { on: read<{ on?: boolean }>(KEY, {}).on === true, apps: [] }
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
  write(KEY, { on })
  update({ on })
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

function send() {
  if (!isPcApp() || !loaded) return
  invoke('window_layout_config', { config: { on: current.on, apps: current.apps, words: badgeWords() } }).catch(console.error)
}

// The badge's words after a shortcut (window_layout.rs: "✓ Saved · Discord", "✓ Put back · 3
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
  }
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
}

function saved({ id, exe, name, title, place }: Saved) {
  const known = id ? current.apps.find((app) => app.id === id) : undefined
  // Saved again: the box follows the new title, unless it's being matched
  const box = (app: WindowApp) => (app.matchTitle ? app.title : title)
  if (known) return void saveApps(current.apps.map((app) => (app === known ? { ...app, name, title: box(app), savedTitle: title, place } : app)))
  const app: WindowApp = { id: crypto.randomUUID(), exe, name, title, matchTitle: false, exactTitle: false, savedTitle: title, position: true, size: true, place }
  void saveApps([...current.apps, app])
}

// Main window, once the database is open (main.tsx): follows the list, also when sync brings it.
// Also in the dev server, to try Settings in the pane (nothing is sent there).
export function followWindowLayout() {
  if (!isPcApp() && !import.meta.env.DEV) return
  liveQuery(() => db.settings.get(SETTING)).subscribe((row) => {
    loaded = true
    update({ apps: validApps(row?.value) })
  })
  if (isPcApp()) void listen<Saved>('window-layout-saved', (event) => saved(event.payload))
  onLanguageChange(send)
}
