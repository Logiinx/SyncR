import { useSyncExternalStore } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { read, write } from './localState'
import { isPcApp } from './platform'
import type { PopupCorner } from './desktop'
import type { StripSize } from './hardware'

// Keyboard language module (PC, Settings → Keyboard language): each time the keyboard language
// changes, a small "FR" / "EN" badge shows for a moment in a corner of a screen. Kept on this
// device, never synced (the screens are this PC's). The badge itself is in Rust
// (keyboard_language.rs): this sends it the settings, at start and on every change.

export interface KeyboardLanguageSettings {
  on: boolean
  screen: string | null // the chosen monitor's device path (stays the same when Windows renumbers the screens); null = the main screen
  corner: PopupCorner
  follow: boolean // on the screen of the window you type in (the chosen corner), instead of the chosen screen
  size: StripSize // the mockup's three sizes (keyboard_language.rs)
}

const KEY = 'syncr.keyboardLanguage'
const DEFAULTS: KeyboardLanguageSettings = { on: false, screen: null, corner: 'bottom-right', follow: false, size: 'small' }

let current: KeyboardLanguageSettings = { ...DEFAULTS, ...read<Partial<KeyboardLanguageSettings>>(KEY, {}) }
const listeners = new Set<() => void>()

export function saveKeyboardLanguage(change: Partial<KeyboardLanguageSettings>) {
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

export function useKeyboardLanguage() {
  return useSyncExternalStore(subscribe, () => current)
}

function send() {
  if (!isPcApp()) return
  const { on, screen, corner, follow, size } = current
  invoke('keyboard_language_config', { config: { on, screen, corner, follow, size } }).catch(console.error)
}

// Main window only (main.tsx), once at start
export function startKeyboardLanguage() {
  if (current.on) send()
}
