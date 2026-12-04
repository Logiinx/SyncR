import { invoke } from '@tauri-apps/api/core'
import { disable, enable, isEnabled } from '@tauri-apps/plugin-autostart'
import type { Monitor } from '@tauri-apps/api/window'
import { read, write } from './localState'
import type { SoundId } from './sounds'
import { isPcApp } from './platform'

// Running in the background on the PC: what ✕ does, start with Windows, reminder sound,
// where the pop-up shows, how often to look for updates.
// Stored per device, never synced (Settings dialog).

export interface Background {
  closeToTray: boolean // ✕ hides SyncR in the tray (it keeps running for reminders) instead of quitting
  reminderSoundId: SoundId // played when a reminder comes due (sounds.ts)
  emailSoundId: SoundId // played for new emails (Gmail, gmail.ts)
  emailFade: number // seconds until an email's pop-up fades by itself (0: never; reminders never fade)
  emailDragRight: MailDrag // what dragging an email to the right does (Mail tab, pop-up cards: MailDrag.tsx)
  emailDragLeft: MailDrag
  startHidden: boolean // started by Windows at sign-in: stay in the tray instead of showing the window
  popupScreen: string | null // the screen the pop-up shows on (its Windows name); null = the main screen
  popupScreenSpot: ScreenSpot | null // that screen's place and size, to find it if Windows renames it
  popupCorner: PopupCorner
  // The phone's notifications (phase 3): with the other pop-ups (same window, below the emails),
  // or in their own window at one of 8 spots of their own screen, or where they were moved by hand
  phonePopupPlace: PhonePopupPlace
  phonePopupScreen: string | null // like popupScreen, for the phone's own window
  phonePopupScreenSpot: ScreenSpot | null
  phonePopupHand: HandPlace | null // where it was moved by hand (phonePopupPlace 'by-hand')
  updateCheck: number // minutes between quiet looks for a new version (0: only at start-up, UpdateBanner.tsx)
}

// read: Mark as read, or Mark as unread when it's read already
export type MailDrag = 'read' | 'archive' | 'trash' | 'none'
export type PopupCorner = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right'
export type PopupSpot = PopupCorner | 'top-middle' | 'bottom-middle' | 'middle-left' | 'middle-right'
export type PhonePopupPlace = 'with-others' | PopupSpot | 'by-hand'
export type ScreenSpot = { x: number; y: number; width: number; height: number }
// A pop-up moved by hand, as parts (0 to 1) of its screen's work area: x = its middle across, top and
// bottom = its edges when it was dropped. So it lands on the same spot of another screen too.
export type HandPlace = { x: number; top: number; bottom: number }

export const BACKGROUND_KEY = 'syncr.background'
const DEFAULTS: Background = {
  closeToTray: false,
  reminderSoundId: 'chime',
  emailSoundId: 'bubble',
  emailFade: 0,
  emailDragRight: 'read',
  emailDragLeft: 'archive',
  startHidden: false,
  popupScreen: null,
  popupScreenSpot: null,
  popupCorner: 'bottom-right',
  phonePopupPlace: 'with-others',
  phonePopupScreen: null,
  phonePopupScreenSpot: null,
  phonePopupHand: null,
  updateCheck: 60,
}

export function loadBackground(): Background {
  // Before the list of sounds, the reminder sound was an on/off switch: off = None
  const { reminderSound, ...stored } = read<Partial<Background> & { reminderSound?: boolean }>(BACKGROUND_KEY, {})
  return { ...DEFAULTS, ...(reminderSound === false && { reminderSoundId: 'none' as const }), ...stored }
}

const CHANGED = 'syncr-background-changed'

export function saveBackground(background: Background) {
  write(BACKGROUND_KEY, background)
  window.dispatchEvent(new Event(CHANGED))
}

// Calls `then` when these settings change: saved in this window (Settings), or in another of
// SyncR's windows (same storage)
export function onBackgroundChange(then: () => void) {
  const onStorage = (e: StorageEvent) => e.key === BACKGROUND_KEY && then()
  window.addEventListener(CHANGED, then)
  window.addEventListener('storage', onStorage)
  return () => {
    window.removeEventListener(CHANGED, then)
    window.removeEventListener('storage', onStorage)
  }
}

// Does the phone pop-up have its own window?
export const phoneOwnWindow = (b: Background) => b.phonePopupPlace !== 'with-others'

export const screenSpot = ({ position, size }: Monitor): ScreenSpot => ({
  x: position.x,
  y: position.y,
  width: size.width,
  height: size.height,
})
const sameSpot = (a: ScreenSpot, b: ScreenSpot) =>
  a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height

// A chosen screen: its Windows name (null = the main screen) and its place and size
export type ScreenChoice = { screen: string | null; spot: ScreenSpot | null }
// Which one: the other pop-ups' screen, or the phone pop-up's own
export type ScreenFor = 'popup' | 'phone'
export const screenChoice = (b: Background, of: ScreenFor): ScreenChoice =>
  of === 'popup' ? { screen: b.popupScreen, spot: b.popupScreenSpot } : { screen: b.phonePopupScreen, spot: b.phonePopupScreenSpot }
export const screenSaved = ({ screen, spot }: ScreenChoice, of: ScreenFor): Partial<Background> =>
  of === 'popup' ? { popupScreen: screen, popupScreenSpot: spot } : { phonePopupScreen: screen, phonePopupScreenSpot: spot }

// The chosen screen among those plugged in, if it's there. Windows can renumber its screens
// (its names are like DISPLAY2: after a restart, waking from sleep…), so its place and size come
// first (two screens can even swap names); the name when they changed (screens rearranged).
export function findScreen(monitors: Monitor[], { screen, spot }: ScreenChoice) {
  if (!screen) return undefined
  return (spot && monitors.find((m) => sameSpot(screenSpot(m), spot))) ?? monitors.find((m) => m.name === screen)
}

// What to save so the chosen screen's name and spot stay up to date (null: nothing). Not when it's
// the main screen now: the main screen always sits at 0,0, a spot that says nothing about this one.
export function screenChange(monitors: Monitor[], main: Monitor | null, background: Background, of: ScreenFor) {
  const choice = screenChoice(background, of)
  const found = findScreen(monitors, choice)
  if (!found?.name || found.name === main?.name) return null
  const spot = screenSpot(found)
  if (found.name === choice.screen && choice.spot && sameSpot(choice.spot, spot)) return null
  return screenSaved({ screen: found.name, spot }, of)
}

// The screen a choice shows on now (the main one when it's unplugged), as a name: null = main
const shownOn = (monitors: Monitor[], main: Monitor | null, choice: ScreenChoice) => {
  const found = findScreen(monitors, choice)
  return found && found.name !== main?.name ? found.name : null
}
// Do both choices show on the same screen now?
export const sameScreen = (monitors: Monitor[], main: Monitor | null, a: ScreenChoice, b: ScreenChoice) =>
  shownOn(monitors, main, a) === shownOn(monitors, main, b)

// "Start with Windows" lives in Windows itself (a sign-in entry made by the autostart
// plugin), so it's read from there instead of being stored here. It starts SyncR with
// --hidden, so SyncR knows Windows started it (see startedHidden); the window then shows
// or stays in the tray depending on Background.startHidden.
export const startsWithWindows = () => (isPcApp() ? isEnabled() : Promise.resolve(false))
export const setStartWithWindows = (on: boolean) => (on ? enable() : disable())

// The tray icon shows only when a setting uses it: ✕ hides SyncR there, or Windows starts it hidden
// there ("Start hidden in the tray" counts only with "Start with Windows" on: it's grayed otherwise).
// At start and when one of them changes. lib.rs shows it at start only when Windows started SyncR.
export function showTray(background = loadBackground()) {
  if (!isPcApp()) return
  startsWithWindows()
    .catch(() => false)
    .then((autostart) => invoke('show_tray', { shown: background.closeToTray || (background.startHidden && autostart) }))
    .catch(console.error)
}

// Was SyncR started by Windows at sign-in? (lib.rs, started_hidden)
export const startedHidden = () => (isPcApp() ? invoke<boolean>('started_hidden') : Promise.resolve(false))
