import { useSyncExternalStore } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { isLocked } from './appLock'
import { t } from './i18n'
import { read, write } from './localState'
import { isPcApp } from './platform'

// The shortcuts you can change in Settings → Shortcuts (user, 2026-12-23; ShortcutRow.tsx): their
// keys now, new keys checked before they're kept, and the ones that work in SyncR's window; those
// that work anywhere in Windows are held by hotkeys.rs, which gets their keys from here. Kept on this device, never synced: which keys are free depends on the PC's other apps.

export interface Keys {
  ctrl: boolean
  alt: boolean
  shift: boolean
  code: number // Windows' number for the key (keyCode); 0: any key that types `name`
  name: string // as written in a box: "N", "Home", "," (keyName() puts it in the page's language)
  char?: string // what it typed when it was chosen, Shift included ("?" for Shift and ",")
  anyShift?: boolean // Shift doesn't matter
}

const keys = (mods: string, name: string, code = 0): Keys => ({
  ctrl: mods.includes('C'), // i18n-ok
  alt: mods.includes('A'), // i18n-ok
  shift: mods.includes('S'), // i18n-ok
  code,
  name,
})

const DEFAULTS = {
  // In SyncR's window. By what the key types: "," and "/" aren't on the same key everywhere, and
  // "/" needs Shift on a French keyboard
  settings: keys('C', ','),
  shortcuts: { ...keys('C', '/'), anyShift: true },
  search: keys('CS', 'F', 70),
  // Anywhere in Windows
  quickCard: keys('CA', 'N', 78),
  lock: keys('CA', 'L', 76),
  saveWindow: keys('CA', 'S', 83),
  restoreWindow: keys('CA', 'R', 82),
  restoreAll: keys('CAS', 'R', 82),
  topLeft: keys('CA', 'Home', 36), // i18n-ok
  topRight: keys('CA', 'PgUp', 33),
  bottomLeft: keys('CA', 'End', 35), // i18n-ok
  bottomRight: keys('CA', 'PgDn', 34),
  blackScreen: keys('CAS', 'B', 66),
  videoLink: keys('CAS', 'V', 86),
  sendToPhone: keys('CA', 'C', 67),
  unfoldOverlay: keys('CA', 'F', 70),
  hideOverlay: keys('CAS', 'F', 70),
  gameCoach: keys('CA', 'T', 84),
  markMoment: keys('CA', 'M', 77),
  switchLanguage: null, // no keys until you choose some (user, 2026-12-23)
} satisfies Record<string, Keys | null>

export type ShortcutId = keyof typeof DEFAULTS
const IDS = Object.keys(DEFAULTS) as ShortcutId[]
const IN_SYNCR: ShortcutId[] = ['settings', 'shortcuts', 'search']
export const CORNERS: ShortcutId[] = ['topLeft', 'topRight', 'bottomLeft', 'bottomRight'] // in the order they're shown, 2 × 2

export function shortcutName(id: ShortcutId) {
  switch (id) {
    case 'settings': return t('Settings')
    case 'shortcuts': return t('Keyboard shortcuts')
    case 'search': return t('Search notes')
    case 'quickCard': return t('Quick card')
    case 'lock': return t('Lock SyncR')
    case 'saveWindow': return t('Save the window in front')
    case 'restoreWindow': return t('Put it back')
    case 'restoreAll': return t('Put back every saved window')
    case 'blackScreen': return t('Black screen')
    case 'videoLink': return t('Add a copied video link')
    case 'sendToPhone': return t('Send the copied text to the phone')
    case 'unfoldOverlay': return t('Unfold the performance overlay')
    case 'hideOverlay': return t('Hide the performance overlay')
    case 'gameCoach': return t('Open or close the game coach')
    case 'markMoment': return t('Mark a moment in a game')
    case 'switchLanguage': return t('Switch the keyboard language')
    default: return t('Move it to a corner')
  }
}

export function cornerName(id: ShortcutId) {
  switch (id) {
    case 'topLeft': return t('Top left')
    case 'topRight': return t('Top right')
    case 'bottomLeft': return t('Bottom left')
    default: return t('Bottom right')
  }
}

// ---------- Their keys now ----------

const KEY = 'syncr.shortcuts'
type Changed = Partial<Record<ShortcutId, Keys | null>> // null: turned off; absent: the default keys
let changed: Changed = read<Changed>(KEY, {})
const listeners = new Set<() => void>()

function save(next: Changed) {
  changed = next
  write(KEY, changed)
  listeners.forEach((listener) => listener())
  send()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export const useChangedShortcuts = () => useSyncExternalStore(subscribe, () => changed)
export const onShortcutsChange = subscribe

export const defaultKeys = (id: ShortcutId): Keys | null => DEFAULTS[id]
export const shortcutKeys = (id: ShortcutId): Keys | null => (changed[id] === undefined ? DEFAULTS[id] : changed[id])

export function setShortcut(id: ShortcutId, next: Keys | null) {
  const all = { ...changed, [id]: next }
  const first = defaultKeys(id)
  if (next ? same(first, next) : !first) delete all[id] // its default: nothing to put back
  save(all)
}

// Back to their default keys. Another shortcut has one of them now: nothing changes, and why is returned
export function resetShortcut(...ids: ShortcutId[]) {
  const next = { ...changed }
  for (const id of ids) {
    const first = defaultKeys(id)
    const other = first && usedBy(ids, first)
    if (other) return alreadyUsed(first, other)
    delete next[id]
  }
  save(next)
  return ''
}

export const resetShortcuts = () => save({})

// ---------- As text ----------

// The names that change with the page's language, or that keyboards write in their own way
function keyName({ code, name }: Keys) {
  switch (code) {
    case 32: return t('Space|key')
    case 33: return t('PgUp|key')
    case 34: return t('PgDn|key')
    case 35: return t('End|key')
    case 36: return t('Home|key')
    case 45: return t('Insert|key')
    case 46: return t('Delete|key')
    default: return name
  }
}

export function keysText(keys: Keys) {
  return [...heldText(keys), keyName(keys)].join('+')
}

export function heldText({ ctrl, alt, shift }: { ctrl: boolean; alt: boolean; shift: boolean }) {
  return [ctrl && 'Ctrl', alt && 'Alt', shift && t('Shift|key')].filter((part): part is string => !!part) // i18n-ok
}

// For a menu's right side; nothing while it's turned off
export function shortcutText(id: ShortcutId) {
  const now = shortcutKeys(id)
  return now ? keysText(now) : undefined
}

// The same for a text that stays on screen, as its keys can change under it. Turned off: it needs
// other words
export function useShortcutText(id: ShortcutId) {
  useChangedShortcuts()
  return shortcutText(id)
}

// ---------- Choosing new keys ----------

// What the keyboard writes on each key, without Shift ("é" on a French 2), asked when a box starts waiting
let written: { get(code: string): string | undefined } | undefined
type WithKeyboard = Navigator & { keyboard?: { getLayoutMap(): Promise<typeof written> } }

const NAMES: Record<number, string> = {
  19: 'Pause', 32: 'Space', 33: 'PgUp', 34: 'PgDn', 35: 'End', 36: 'Home', 37: '←', 38: '↑', 39: '→', 40: '↓', 45: 'Insert', 46: 'Delete', // i18n-ok
  106: 'Num *', 107: 'Num +', 109: 'Num -', 110: 'Num .', 111: 'Num /', // i18n-ok
}

function nameOf(e: KeyboardEvent) {
  const code = e.keyCode
  if ((code >= 48 && code <= 57) || (code >= 65 && code <= 90)) return String.fromCharCode(code)
  if (code >= 96 && code <= 105) return `Num ${code - 96}` // i18n-ok
  if (code >= 112 && code <= 135) return `F${code - 111}`
  if (NAMES[code]) return NAMES[code]
  // The keys whose sign depends on the keyboard (",", ";", "é"…)
  if ((code >= 186 && code <= 192) || (code >= 219 && code <= 223) || code === 226) return (written?.get(e.code) ?? e.key).toUpperCase()
  return ''
}

const isF = (code: number) => code >= 112 && code <= 135
const moves = (code: number) => (code >= 33 && code <= 40) || code === 45 || code === 46

// The keys just pressed for this shortcut, or why they can't be used
export function checkKeys(id: ShortcutId, e: KeyboardEvent): { keys: Keys } | { refused: string } {
  const name = nameOf(e)
  if (e.metaKey) return { refused: t('Windows keeps the shortcuts with its own key.') }
  if (!name) return { refused: t('This key can’t be used.') }
  // AltGr is Ctrl+Alt for Windows: its signs couldn't be typed any more
  if (e.getModifierState('AltGraph') && (e.key.length === 1 || e.key === 'Dead')) {
    return { refused: e.key === 'Dead' ? t('These keys type an accent on your keyboard.') : t('These keys type {sign} on your keyboard.', { sign: e.key }) }
  }
  const { altKey: alt, shiftKey: shift, ctrlKey: ctrl, keyCode: code } = e
  const pressed: Keys = { ctrl, alt, shift, code, name, ...(e.key.length === 1 && { char: e.key }) }
  const inSyncr = IN_SYNCR.includes(id)
  if (!isF(code) && (inSyncr ? !ctrl && !alt : Number(ctrl) + Number(alt) + Number(shift) < 2)) {
    return { refused: inSyncr ? t('Use Ctrl or Alt with a key, or F1 to F24.') : t('Use two of Ctrl, Alt and Shift with a key, or F1 to F24.') }
  }
  if (alt && !ctrl && (code === 115 || code === 32)) return { refused: t('Windows keeps {keys} for itself.', { keys: keysText(pressed) }) }
  // Chosen on one language, it would be another key on the next: no way back with the same keys
  if (id === 'switchLanguage' && moving.includes(code)) return { refused: t('This key changes place from one language to the other.') }
  if (moves(code) && !alt) return { refused: t('{keys} is used in text.', { keys: keysText(pressed) }) }
  const other = usedBy([id], pressed)
  return other ? { refused: alreadyUsed(pressed, other) } : { keys: pressed }
}

const alreadyUsed = (keys: Keys, name: string) => t('{keys} is already used by “{name}”.', { keys: keysText(keys), name })

function usedBy(ids: ShortcutId[], wanted: Keys) {
  const other = IDS.find((other) => !ids.includes(other) && same(shortcutKeys(other), wanted))
  return other ? shortcutName(other) : builtIn(wanted)
}

function same(a: Keys | null, b: Keys) {
  if (!a || a.ctrl !== b.ctrl || a.alt !== b.alt) return false
  if (a.shift !== b.shift && !a.anyShift && !b.anyShift) return false
  if (a.code && b.code) return a.code === b.code
  const signs = (keys: Keys) => [keys.name, keys.char].map((sign) => sign?.toLowerCase())
  return signs(a).some((sign) => sign !== undefined && signs(b).includes(sign))
}

// The shortcuts that can't be changed
function builtIn({ ctrl, alt, shift, name }: Keys) {
  if (!ctrl || alt) return ''
  switch (shift ? `Shift+${name}` : name) { // i18n-ok
    case 'F': return t('Find in the note')
    case 'Z': return t('Undo')
    case 'Y': case 'Shift+Z': return t('Redo') // i18n-ok
    case 'B': return t('Bold')
    case 'I': return t('Italic')
    case 'U': return t('Underline')
    case 'A': return t('Select all')
    case 'C': return t('Copy')
    case 'X': return t('Cut')
    case 'V': return t('Paste')
    case 'Shift+S': return t('Strikethrough') // i18n-ok
    case 'Shift+V': return t('Paste keeping the dashes') // i18n-ok
    default: return ''
  }
}

// ---------- While a box waits for keys ----------

// SyncR's own shortcuts do nothing meanwhile, or pressing one would run it
let waiting = 0

// Gives how to stop waiting. held: the chosen keys are still down, so it stops once they're let
// go: held a bit longer, they would already run the shortcut
export function waitForKeys() {
  waiting++
  if (waiting === 1) send()
  void (navigator as WithKeyboard).keyboard?.getLayoutMap().then((map) => (written = map)).catch(() => {})
  const stop = () => {
    window.removeEventListener('keyup', stop, true)
    window.removeEventListener('blur', stop)
    waiting--
    if (waiting === 0) send()
  }
  return (held = false) => {
    if (!held) return stop()
    window.addEventListener('keyup', stop, true)
    window.addEventListener('blur', stop)
  }
}

// Keys another app has never get here (Windows gives them to that app): hotkeys.rs tells
const refusals = new Set<() => void>()

export function onKeysRefused(listener: () => void) {
  refusals.add(listener)
  return () => {
    refusals.delete(listener)
  }
}

// ---------- Anywhere in Windows (hotkeys.rs) ----------

let started = false // the main window of the PC app
let taken: ShortcutId[] = [] // not working: another app has their keys
let moving: number[] = [] // the keys that aren't in the same place in all of Windows' keyboard languages (A and Q…)

function send() {
  if (!started) return
  const keys = Object.fromEntries(IDS.filter((id) => !IN_SYNCR.includes(id) && shortcutKeys(id)).map((id) => [id, shortcutKeys(id)]))
  invoke<number[]>('shortcut_keys', { keys, waiting: waiting > 0 }).then((codes) => (moving = codes), console.error)
}

// Main window only (main.tsx)
export function startShortcuts() {
  if (!isPcApp()) return
  void listen('shortcut-refused', () => refusals.forEach((listener) => listener()))
  void listen<ShortcutId[]>('shortcuts-taken', ({ payload }) => {
    taken = payload
    listeners.forEach((listener) => listener())
  }).finally(() => {
    started = true
    send()
  })
}

// Nothing either while another app has the keys
export const workingShortcutText = (id: ShortcutId) => (taken.includes(id) ? undefined : shortcutText(id))

export const useTakenShortcuts = () => useSyncExternalStore(subscribe, () => taken)

// A page showing some of them opened: tried again, the other app may have let go. Each row asks
// (ShortcutRow.tsx), so it's sent once for all of them.
let retrying = false
export function retryTakenShortcuts() {
  if (retrying || !taken.length) return
  retrying = true
  queueMicrotask(() => {
    retrying = false
    send()
  })
}

// ---------- In SyncR's window ----------

export function pressed(id: ShortcutId, e: KeyboardEvent) {
  const now = shortcutKeys(id)
  if (!now || waiting || now.ctrl !== e.ctrlKey || now.alt !== e.altKey || e.metaKey) return false
  if (now.shift !== e.shiftKey && !now.anyShift) return false
  return now.code ? now.code === e.keyCode : now.name === e.key
}

// Before the page's own keys: the editor has a few more than the ones listed in Settings
export function onShortcut(id: ShortcutId, run: () => void) {
  const onKey = (e: KeyboardEvent) => {
    if (isLocked() || !pressed(id, e)) return
    e.preventDefault()
    e.stopPropagation()
    run()
  }
  window.addEventListener('keydown', onKey, true)
  return () => window.removeEventListener('keydown', onKey, true)
}
