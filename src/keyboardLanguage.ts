import { useSyncExternalStore } from 'react'
import { liveQuery } from 'dexie'
import { invoke } from '@tauri-apps/api/core'
import { ICON_SIZES, pngs, validIcons, type Icon, type Icons } from './appIcons'
import { currentZoom } from './appearance'
import { changed, db } from './db'
import { capitalize, locale } from './i18n'
import { read, write } from './localState'
import { isPcApp } from './platform'

// Keyboard language module (PC, Settings → Keyboard language). The work is in Rust
// (keyboard_language.rs), two separate things:
// - each time the keyboard language changes, a small "FR" / "EN" badge shows for a moment (where and
//   how big: Alerts → Badges, badge.ts)
// - a language for each app: turned on when you go to one of the list's apps, leaving it brings back
//   the language from before
// On or off stays on this device; the list is a synced setting, a backup for a new PC or a Windows
// reinstall (the phone ignores it), like Window Layout's.

// A language set up in Windows
export interface KeyboardLanguage {
  layout: number // Windows' number for it: its last 4 hex digits are the language, the first 4 the keys
  name: string // "fr-FR"
}

export interface LanguageApp {
  id: string
  exe: string // the program's file name, "Discord.exe"
  name: string // its own name, "Discord"
  title: string // the title to match (filled in with the window's title when added)
  matchTitle: boolean // off: any title
  exactTitle: boolean // the whole title, else a part of it
  savedTitle: string // the window's title when added (shown in the ⓘ)
  on: boolean // off: as if it wasn't in the list
  language: KeyboardLanguage
  icons: Icons
}

// An app open now, to add
export interface OpenApp {
  exe: string
  name: string
  title: string
  icons: Icons
}

interface Settings {
  on: boolean // the badge
  appsOn: boolean // a language for each app
  apps: LanguageApp[]
}

const KEY = 'syncr.keyboardLanguage' // on and appsOn, this device
const SETTING = 'keyboardlanguage' // the list (lower case: Dropbox lists file names in lower case)

const device = read<{ on?: boolean; appsOn?: boolean }>(KEY, {})
let current: Settings = { on: device.on === true, appsOn: device.appsOn === true, apps: [] }
const listeners = new Set<() => void>()

function update(change: Partial<Settings>) {
  current = { ...current, ...change }
  listeners.forEach((listener) => listener())
  send()
}

export function saveKeyboardLanguage(change: { on?: boolean; appsOn?: boolean }) {
  write(KEY, { on: current.on, appsOn: current.appsOn, ...change })
  update(change)
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useKeyboardLanguage() {
  return useSyncExternalStore(subscribe, () => current)
}

function send() {
  if (!isPcApp()) return
  const apps = current.appsOn
    ? current.apps.map(({ id, exe, title, matchTitle, exactTitle, on, language }) => ({ id, exe, title, matchTitle, exactTitle, on, layout: language.layout }))
    : []
  invoke('keyboard_language_config', { config: { badge: current.on, apps } }).catch(console.error)
}

async function saveApps(apps: LanguageApp[]) {
  update({ apps })
  const change = { value: apps, updatedAt: Date.now() }
  if (!(await db.settings.update(SETTING, change))) await db.settings.put({ name: SETTING, ...change })
  changed()
}

export function changeLanguageApp(id: string, change: Partial<LanguageApp>) {
  void saveApps(current.apps.map((app) => (app.id === id ? { ...app, ...change } : app)))
}

export function deleteLanguageApp(id: string) {
  void saveApps(current.apps.filter((app) => app.id !== id))
}

// Added at the end of the list; gives its id. In the list already for any title: this one starts
// with its window's title, or it would do nothing.
export function addLanguageApp({ exe, name, title, icons }: OpenApp, language: KeyboardLanguage) {
  const id = crypto.randomUUID()
  const matchTitle = current.apps.some((app) => app.exe.toLowerCase() === exe.toLowerCase() && !app.matchTitle)
  void saveApps([...current.apps, { id, exe, name, title, matchTitle, exactTitle: false, savedTitle: title, on: true, language, icons }])
  return id
}

// Windows' languages and the apps open now, by name. Also takes the icon sizes a listed app doesn't
// have yet (SyncR's scale or a screen changed), if it's open; sizes no longer needed are dropped.
export async function readOpenApps(): Promise<{ languages: KeyboardLanguage[]; apps: OpenApp[] }> {
  const open = await invoke<{ languages: KeyboardLanguage[]; apps: (Omit<OpenApp, 'icons'> & { icons: Icon[] })[]; wanted: number[] }>(
    'keyboard_language_apps', { sizes: [ICON_SIZES.list * currentZoom()] },
  )
  const apps = open.apps.map((app) => ({ ...app, icons: pngs(app.icons) })).sort((a, b) => a.name.localeCompare(b.name, locale()))
  let filled = false
  const list = current.apps.map((app) => {
    const icons = apps.find((other) => other.exe === app.exe && other.name === app.name)?.icons
    if (!icons || open.wanted.every((size) => app.icons[size])) return app
    filled = true
    return { ...app, icons }
  })
  if (filled) void saveApps(list)
  return { languages: open.languages, apps }
}

// The language of a listed app among Windows' own (as keyboard_language.rs installed): the same keys,
// else the same language with other keys. None: not set up on this PC.
export function installedLanguage(languages: KeyboardLanguage[], wanted: KeyboardLanguage) {
  return languages.find(({ layout }) => layout === wanted.layout) ?? languages.find(({ layout }) => (layout & 0xffff) === (wanted.layout & 0xffff))
}

// "French", with its country when two of the languages would read the same ("English (United States)"),
// or a number for the same one twice with other keys ("French 2")
export function languageName({ name, layout }: KeyboardLanguage, among: KeyboardLanguage[] = []) {
  const names = new Intl.DisplayNames([locale()], { type: 'language', languageDisplay: 'standard' })
  const plain = (tag: string) => tag.split('-')[0]
  const twins = among.some((other) => other.name !== name && plain(other.name) === plain(name))
  const place = among.filter((other) => other.name === name).findIndex((other) => other.layout === layout)
  const number = place > 0 ? ` ${place + 1}` : ''
  try {
    return capitalize(names.of(twins ? name : plain(name)) ?? name) + number
  } catch {
    return name + number // not a name the browser knows
  }
}

// What was saved, without anything broken (an older or newer version)
function validApps(value: unknown): LanguageApp[] {
  if (!Array.isArray(value)) return []
  return value
    .filter((app) => typeof app?.id === 'string' && typeof app.exe === 'string' && typeof app.language?.layout === 'number' && typeof app.language.name === 'string')
    .map((app) => ({
      id: app.id,
      exe: app.exe,
      name: typeof app.name === 'string' ? app.name : app.exe,
      title: typeof app.title === 'string' ? app.title : '',
      matchTitle: app.matchTitle === true,
      exactTitle: app.exactTitle === true,
      savedTitle: typeof app.savedTitle === 'string' ? app.savedTitle : '',
      on: app.on !== false,
      language: { layout: app.language.layout, name: app.language.name },
      icons: validIcons(app.icons),
    }))
}

// Main window only (main.tsx), once at start: the badge
export function startKeyboardLanguage() {
  if (current.on) send()
}

// Main window, once the database is open (main.tsx): follows the list, also when sync brings it
export function followLanguageApps() {
  if (!isPcApp()) return
  liveQuery(() => db.settings.get(SETTING)).subscribe((row) => update({ apps: validApps(row?.value) }))
}
