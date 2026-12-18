import { useSyncExternalStore } from 'react'
import { read, write } from './localState'
import { decimal, t } from './i18n'
import type { PurifierStatus, VesyncProblem } from './vesync'

// Air purifier module (PC and Android apps, Settings → Air purifier): a Levoit Core 300S through
// VeSync (vesync.ts). Its settings are kept on this device, never synced; the VeSync sign-in is a
// secret (vesync.ts). Plan and choices: DECISIONS.md, "App: air purifier module".

export interface AirPurifierSettings {
  on: boolean
}

const KEY = 'syncr.airPurifier'
const DEFAULTS: AirPurifierSettings = { on: false }

let current: AirPurifierSettings = { ...DEFAULTS, ...read<Partial<AirPurifierSettings>>(KEY, {}) }
const listeners = new Set<() => void>()

export function saveAirPurifier(change: Partial<AirPurifierSettings>) {
  current = { ...current, ...change }
  write(KEY, current)
  listeners.forEach((listener) => listener())
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export const useAirPurifier = () => useSyncExternalStore(subscribe, () => current)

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
    case 'no-purifier':
      return t('No Core 300S in this VeSync account')
    case 'not-app':
      return t('Only in the PC and Android apps')
    case 'server':
      return t('VeSync answered with an error')
  }
}

// The air quality's level, as the purifier's ring shows it (1 very good … 4 poor)
export function airLevelName(level: number | null) {
  return level === 1 ? t('Very good|air') : level === 2 ? t('Good|air') : level === 3 ? t('Moderate|air') : level === 4 ? t('Poor|air') : ''
}

// One line for Settings: "On · Auto · PM2.5 8 µg/m³" or "Off"
export function statusLine(status: PurifierStatus) {
  if (!status.on) return t('Off|purifier')
  const mode = status.mode === 'auto' ? t('Auto|purifier') : status.mode === 'sleep' ? t('Sleep|purifier') : t('Fan speed {n}', { n: decimal(status.level, 0) })
  const air = status.pm25 === null ? '' : ` · PM2.5 ${decimal(status.pm25, 0)} µg/m³` // i18n-ok
  return `${t('On|purifier')} · ${mode}${air}`
}
