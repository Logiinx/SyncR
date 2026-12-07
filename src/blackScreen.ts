import { useSyncExternalStore } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { read, write } from './localState'
import { isPcApp } from './platform'
import { animationsOn } from './animations'

// Black screen module (PC, Settings → Black screen): covers the screens picked here with black,
// turned on and off by Ctrl+Alt+Shift+B anywhere in Windows. Kept on this device, never synced
// (the screens are this PC's). The black windows are in Rust (black_screen.rs).

export interface BlackScreenSettings {
  on: boolean // the module: the shortcut holds its keys only while it's on
  screens: string[] // the screens to cover, by the monitor's device path (stays the same when Windows renumbers them)
  picked: boolean // screens were picked once; until then, turning the module on picks every screen but the main one
  darkness: number // percent: 100 = pure black
  clickThrough: boolean // clicks go through the black to the windows under it
  movingDarkness: number // percent, with click-through while the mouse moves over the black
  darkenAfter: number // ms without moving before it's dark again
}

const KEY = 'syncr.blackScreen'
const DEFAULTS: BlackScreenSettings = { on: false, screens: [], picked: false, darkness: 100, clickThrough: false, movingDarkness: 50, darkenAfter: 1500 }
export const DARKNESS_MIN = 50
export const DARKNESS_MAX = 100
export const MOVING_DARKNESS_MIN = 0
export const MOVING_DEFAULT = DEFAULTS.movingDarkness
export const DARKEN_AFTER_MIN = 0 // as soon as the mouse stops
export const DARKEN_AFTER_MAX = 5000
export const DARKEN_AFTER_DEFAULT = DEFAULTS.darkenAfter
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
// (with Settings → Animations: off, the darkness switches without a fade)
let sentAnimations = animationsOn()

function send() {
  if (!isPcApp()) return
  const { on, screens, darkness, clickThrough, movingDarkness, darkenAfter } = current
  sentAnimations = animationsOn()
  const config = { on, screens, darkness, clickThrough, movingDarkness, darkenAfter, animations: sentAnimations }
  invoke('black_screen_config', { config }).catch(console.error)
}

// Main window only (main.tsx), once at start. Animations turned on or off: sent again.
export function startBlackScreen() {
  if (current.on) send()
  new MutationObserver(() => {
    if (current.on && animationsOn() !== sentAnimations) send()
  }).observe(document.documentElement, { attributeFilter: ['class'] })
}
