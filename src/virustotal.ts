import { useSyncExternalStore } from 'react'
import { invoke } from './invoke'
import { listen } from '@tauri-apps/api/event'
import { isLocked, onLockChange } from './appLock'
import { subscribe as onLanguageChange, t } from './i18n'
import { read, write } from './localState'
import { isPcApp } from './platform'
import { VIRUSTOTAL_SECRET, getSecret, setSecret } from './secrets'
import { setVirusTotalListShown } from './virustotalCards'

// The VirusTotal module (PC), the main window's side: its settings (Settings → VirusTotal), the
// user's key, and "Analyze with VirusTotal" in Explorer's menu. The lookup, the upload and the small
// window are in Rust (virustotal.rs) and virustotalWindow.tsx.
// Kept on this PC, never synced. Off by default.

export interface VirusTotalSettings {
  on: boolean
  upload: boolean // "Files it doesn't know": asked each time (true), or never uploaded
}

const KEY = 'syncr.virustotal'
const DEFAULTS: VirusTotalSettings = { on: false, upload: true }

// menuFailed: Windows refused the change in Explorer's menu
type State = VirusTotalSettings & { hasKey: boolean; menuFailed: boolean }

let current: State = { ...DEFAULTS, ...read<Partial<VirusTotalSettings>>(KEY, {}), hasKey: false, menuFailed: false }
let started = false
const listeners = new Set<() => void>()

function update(change: Partial<State>) {
  current = { ...current, ...change }
  listeners.forEach((listener) => listener())
}

export function saveVirusTotal(change: Partial<VirusTotalSettings>) {
  update(change)
  write(KEY, { on: current.on, upload: current.upload })
  send()
  if ('on' in change) updateMenu()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useVirusTotal() {
  return useSyncExternalStore(subscribe, () => current)
}

// What VirusTotal gives: 64 letters and digits (Rust refuses anything else too)
export const isKey = (text: string) => /^[0-9a-f]{64}$/i.test(text)

// null removes it. false: it's only in memory, gone at the next start.
export function saveKey(key: string | null) {
  const saved = setSecret(VIRUSTOTAL_SECRET, key)
  update({ hasKey: key !== null })
  send()
  return saved
}

// None while SyncR is locked: a file from Explorer waits for the unlock
function send() {
  if (!started) return
  const config = isLocked() ? null : { on: current.on, key: getSecret(VIRUSTOTAL_SECRET), upload: current.upload }
  invoke('virustotal_config', { config }).catch(console.error)
}

// One after the other: turned on then off quickly, the last one has the say
let menuWork = Promise.resolve()
function updateMenu() {
  if (!started) return
  menuWork = menuWork.then(async () => {
    try {
      await invoke('virustotal_menu', { name: current.on ? t('Analyze with VirusTotal') : null })
      if (current.menuFailed) update({ menuFailed: false })
    } catch (error) {
      console.error('VirusTotal: Explorer’s menu', error) // i18n-ok: only logged
      update({ menuFailed: true })
    }
  })
}

// Main window only (main.tsx), once unlocked. The menu item is written again at each start: SyncR may
// have moved, or its language changed.
export function startVirusTotal() {
  if (!isPcApp()) return
  started = true
  update({ hasKey: getSecret(VIRUSTOTAL_SECRET) !== null })
  onLockChange(send)
  onLanguageChange(() => current.on && updateMenu())
  // A page that crashed or reloaded with Settings' list open never said it was gone (VirusTotalFiles.tsx)
  setVirusTotalListShown(false)
  send()
  if (current.on) updateMenu()
}

// "Open settings" in its window (virustotal.rs). App listens.
export function listenVirusTotalOpen(open: () => void) {
  if (!isPcApp()) return () => {}
  const stop = listen('virustotal-open', open)
  return () => void stop.then((unlisten) => unlisten())
}
