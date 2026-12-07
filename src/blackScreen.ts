import { useSyncExternalStore } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { read, write } from './localState'
import { isPcApp } from './platform'

// Black screen module (PC, Settings → Black screen): covers the screens picked here with black,
// turned on and off by Ctrl+Alt+Shift+B anywhere in Windows. Kept on this device, never synced
// (the screens are this PC's). The black windows are in Rust (black_screen.rs).

export interface BlackScreenSettings {
  on: boolean // the module: the shortcut holds its keys only while it's on
  screens: string[] // the screens to cover, by the monitor's device path (stays the same when Windows renumbers them)
  picked: boolean // screens were picked once; until then, turning the module on picks every screen but the main one
  darkness: number // percent: 100 = pure black
  clickThrough: boolean // clicks go through the black to the windows under it
}

const KEY = 'syncr.blackScreen'
const DEFAULTS: BlackScreenSettings = { on: false, screens: [], picked: false, darkness: 100, clickThrough: false }
export const DARKNESS_MIN = 50
export const DARKNESS_MAX = 100
export const SHORTCUT = 'Ctrl+Alt+Shift+B' // i18n-ok: key names stay the same in every language

let current: BlackScreenSettings = { ...DEFAULTS, ...read<Partial<BlackScreenSettings>>(KEY, {}) }
const listeners = new Set<() => void>()

export function saveBlackScreen(change: Partial<BlackScreenSettings>) {
  current = { ...current, ...change }
  write(KEY, current)
  listeners.forEach((listener) => listener())
  send()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useBlackScreen() {
  return useSyncExternalStore(subscribe, () => current)
}

// Rust gets the settings at start and on every change: it holds the shortcut only while it's on
function send() {
  if (!isPcApp()) return
  const { on, screens, darkness, clickThrough } = current
  invoke('black_screen_config', { config: { on, screens, darkness, clickThrough } }).catch(console.error)
}

// Main window only (main.tsx), once at start
export function startBlackScreen() {
  if (current.on) send()
}
