import { useEffect, useState, useSyncExternalStore } from 'react'
import { read, write } from './localState'
import { decimal, t } from './i18n'
import type { PurifierStatus, VesyncProblem } from './vesync'
import { isAndroidApp } from './platform'

// Air purifier module (PC and Android apps, Settings → Air purifier): a Levoit Core 300S through
// VeSync (vesync.ts). Its settings are kept on this device, never synced; the VeSync sign-in is a
// secret (vesync.ts). Plan and choices: DECISIONS.md, "App: air purifier module".

export interface AirPurifierSettings {
  on: boolean
  refresh: number // seconds between readings (purifierLive.ts); 0: only when the remote is open
  filterAlert: number // filter life (%) at which the PC's pop-up warns (filterAlert.ts); 0: never
  inTaskbar: boolean // PC: the taskbar strip (purifierStrip.ts)
  inSyncR: boolean // PC: the title bar's button (PurifierButton.tsx)
}

const KEY = 'syncr.airPurifier'
const DEFAULTS: AirPurifierSettings = { on: false, refresh: 60, filterAlert: 10, inTaskbar: true, inSyncR: false }
// Settings → Air purifier → Refresh readings (5 s: many requests to VeSync, it may slow the account down)
export const REFRESH_CHOICES = [5, 15, 30, 60, 300, 900, 1800, 0]
// Settings → Air purifier → Filter alert (0: Off)
export const FILTER_ALERT_LEVELS = [0, 5, 10, 15, 20, 25, 30]

let current: AirPurifierSettings = { ...DEFAULTS, ...read<Partial<AirPurifierSettings>>(KEY, {}) }
const listeners = new Set<() => void>()

export function saveAirPurifier(change: Partial<AirPurifierSettings>) {
  current = { ...current, ...change }
  write(KEY, current)
  listeners.forEach((listener) => listener())
}

export function subscribeAirPurifier(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export const getAirPurifier = () => current

// At Settings' Filter alert level or below (off: never): red in the remote, said in the strip's tooltip.
// Read again each time: the remote is a window of its own, `current` there may be old.
export function filterIsLow(percent: number) {
  const { filterAlert = DEFAULTS.filterAlert } = read<Partial<AirPurifierSettings>>(KEY, {})
  return filterAlert > 0 && percent <= filterAlert
}

export const useAirPurifier = () => useSyncExternalStore(subscribeAirPurifier, () => current)

// The phone's Air purifier page (PurifierView.tsx) among the open tabs (like GAMES_TAB): the
// Android app (and the browser while developing), module on. The PC has its taskbar strip and its
// title bar button instead.
export const PURIFIER_TAB = 'air-purifier'
export const usePurifierPage = () => useAirPurifier().on && (isAndroidApp() || import.meta.env.DEV)

// The purifier's name in the remote, the strip's tooltip and the filter card
export const PURIFIER_NAME = 'Levoit Core 300S' // i18n-ok

// "5 s", "15 min", "Only when opened" (the remote)
export function refreshText(seconds: number) {
  if (seconds <= 0) return t('Only when opened|refresh') // the remote
  if (seconds < 60) return t('{n} s', { n: seconds })
  return t('{n} min', { n: seconds / 60 })
}

// What went wrong, for the user
export function problemText(problem: VesyncProblem) {
  switch (problem) {
    case 'signed-out':
      return t('Signed out by VeSync: sign in again')
    case 'wrong-login':
      return t('Wrong email or password')
    case 'unreachable':
      return t('Can’t reach the purifier: is it plugged in and online?')
    case 'offline':
      return t('Can’t reach VeSync: check the internet connection')
    case 'busy':
      return t('VeSync is busy: try again in a minute')
    case 'timeout':
      return t('The purifier didn’t answer in time: try again')
    case 'device-off':
      return t('The purifier is off: turn it on first')
    case 'no-purifier':
      return t('No Core 300S in this VeSync account')
    case 'not-app':
      return t('Only in the PC and Android apps')
    case 'server':
      return t('VeSync answered with an error')
  }
}

// The purifier's latest state, kept by the main window (purifierLive.ts) and read from here by the
// other windows (the remote, the strip's menu) without loading the VeSync code
export interface PurifierLive {
  status: PurifierStatus | null // the last reading (kept when a check fails: shown dimmed)
  at: number // when it was read (ms), 0: never
  tried: number // the last check, failed or not (ms), 0: never
  problem: VesyncProblem | null // the last check failed
  checking: boolean
  failed: { text: string; at: number } | null // the last change VeSync refused (the remote shows it)
}

export const LIVE_KEY = 'syncr.airPurifier.live'
const EMPTY_LIVE: PurifierLive = { status: null, at: 0, tried: 0, problem: null, checking: false, failed: null }
export const loadLive = (): PurifierLive => ({ ...EMPTY_LIVE, ...read<Partial<PurifierLive>>(LIVE_KEY, {}) })

// The latest state in another window than the main one (the remote): followed through "storage" events
export function useSavedLive() {
  const [now, setNow] = useState(loadLive)
  useEffect(() => {
    const onStorage = (e: StorageEvent) => e.key === LIVE_KEY && setNow(loadLive())
    addEventListener('storage', onStorage)
    return () => removeEventListener('storage', onStorage)
  }, [])
  return now
}

// The air quality's level, as the purifier's ring shows it (1 very good … 4 poor)
export function airLevelName(level: number | null) {
  return level === 1 ? t('Very good|air') : level === 2 ? t('Good|air') : level === 3 ? t('Moderate|air') : level === 4 ? t('Poor|air') : ''
}

// "2 h 14 min", "45 min" (under a minute: "1 min")
export function durationText(seconds: number) {
  const minutes = Math.max(1, Math.ceil(seconds / 60))
  const hours = Math.floor(minutes / 60)
  const rest = t('{n} min', { n: minutes % 60 })
  if (!hours) return rest
  return minutes % 60 ? `${t('{n} h', { n: hours })} ${rest}` : t('{n} h', { n: hours })
}

// One line for Settings: "On · Auto · PM2.5 8 µg/m³" or "Off"
export function statusLine(status: PurifierStatus) {
  if (!status.on) return t('Off|purifier')
  const mode = status.mode === 'auto' ? t('Auto|purifier') : status.mode === 'sleep' ? t('Sleep|purifier') : t('Fan speed {n}', { n: decimal(status.level, 0) })
  const air = status.pm25 === null ? '' : ` · PM2.5 ${decimal(status.pm25, 0)} µg/m³` // i18n-ok
  return `${t('On|purifier')} · ${mode}${air}`
}
