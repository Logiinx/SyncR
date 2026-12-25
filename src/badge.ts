import { useSyncExternalStore } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { animationsOn } from './animations'
import { read, write } from './localState'
import { isPcApp } from './platform'
import type { PopupCorner } from './desktop'
import type { StripSize } from './hardware'

// The badge (PC, Settings → Alerts → Badges): where and how big the small box shows that Keyboard
// language ("FR EN") and Window Layout ("✓ Saved · Discord") show for a moment. Kept on this device,
// never synced (the screens are this PC's). The badge itself is in Rust (badge.rs): this sends it
// the settings, at start and on every change.

export interface BadgeSettings {
  screen: string | null // the chosen monitor's device path (stays the same when Windows renumbers the screens); null = the main screen
  corner: PopupCorner
  follow: boolean // on the screen of the window in front (the chosen corner), instead of the chosen screen
  size: StripSize // the keyboard language mockup's three sizes (badge.rs)
  hold: number // ms it stays at full strength, one of BADGE_HOLDS (its fades not counted)
}

export const BADGE_HOLDS = [1000, 2000, 3000, 5000]

const KEY = 'syncr.badge'
const OLD_KEY = 'syncr.keyboardLanguage' // where these were kept before Window Layout shared the badge
const DEFAULTS: BadgeSettings = { screen: null, corner: 'bottom-right', follow: false, size: 'small', hold: 2000 }

function first(): BadgeSettings {
  const old = { ...DEFAULTS, ...read<Partial<BadgeSettings>>(OLD_KEY, {}) }
  const moved = { screen: old.screen, corner: old.corner, follow: old.follow, size: old.size }
  return { ...DEFAULTS, ...moved, ...read<Partial<BadgeSettings>>(KEY, {}) }
}

let current: BadgeSettings = first()
write(KEY, current) // moved for good: Keyboard language now keeps only its on or off
const listeners = new Set<() => void>()

export function saveBadge(change: Partial<BadgeSettings>) {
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

export function useBadge() {
  return useSyncExternalStore(subscribe, () => current)
}

function send() {
  if (!isPcApp()) return
  const look = badgeLook()
  sentLook = JSON.stringify(look)
  invoke('badge_config', { config: { ...current, ...look } }).catch(console.error)
}

// What it takes from the rest of the app: the colors, and Settings → Animations
let sentLook = ''
const badgeLook = () => ({ colors: badgeColors(), animations: animationsOn() })

// The badge follows Appearance → Background (gray, Black, OLED): the colors of SyncR's menus and
// windows, as [red, green, blue], plus the ✓ (green), the ✕ (dim) and the blue box (accent,
// bright while it moves). A canvas turns any CSS color into #rrggbb.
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
  const names = ['--bg-overlay', '--border-strong', '--text', '--text-green', '--text-dim', '--accent', '--text-blue']
  const [background, border, text, green, dim, accent, bright] = names.map(rgb)
  return background && border && text && green && dim && accent && bright ? { background, border, text, green, dim, accent, bright } : null
}

// Main window only (main.tsx), once at start. Background or Animations changed (a class on the
// page): they go to the badge.
export function startBadge() {
  send()
  new MutationObserver(() => {
    if (JSON.stringify(badgeLook()) !== sentLook) send()
  }).observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
}
