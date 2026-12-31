import { useEffect, useState, useSyncExternalStore } from 'react'
import { invoke } from './invoke'
import { listen } from '@tauri-apps/api/event'
import { read, write } from './localState'
import { lowerFirst, percentText, subscribe as onLanguageChange, t } from './i18n'
import { clockTime, dayMonth, daysUntil, lineTime, weekdayName } from './dates'
import { isPcApp } from './platform'
import type { StripSize } from './hardware'
import { CHARGED_RISE, fullAt, loadHistory, recordStatus, timeLeft, type TimeLeft } from './mouseBatteryHistory'

// Mouse battery module (PC, Settings → Hardware): its settings, kept on this device, never synced.
// The checks and the taskbar strip are in Rust (mouse_battery.rs, strip.rs): this sends them the
// settings, at start and on every change. Off: Rust runs nothing and opens no device.

export interface MouseBatterySettings {
  on: boolean // shows the mouse and its percent inside the taskbar, left of the notification area
  low: number // at or below this percent, the number turns red
  evening: number // the hour the evening warning comes from (0: off)
  size: StripSize // the strip's text and mouse
  look: StripLook // the percent, a ring around the mouse filled to the level, or both
  warned: boolean // "✕ quits SyncR, and the battery with it" was shown once
}

const KEY = 'syncr.mouseBattery'
const DEFAULTS: MouseBatterySettings = { on: false, low: 15, evening: 21, size: 'large', look: 'number', warned: false }
export const LOW_LEVELS = [5, 10, 15, 20, 25, 30, 40, 50]
export const EVENINGS = [18, 19, 20, 21, 22, 23]
export type StripLook = 'number' | 'ring' | 'both'
export const STRIP_LOOKS: [StripLook, () => string][] = [
  ['number', () => t('Number')],
  ['ring', () => t('Ring')],
  ['both', () => t('Ring and number')],
]

let current: MouseBatterySettings = { ...DEFAULTS, ...read<Partial<MouseBatterySettings>>(KEY, {}) }
const listeners = new Set<() => void>()

export function saveMouseBattery(change: Partial<MouseBatterySettings>) {
  current = { ...current, ...change }
  write(KEY, current)
  listeners.forEach((listener) => listener())
  send()
  if (!current.on || (!current.evening && loadLowAlert()?.evening)) saveLowAlert(null)
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

// The low level as saved now: the pop-up's page may have waited a while, the setting changed meanwhile
export const savedLow = () => ({ ...DEFAULTS, ...read<Partial<MouseBatterySettings>>(KEY, {}) }).low

// The air purifier's strip follows the size picked here, so the two strips match (purifierStrip.ts)
export const getMouseBattery = () => current
export const subscribeMouseBattery = subscribe

export function useMouseBattery() {
  return useSyncExternalStore(subscribe, () => current)
}

function send() {
  if (!isPcApp()) return
  const { on, low, size, look } = current
  invoke('mouse_battery_config', { config: { on, low, size, look } }).catch(console.error)
}

// Main window only (main.tsx), once at start
export function startMouseBattery() {
  if (!isPcApp()) return
  // A card from the last run goes: the first check shows it again if it's still low. Not the evening
  // one, which shows once an evening: it stays for the rest of that evening.
  const left = loadLowAlert()
  const evening = eveningNow(Date.now(), current.evening)
  if (!current.on || !left?.evening || evening === null || eveningNow(left.at, current.evening) !== evening) saveLowAlert(null)
  // The strip's tooltip, in the app's language: after each check and when the language changes
  let latest: MouseBatteryStatus | null = null
  const sendTip = () => {
    if (latest) invoke('mouse_battery_tip', { text: tipText(latest) }).catch(console.error)
  }
  void listen<MouseBatteryStatus>('mouse-battery', (event) => {
    latest = event.payload
    recordStatus(event.payload) // first: the tooltip's time left reads the history
    sendTip()
    checkLow(event.payload)
  })
  if (current.on) send() // after listening: the next check comes only a minute after the first
  onLanguageChange(sendTip)
}

// The low battery card in the pop-up (popupWindow.ts, BatteryCard.tsx): set here by the main
// window, kept in localStorage, which the pop-up reads too and follows through "storage" events.
// Once per discharge: when it first gets to the low level (also at SyncR's start if it's already
// low), again only after a charge above that level. It goes when charging starts, when the level
// is set below the percent, with Done, or faded (Settings → Alerts → Emails' time).
export interface LowAlert {
  percent: number
  at: number // when it first showed (ms)
  evening?: boolean // the evening warning: not low yet, but it would be the next day
}
export const LOW_ALERT_KEY = 'syncr.mouseBattery.alert'
export const LOW_ALERT_ID = 'mouse-battery-low' // its id in the pop-up's messages
let armed = true // memory only: a new start warns again
let lowShown = 0 // when the low card last showed (ms), memory only

// The evening warning ("Charge the mouse tonight", user 2026-12-22): once an evening, from the hour
// picked in Settings until 4:00, only when the mouse would get to the low level before the end of
// the next day. A kept date, so a restart doesn't show it twice.
const EVENING_KEY = 'syncr.mouseBattery.evening' // the last evening it showed (its midnight, ms)
const EVENING_ENDS = 4 // o'clock
const AFTER_LOW = 3 * 3600 * 1000 // not this soon after the low card, which says the same

// The evening it is now: its day's midnight (ms), null outside it
export function eveningNow(now: number, hour: number): number | null {
  const date = new Date(now)
  const night = date.getHours() < EVENING_ENDS
  if (!hour || (!night && date.getHours() < hour)) return null
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() - (night ? 1 : 0)).getTime()
}

function chargeTonight(percent: number) {
  const now = Date.now()
  const evening = eveningNow(now, current.evening)
  if (evening === null || read<number>(EVENING_KEY, 0) === evening || now - lowShown < AFTER_LOW) return false
  const day = new Date(evening)
  const nextDayEnds = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 2).getTime()
  const left = timeLeft(loadHistory(), current.low, now)
  if (percent > current.low && (!left || left.at > nextDayEnds)) return false
  write(EVENING_KEY, evening)
  return true
}

export const loadLowAlert = () => read<LowAlert | null>(LOW_ALERT_KEY, null)

function saveLowAlert(alert: LowAlert | null) {
  if (JSON.stringify(alert) === JSON.stringify(loadLowAlert())) return
  write(LOW_ALERT_KEY, alert)
  window.dispatchEvent(new Event('mouse-battery-alert-change')) // this window; others get "storage"
}

function checkLow({ last, answering }: MouseBatteryStatus) {
  if (!current.on || !last || !answering) return // no answer: nothing new to go by
  const alert = loadLowAlert()
  if (last.percent >= current.low + CHARGED_RISE) armed = true // well above it: charged, even if nobody saw it on the charger
  if (last.charging) {
    if (last.percent > current.low) armed = true
    saveLowAlert(null)
  } else if (last.percent <= current.low && armed) {
    armed = false
    lowShown = Date.now()
    saveLowAlert({ percent: last.percent, at: lowShown }) // in place of the evening one
  } else if (alert && (alert.evening ? eveningNow(Date.now(), current.evening) !== null : last.percent <= current.low)) {
    saveLowAlert({ ...alert, percent: last.percent }) // still showing: its percent follows
  } else {
    saveLowAlert(chargeTonight(last.percent) ? { percent: last.percent, at: Date.now(), evening: true } : null)
  }
}

// Done or faded in the pop-up: the card goes, and stays gone until a charge above the level
export function closeLowAlert() {
  saveLowAlert(null)
}

// The card to show, kept current (also from the other window)
export function useLowAlert() {
  const [alert, setAlert] = useState(loadLowAlert)
  useEffect(() => {
    const refresh = () => setAlert(loadLowAlert())
    const onStorage = (e: StorageEvent) => e.key === LOW_ALERT_KEY && refresh()
    window.addEventListener('mouse-battery-alert-change', refresh)
    window.addEventListener('storage', onStorage)
    return () => {
      window.removeEventListener('mouse-battery-alert-change', refresh)
      window.removeEventListener('storage', onStorage)
    }
  }, [])
  return alert
}

// Windows' tooltip, one line each: "Teevolution Terra Pro: 65%" (", charging"), then the pop-up's
// time left ("Low around Tuesday · in about 5 days"), or while charging "Full around 15:30". The mouse's own number,
// like the strip. "Last reading" only while it doesn't answer: answers come every minute.
export function tipText({ last, answering }: MouseBatteryStatus) {
  const name = t('Teevolution Terra Pro')
  if (!last) return [name, t('No answer yet')].join('\n')
  const history = loadHistory()
  const charging = last.charging && answering
  const lines = [
    charging
      ? t('{name}: {percent}, charging', { name, percent: percentText(last.percent) })
      : t('{name}: {percent}', { name, percent: percentText(last.percent) }),
  ]
  if (charging) {
    const full = fullAt(history, last)
    if (full != null) lines.push(full > Date.now() ? t('Full around {time}', { time: clockTime(full) }) : t('Probably full'))
  } else {
    const left = timeLeft(history, current.low)
    if (last.percent <= current.low) lines.push(lowNow())
    else if (left) lines.push(timeLeftText(left))
  }
  if (!answering) lines.push(t('Asleep or out of reach'), t('Last reading: {time}', { time: readingTime(last.at) }))
  return lines.join('\n')
}

export const lowNow = () => t('Low, time to charge')

// When it gets to the low level: "Low around Tuesday · in about 5 days", from a week on the date
// ("Low around 2 Jan · in about 9 days"), "Probably low tomorrow", under a day "Low in about 8 h of
// use" ("Low in about 8 h" while no past charge tells the hours of use)
export function timeLeftText({ at, hours }: TimeLeft) {
  const time = at - Date.now()
  if (time < 24 * 3600 * 1000) {
    const n = Math.round(hours ?? time / 3600 / 1000)
    if (n < 1) return hours == null ? t('Low in less than 1 h') : t('Low in less than 1 h of use')
    return hours == null ? t('Low in about {n} h', { n }) : t('Low in about {n} h of use', { n })
  }
  const n = daysUntil(at)
  if (n <= 1) return t('Probably low tomorrow')
  if (n < 7) return t('Low around {weekday} · in about {n} days', { weekday: weekdayName(at), n })
  return t('Low around {date} · in about {n} days', { date: dayMonth(at), n })
}

// "14:32" today, else "yesterday, 09:10" or "14 Oct 2026" (the mouse may have slept for days)
export const readingTime = (at: number) => lowerFirst(lineTime(at))

// The pop-up's ⚙ (widget_menu.rs, "settings"): App opens Settings on the Mouse battery window
export function listenMouseBatteryOpen(open: () => void) {
  if (!isPcApp()) return () => {}
  const stop = listen('mouse-battery-open', open)
  return () => void stop.then((unlisten) => unlisten())
}

// As mouse_battery.rs sends it
export interface MouseBatteryStatus {
  last: { percent: number; charging: boolean; millivolts: number; at: number } | null
  answering: boolean // the last check got an answer
}

// The latest check, for Settings → Hardware (null: off, or not known yet)
export function useMouseBatteryStatus(on: boolean) {
  const [status, setStatus] = useState<MouseBatteryStatus | null>(null)
  useEffect(() => {
    setStatus(null)
    if (!isPcApp() || !on) return
    let gone = false
    invoke<MouseBatteryStatus>('mouse_battery_status').then((now) => !gone && setStatus(now), console.error)
    const stop = listen<MouseBatteryStatus>('mouse-battery', (event) => setStatus(event.payload))
    return () => {
      gone = true
      void stop.then((unlisten) => unlisten())
    }
  }, [on])
  return status
}
