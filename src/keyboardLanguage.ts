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
  const colors = badgeColors()
  sentColors = JSON.stringify(colors)
  invoke('keyboard_language_config', { config: { on, screen, corner, follow, size, colors } }).catch(console.error)
}

// The badge follows Appearance → Background (gray, Black, OLED): the colors of SyncR's menus and
// windows, as [red, green, blue]. A canvas turns any CSS color into #rrggbb.
let sentColors = ''
function badgeColors() {
  const css = getComputedStyle(document.documentElement)
  const context = document.createElement('canvas').getContext('2d')
  const rgb = (name: string) => {
    if (!context) return undefined
    context.fillStyle = '#000'
    context.fillStyle = css.getPropertyValue(name).trim()
    const hex = String(context.fillStyle)
    return /^#[0-9a-f]{6}$/i.test(hex) ? [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)) : undefined
  }
  const [background, border, text] = [rgb('--bg-overlay'), rgb('--border-strong'), rgb('--text')]
  return background && border && text ? { background, border, text } : null
}

// Main window only (main.tsx), once at start. Background changed (a class on the page): the new
// colors go to the badge.
export function startKeyboardLanguage() {
  if (current.on) send()
  new MutationObserver(() => {
    if (current.on && JSON.stringify(badgeColors()) !== sentColors) send()
  }).observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
}
