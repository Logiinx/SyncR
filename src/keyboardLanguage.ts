import { useSyncExternalStore } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { read, write } from './localState'
import { isPcApp } from './platform'

// Keyboard language module (PC, Settings → Keyboard language): each time the keyboard language
// changes, a small "FR" / "EN" badge shows for a moment (where and how big: Alerts → Badges,
// badge.ts). Kept on this device, never synced. The work is in Rust (keyboard_language.rs): this
// sends it on or off, at start and on every change.

export interface KeyboardLanguageSettings {
  on: boolean
}

const KEY = 'syncr.keyboardLanguage'

let current: KeyboardLanguageSettings = { on: read<Partial<KeyboardLanguageSettings>>(KEY, {}).on === true }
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
  invoke('keyboard_language_config', { config: { on: current.on } }).catch(console.error)
}

// Main window only (main.tsx), once at start
export function startKeyboardLanguage() {
  if (current.on) send()
}
