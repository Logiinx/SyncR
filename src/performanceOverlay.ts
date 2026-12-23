import { useSyncExternalStore } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { setUpHelper } from './adminHelper'
import { read, write } from './localState'
import { isPcApp } from './platform'

// Performance overlay module (PC, Settings → Performance overlay): over a full-screen game, a small
// line with its frames per second (performance_overlay.rs, which finds the game and draws the line;
// the admin helper counts). Kept on this device, never synced.

export interface PerformanceOverlaySettings {
  on: boolean
}

const KEY = 'syncr.performanceOverlay'
const DEFAULTS: PerformanceOverlaySettings = { on: false }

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

// Turning it on sets up the admin helper if it isn't yet (one admin prompt); said No: its row on the
// page offers "Set up"
export function togglePerformanceOverlay(on: boolean) {
  current = { ...current, on }
  write(KEY, current)
  listeners.forEach((listener) => listener())
  send()
  if (on) void setUpHelper(true)
}

// Main window only (main.tsx), once at start
export function startPerformanceOverlay() {
  if (current.on) send()
}
