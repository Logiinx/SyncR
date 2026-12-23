import { useSyncExternalStore } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { setUpHelper } from './adminHelper'
import type { PopupCorner } from './desktop'
import { t } from './i18n'
import { read, write } from './localState'
import { isPcApp } from './platform'

// Performance overlay module (PC, Settings → Performance overlay): over a full-screen game, a small
// line with its frames per second (performance_overlay.rs, which finds the game and draws the line;
// the admin helper counts). Kept on this device, never synced.

export interface PerformanceOverlaySettings {
  on: boolean
  size: number // in %, on top of Windows' scaling of the screen (SIZES)
  word: boolean // "FPS" after the number
  real: boolean // the real frames too, when some are generated
  everyMs: number // between two numbers (SPEEDS)
  corner: PopupCorner
  background: number // how solid its box is, in % (BACKGROUNDS)
  hideFromCapture: boolean // recordings and screenshots don't see it
}

export const SIZES = [100, 125, 150, 175, 200]
export const SPEEDS = [250, 500, 1000, 2000]
export const BACKGROUNDS = [100, 80, 60, 40, 20] // no 0: the text couldn't be read over a bright game
export const CORNERS: [PopupCorner, () => string][] = [
  ['top-left', () => t('Top left')],
  ['top-right', () => t('Top right')],
  ['bottom-left', () => t('Bottom left')],
  ['bottom-right', () => t('Bottom right')],
]

const KEY = 'syncr.performanceOverlay'
const DEFAULTS: PerformanceOverlaySettings = {
  on: false,
  size: 150,
  word: true,
  real: true,
  everyMs: 1000,
  corner: 'top-left',
  background: 80,
  hideFromCapture: false,
}

let current: PerformanceOverlaySettings = { ...DEFAULTS, ...read<Partial<PerformanceOverlaySettings>>(KEY, {}) }
const listeners = new Set<() => void>()

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function usePerformanceOverlay() {
  return useSyncExternalStore(subscribe, () => current)
}

function send() {
  if (isPcApp()) invoke('performance_overlay_config', { config: current }).catch(console.error)
}

export function savePerformanceOverlay(change: Partial<PerformanceOverlaySettings>) {
  current = { ...current, ...change }
  write(KEY, current)
  listeners.forEach((listener) => listener())
  send()
}

// Turning it on sets up the admin helper if it isn't yet (one admin prompt); said No: its row on the
// page offers "Set up"
export function togglePerformanceOverlay(on: boolean) {
  savePerformanceOverlay({ on })
  if (on) void setUpHelper(true)
}

// Main window only (main.tsx), once at start
export function startPerformanceOverlay() {
  if (current.on) send()
}
