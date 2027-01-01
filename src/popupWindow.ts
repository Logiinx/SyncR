import { useEffect, useState } from 'react'
import { t } from './i18n'
import { emit, listen } from '@tauri-apps/api/event'
import { invoke } from './invoke'
import { WebviewWindow } from '@tauri-apps/api/webviewWindow'
import { PhysicalPosition } from '@tauri-apps/api/dpi'
import { availableMonitors, currentMonitor, getCurrentWindow, primaryMonitor, type Monitor } from '@tauri-apps/api/window'
import {
  findScreen,
  loadBackground,
  onBackgroundChange,
  phoneOwnWindow,
  saveBackground,
  screenChange,
  screenChoice,
  screenSaved,
  screenSpot,
  type Background,
  type HandPlace,
  type PopupSpot,
  type ScreenFor,
} from './desktop'
import { openAlertEvent, runAction, type DueItem, type ReminderAction } from './dueReminders'
import { runMailAction, type MailAction, type MailAlert } from './mailAlerts'
import { closeLowAlert, type LowAlert } from './mouseBattery'
import { closeFilterAlert } from './filterAlert'
import { db } from './db'
import { markOpened, VIDEO_TAB } from './video'
import { removeVideoAlerts } from './videoAlerts'
import type { VideoAlertAction } from './VideoAlertCards'
import { playVideo } from './videoPlayer'
import { addToQueue } from './videoQueue'
import { closeQueuedNote, loadQueuedNote } from './queuedNote'
import { showQueueInTab, undoQueued } from './videoPaste'
import { isPcApp } from './platform'
import { read, write } from './localState'

// The desktop reminder pop-up: a small always-on-top window in a corner of the screen (both
// chosen in Settings), shown while reminders are due, new emails came (mailAlerts.ts) or the
// mouse battery or the air purifier's filter is low (mouseBattery.ts, filterAlert.ts), even when SyncR's window is hidden in the tray.
// The main window opens and closes it; the pop-up (ReminderPopup.tsx) shows the reminders
// itself (same database) and sends its button clicks back here, so all changes and syncing
// happen in the main window.
// The phone's notifications may have their own pop-up window instead (Settings → Phone → Pop-up):
// same page, ?view=phone-popup, only their cards (PhonePopup in ReminderPopup.tsx). Settings →
// Phone → Move by hand… shows that window with a frame to drag instead (usePhoneMoving below).

export const POPUP_LABEL = 'reminder-popup'
export const PHONE_POPUP_LABEL = 'phone-popup'
const labelOf = (of: ScreenFor) => (of === 'popup' ? POPUP_LABEL : PHONE_POPUP_LABEL)
export const POPUP_WIDTH = 390
export const READER_WIDTH = 600 // an email open to read (MailReader.tsx)…
// …or up to this for a wide one (few are over 800). The pop-up's window always has that width (placeCards):
// 90% of a 4K screen instead took 58 MB more graphics memory.
export const widestReader = (maxWidth: number) => Math.max(READER_WIDTH, Math.min(1000, Math.round(maxWidth * 0.9)))
const MARGIN = 12 // from the screen edges

// Button clicks from the pop-up to the main window: through Tauri's events in the desktop
// app; through a BroadcastChannel in the browser (only used to test the pop-up page in a tab)
// The battery card: battery-open = a click on its text (the Mouse battery window), battery-done =
// Done or faded
export type BatteryAction = 'battery-open' | 'battery-done'
// The air purifier filter's card: the same, its text opens Settings → Air purifier
export type FilterAction = 'filter-open' | 'filter-done'
// The "Added to queue" card (queuedNote.ts): open = a click on its text (the Queue in the Video
// tab), watch = Watch, undo = Undo, done = ✕ or faded
export type QueuedAction = 'queued-open' | 'queued-watch' | 'queued-undo' | 'queued-done'
// A click on a phone chat's card (mockup phone-messages.html 5A): SyncR comes up, the 📱 list
// opens on that chat (PhoneButton.tsx, OPEN_PHONE_CHAT)
export type PhoneAction = 'phone-chat'
// A click on a line while SyncR is locked (LockedCards.tsx): SyncR comes up, asking for the PIN
export type LockAction = 'unlock'
export interface PopupMessage {
  id: string // an event alert's key (DueItem.key), an email's (MailAlert.key, "mail:…"), LOW_ALERT_ID, FILTER_ALERT_ID, a video's id, the queued card's time, a chat's (chatId) or none (unlock)
  action: ReminderAction | MailAction | BatteryAction | FilterAction | VideoAlertAction | QueuedAction | PhoneAction | LockAction
}
export const OPEN_PHONE_CHAT = 'open-phone-chat' // i18n-ok
const EVENT = 'reminder-popup-action'

export function sendFromPopup(message: PopupMessage) {
  if (isPcApp()) emit(EVENT, message)
  else {
    const channel = new BroadcastChannel(EVENT)
    channel.postMessage(message)
    channel.close()
  }
}

function onPopupMessage(handle: (message: PopupMessage) => void): () => void {
  if (isPcApp()) {
    const stop = listen<PopupMessage>(EVENT, (event) => handle(event.payload))
    return () => void stop.then((unlisten) => unlisten())
  }
  const channel = new BroadcastChannel(EVENT)
  channel.onmessage = (event: MessageEvent<PopupMessage>) => handle(event.data)
  return () => channel.close()
}

// Is this page a pop-up, and which? By its window label in the desktop app (works whatever its
// address), or by ?view=reminder-popup / ?view=phone-popup (browser test)
export function popupPageOf(): ScreenFor | null {
  const labels = [new URLSearchParams(location.search).get('view'), isPcApp() ? getCurrentWindow().label : null]
  return labels.includes(POPUP_LABEL) ? 'popup' : labels.includes(PHONE_POPUP_LABEL) ? 'phone' : null
}

// The screen a pop-up shows on (Settings): the chosen one while it's plugged in, else the
// main one. Keeps the chosen screen's name and spot up to date (also called once at start, so
// they're known before Windows next renumbers its screens). of: the other pop-ups' screen, or the
// phone pop-up's own.
export async function popupMonitor(of: ScreenFor = 'popup'): Promise<Monitor | null> {
  const background = loadBackground()
  // The phone's window while it's with the others: only while being moved by hand, from their screen
  if (of === 'phone' && !phoneOwnWindow(background)) of = 'popup'
  const main = await primaryMonitor()
  const choice = screenChoice(background, of)
  if (!choice.screen) return main
  const monitors = await availableMonitors()
  const change = screenChange(monitors, main, background, of)
  if (change) saveBackground({ ...loadBackground(), ...change }) // read again: Settings may have saved meanwhile
  return findScreen(monitors, choice) ?? main
}

// The spot a pop-up shows at: the phone's own window, its spot or where it was moved by hand; else
// the other pop-ups' corner
function popupSpot(b: Background, of: ScreenFor): PopupSpot | HandPlace {
  if (of === 'popup' || b.phonePopupPlace === 'with-others') return b.popupCorner
  if (b.phonePopupPlace === 'by-hand') return b.phonePopupHand ?? b.popupCorner
  return b.phonePopupPlace
}

// Where a window this big (physical pixels) goes in a work area: on one of the spots, MARGIN from the
// edges; moved by hand, on the same part of the area (its top edge kept when it was dropped in the
// upper half, so it grows down, else its bottom edge), always inside the area.
function placeAt(spot: PopupSpot | HandPlace, area: Monitor['workArea'], w: number, h: number, margin: number) {
  const { position, size } = area
  if (typeof spot === 'object') {
    const inside = (v: number, from: number, room: number) => Math.min(Math.max(v, from), from + Math.max(room, 0))
    const fromTop = (spot.top + spot.bottom) / 2 < 0.5
    const x = position.x + spot.x * size.width - w / 2
    const y = fromTop ? position.y + spot.top * size.height : position.y + spot.bottom * size.height - h
    return { x: inside(x, position.x, size.width - w), y: inside(y, position.y, size.height - h) }
  }
  const x = spot.endsWith('left') ? position.x + margin
    : spot.endsWith('right') ? position.x + size.width - w - margin
    : position.x + (size.width - w) / 2
  const y = spot.startsWith('top') ? position.y + margin
    : spot.startsWith('bottom') ? position.y + size.height - h - margin
    : position.y + (size.height - h) / 2
  return { x, y }
}

// Where a window at this place (physical pixels) sits in a work area, as a HandPlace. Partly off the
// area (dragged past an edge): where it shows, pulled inside.
export function handPlace(area: Monitor['workArea'], x: number, y: number, w: number, h: number): HandPlace {
  const { position, size } = area
  x = Math.min(Math.max(x, position.x), position.x + Math.max(size.width - w, 0))
  y = Math.min(Math.max(y, position.y), position.y + Math.max(size.height - h, 0))
  const part = (v: number, from: number, length: number) => Math.min(Math.max((v - from) / length, 0), 1)
  return {
    x: part(x + w / 2, position.x, size.width),
    top: part(y, position.y, size.height),
    bottom: part(y + h, position.y, size.height),
  }
}

// Which way the cards grow from that spot: down from its top, up from its bottom, or both ways
function anchorAt(spot: PopupSpot | HandPlace): Anchor {
  if (typeof spot === 'object') return (spot.top + spot.bottom) / 2 < 0.5 ? 'top' : 'bottom'
  return spot.startsWith('top') ? 'top' : spot.startsWith('bottom') ? 'bottom' : 'middle'
}
type Anchor = 'top' | 'bottom' | 'middle'
const sideAt = (spot: PopupSpot | HandPlace) => (typeof spot === 'string' && spot.endsWith('left') ? 'left' as const : 'right' as const)

// Where a pop-up of this height and width (logical pixels) goes: the chosen spot of its screen's work
// area (the screen without the taskbar). A middle spot keeps the window centred on it as it grows.
// In physical pixels with that screen's scale, so it also lands right on a second screen with
// another scale than the main one. maxHeight / maxWidth: the most it may grow (logical pixels), the
// work area's size. The screen and spot are looked up once: for the many steps of an animation.
export async function popupPlacer(of: ScreenFor = 'popup') {
  const monitor = await popupMonitor(of)
  const spot = popupSpot(loadBackground(), of)
  return (height: number, width = POPUP_WIDTH) => {
    if (!monitor) return { position: new PhysicalPosition(100, 100), scale: 1, maxHeight: 600, maxWidth: 800, anchor: 'top' as Anchor, side: 'left' as const }
    const { size } = monitor.workArea
    const scale = monitor.scaleFactor
    const { x, y } = placeAt(spot, monitor.workArea, width * scale, height * scale, MARGIN * scale)
    return {
      position: new PhysicalPosition(Math.round(x), Math.round(y)),
      scale,
      maxHeight: size.height / scale - 2 * MARGIN,
      maxWidth: size.width / scale - 2 * MARGIN,
      anchor: anchorAt(spot),
      side: sideAt(spot),
    }
  }
}

// A pop-up window of this size (the phone's frame moved by hand, a crash). Returns it in whole screen pixels.
export async function placePopup(of: ScreenFor, { width, height }: { width: number; height: number }) {
  const { position, scale } = (await popupPlacer(of))(height, width)
  const [wide, tall] = [Math.round(width * scale), Math.round(height * scale)]
  await invoke('popup_place', { x: position.x, y: position.y, width: wide, height: tall, shown: null })
  return { width: wide / scale, height: tall / scale }
}

// The window with the cards: as big as it may get (SyncR's own: an email opens in it), see-through and
// never moving, so cards can unfold and fold and an email open without it following them
// (popup_window.rs says why). Only this part of it (logical pixels; the cards' width, or an open email's)
// exists for the mouse. Returns where the cards are in it: growing from its top, its bottom or its middle,
// `pad` away from that edge (a spot chosen by hand), on its left or right side, how wide, and how big it is
// (`room`: exactly).
export async function placeCards(of: ScreenFor, { width = POPUP_WIDTH, height }: { width?: number; height: number }) {
  const place = await popupPlacer(of)
  const { maxHeight, maxWidth } = place(0)
  const windowWidth = of === 'popup' ? widestReader(maxWidth) : POPUP_WIDTH
  const { scale, position, anchor, side } = place(maxHeight, windowWidth)
  const wide = Math.round(windowWidth * scale)
  const tall = Math.round(maxHeight * scale)
  const top = place(Math.min(height, maxHeight)).position.y - position.y
  const shown = { width: Math.min(Math.round(width * scale), wide), height: Math.min(Math.round(height * scale), tall) }
  await invoke('popup_place', { x: position.x, y: position.y, width: wide, height: tall, shown: { left: side === 'left' ? 0 : wide - shown.width, top, ...shown } })
  return {
    room: { width: wide / scale, height: tall / scale },
    anchor,
    pad: anchor === 'middle' ? 0 : Math.max(0, (anchor === 'top' ? top : tall - top - shown.height) / scale),
    side,
    cards: Math.round(POPUP_WIDTH * scale) / scale, // whole screen pixels: sharp edges
    windowWidth,
  }
}

// Per window: opening = being created; wanted = something to show (false once all is done: a
// pop-up still opening then closes); closing = being closed: a new one waits for its end, or it would
// take the old one for a pop-up that's there
const state: Record<ScreenFor, { opening: boolean; wanted: boolean; closing: Promise<void> | null }> = {
  popup: { opening: false, wanted: false, closing: null },
  phone: { opening: false, wanted: false, closing: null },
}
const GONE_CHECKS = 40 // every 25 ms: Windows takes a moment to really close one
const LAST_CARD_MS = 300 // its last card folds first (TIMING.refold, animations.ts)

async function openPopup(of: ScreenFor, onError: () => void) {
  // Marked at once: two changes in a row (e.g. reminders and emails loading at start) must not
  // both open one, the second would fail and the main window would stop closing the pop-up
  if (state[of].opening) return
  state[of].opening = true
  let created = false
  try {
    await state[of].closing
    if (!state[of].wanted || (await WebviewWindow.getByLabel(labelOf(of)))) return
    await createPopup(of, onError)
    created = true // "opening" ends when Tauri says it's there (createPopup)
  } finally {
    if (!created) state[of].opening = false
  }
}

async function createPopup(of: ScreenFor, onError: () => void) {
  const height = 150 // first guess; the pop-up resizes itself to fit
  const { position, scale } = (await popupPlacer(of))(height)
  const label = labelOf(of)
  const popup = new WebviewWindow(label, {
    url: `index.html?view=${label}`,
    title: of === 'popup' ? t('SyncR reminder') : t('SyncR phone notifications'),
    x: position.x / scale, // the window options take logical pixels
    y: position.y / scale,
    width: POPUP_WIDTH,
    height,
    decorations: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    maximizable: false,
    minimizable: false,
    // Never takes the keyboard away from what the user is doing (e.g. a fullscreen game: no
    // jump out of it). Nothing else may focus it either: only a click on a card brings SyncR.
    focus: false,
    // See-through: bigger than what's drawn in it (placeCards). Windows' shadow would outline the
    // see-through part: the page draws its own border.
    transparent: true,
    shadow: false,
    // Same origin as the main window (https://tauri.localhost, tauri.conf.json), so the pop-up
    // sees the same database. Without it, it loaded from http://… and found no reminders.
    useHttpsScheme: true,
  })
  popup.once('tauri://created', () => {
    state[of].opening = false
    if (!state[of].wanted) closePopup(of) // everything was done while it opened
  })
  popup.once('tauri://error', (error) => {
    console.error(`Pop-up ${label} failed`, error)
    state[of].opening = false
    onError()
  })
}

async function closePopup(of: ScreenFor) {
  await new Promise((resolve) => setTimeout(resolve, LAST_CARD_MS))
  const popup = await WebviewWindow.getByLabel(labelOf(of))
  if (!popup || state[of].wanted) return // something new to show meanwhile: it stays
  const close = async () => {
    await popup.destroy()
    for (let i = 0; i < GONE_CHECKS && (await WebviewWindow.getByLabel(labelOf(of))); i++) {
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
  }
  const closing = close().catch((error) => console.error(error)).finally(() => {
    if (state[of].closing === closing) state[of].closing = null
  })
  state[of].closing = closing
  await closing
}

// Opens or closes one pop-up window (exported for tests/popupKeep.test.ts)
export function keepPopup(of: ScreenFor, wanted: boolean, onError: () => void) {
  state[of].wanted = wanted
  if (wanted) openPopup(of, onError).catch(onError)
  else closePopup(of).catch((error) => console.error(error))
}

// Settings → Phone → Move by hand…: the phone's window shows a frame to drag, with Done and Cancel,
// until one of them (PhonePopup in ReminderPopup.tsx). Kept in this device's storage, so both
// windows see it; ended when SyncR starts (a frame left from a crash).
const MOVING_KEY = 'syncr.phonePopupMoving'
const MOVING_CHANGED = 'syncr-phone-moving-changed'
export function setPhoneMoving(on: boolean) {
  write(MOVING_KEY, on)
  window.dispatchEvent(new Event(MOVING_CHANGED))
}
export const endLeftoverMoving = () => read(MOVING_KEY, false) && setPhoneMoving(false)

// Done: the phone's window stays where it was dragged, on the screen it's on now (most of it)
export async function saveMovedPhonePopup() {
  const win = getCurrentWindow()
  const [position, size, here, main] = await Promise.all([win.outerPosition(), win.outerSize(), currentMonitor(), primaryMonitor()])
  const screen = here ?? main
  if (screen) {
    const isMain = screen.name === main?.name
    const choice = { screen: isMain ? null : screen.name, spot: isMain ? null : screenSpot(screen) }
    saveBackground({
      ...loadBackground(),
      ...screenSaved(choice, 'phone'),
      phonePopupPlace: 'by-hand',
      phonePopupHand: handPlace(screen.workArea, position.x, position.y, size.width, size.height),
    })
  }
  setPhoneMoving(false)
}
export function usePhoneMoving() {
  const [moving, setMoving] = useState(() => read(MOVING_KEY, false))
  useEffect(() => {
    const update = () => setMoving(read(MOVING_KEY, false))
    const onStorage = (e: StorageEvent) => e.key === MOVING_KEY && update()
    window.addEventListener(MOVING_CHANGED, update)
    window.addEventListener('storage', onStorage)
    return () => {
      window.removeEventListener(MOVING_CHANGED, update)
      window.removeEventListener('storage', onStorage)
    }
  }, [])
  return moving
}

// Does the phone pop-up have its own window now? (Settings → Phone → Pop-up)
export function usePhoneOwnWindow() {
  const [own, setOwn] = useState(() => phoneOwnWindow(loadBackground()))
  useEffect(() => onBackgroundChange(() => setOwn(phoneOwnWindow(loadBackground()))), [])
  return own
}

// A click on a card: the main window comes back from the tray / minimized / behind others
async function showMainWindow() {
  const win = getCurrentWindow()
  await win.unminimize()
  await win.show()
  await win.setFocus()
}

// Used by the main window: keeps the pop-up open while reminders are due, emails are new, the
// mouse battery is low or other cards show, and runs its button clicks. Returns true if the
// pop-up couldn't open (then the main window shows the reminders' cards; the others then wait
// for the pop-up, PC only anyway).
// others: how many other cards there are: new videos (VideoAlertCards.tsx), "Added to queue"
// (1 or 0), the filter alert (1 or 0), VirusTotal's (virustotalCards.ts). phone: the phone's (phoneNotices.ts), in their own window when chosen in Settings (if
// that one can't open, they're still in the 📱 list).
export function useReminderPopup(due: DueItem[] | undefined, mails: MailAlert[], battery: LowAlert | null, others: number, phone: number) {
  const [failed, setFailed] = useState(false)
  const phoneOwn = usePhoneOwnWindow()
  const moving = usePhoneMoving()

  // Checked on every change (not just "some due / none due"), so a pop-up closed with
  // Alt+F4 comes back within a minute while reminders are still due
  useEffect(() => {
    if (!isPcApp() || due === undefined || failed) return
    const here = others + (phoneOwn ? 0 : phone)
    keepPopup('popup', due.length > 0 || mails.length > 0 || battery !== null || here > 0, () => setFailed(true))
  }, [due, mails, battery, others, phone, phoneOwn, failed])
  useEffect(() => {
    if (isPcApp()) keepPopup('phone', (phoneOwn && phone > 0) || moving, () => {})
  }, [phone, phoneOwn, moving])

  useEffect(() => {
    if (!isPcApp()) return
    return onPopupMessage(({ id, action }) => {
      if (action === 'unlock') return void showMainWindow()
      if (action === 'battery-open') {
        showMainWindow()
        emit('mouse-battery-open') // App opens Settings on the Mouse battery window
      }
      else if (action === 'battery-done') closeLowAlert()
      else if (action === 'filter-open') {
        showMainWindow()
        emit('air-purifier-open') // App opens Settings → Air purifier (as the strip's menu does)
      }
      else if (action === 'filter-done') closeFilterAlert()
      else if (action.startsWith('queued-')) runQueuedAction(Number(id), action as QueuedAction)
      else if (action.startsWith('video-')) {
        runVideoAlertAction(id, action as VideoAlertAction).catch((error) => console.error(error))
      }
      else if (action.startsWith('mail-')) {
        runMailAction(id, action as MailAction).catch((error) => console.error(error))
      }
      else if (action === 'open') {
        showMainWindow()
        openAlertEvent(id)
      }
      else if (action === 'phone-chat') {
        showMainWindow()
        window.dispatchEvent(new CustomEvent(OPEN_PHONE_CHAT, { detail: id }))
      }
      else runAction(id, action as Exclude<ReminderAction, 'open'>)
    })
  }, [])

  return failed
}

// The "Added to queue" card's clicks; at: which card (a newer one may show by now)
function runQueuedAction(at: number, action: QueuedAction) {
  const note = loadQueuedNote()
  closeQueuedNote(at)
  if (note?.at !== at) return
  if (action === 'queued-open') showQueueInTab() // brings the window up too (App.tsx)
  if (action === 'queued-undo') undoQueued(note).catch((error) => console.error('Link not undone', error))
  if (action === 'queued-watch') {
    playVideo(note.video, note.playlistId) // from the link's time, if it had one (videoPaste.ts)
    void markOpened(note.video.id)
  }
}

// A new-video card's button (VideoAlertCards.tsx). The card goes in every case; the video stays in To
// watch (Play marks it opened, like a click in the list).
async function runVideoAlertAction(id: string, action: VideoAlertAction) {
  removeVideoAlerts([id])
  if (action === 'video-queue') addToQueue(id)
  if (action === 'video-open-tab') {
    showMainWindow()
    window.dispatchEvent(new CustomEvent('open-note', { detail: { id: VIDEO_TAB } }))
  }
  if (action === 'video-play') {
    const video = await db.videos.get(id)
    if (!video) return
    const follow = await db.videoFollows.filter((other) => !other.deleted && other.platform === video.platform && other.channelId === video.channelId).first()
    playVideo({ ...video, watched: false, music: !!follow?.music })
    void markOpened(id)
  }
}
