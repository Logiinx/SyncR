import { useEffect, useState } from 'react'
import { t } from './i18n'
import { emit, listen } from '@tauri-apps/api/event'
import { WebviewWindow } from '@tauri-apps/api/webviewWindow'
import { PhysicalPosition } from '@tauri-apps/api/dpi'
import { availableMonitors, getCurrentWindow, primaryMonitor, type Monitor } from '@tauri-apps/api/window'
import { findScreen, loadBackground, saveBackground, screenChange, screenChoice, type ScreenFor } from './desktop'
import { openAlertEvent, runAction, type DueItem, type ReminderAction } from './dueReminders'
import { runMailAction, type MailAction, type MailAlert } from './mailAlerts'
import { closeLowAlert, type LowAlert } from './mouseBattery'
import { db } from './db'
import { markOpened, VIDEO_TAB } from './video'
import { removeVideoAlerts } from './videoAlerts'
import type { VideoAlertAction } from './VideoAlertCards'
import { playVideo } from './videoPlayer'
import { addToQueue } from './videoQueue'
import { closeQueuedNote, loadQueuedNote } from './queuedNote'
import { showQueueInTab } from './videoPaste'
import { isPcApp } from './platform'

// The desktop reminder pop-up: a small always-on-top window in a corner of the screen (both
// chosen in Settings), shown while reminders are due, new emails came (mailAlerts.ts) or the
// mouse battery is low (mouseBattery.ts), even when SyncR's window is hidden in the tray.
// The main window opens and closes it; the pop-up (ReminderPopup.tsx) shows the reminders
// itself (same database) and sends its button clicks back here, so all changes and syncing
// happen in the main window.

export const POPUP_LABEL = 'reminder-popup'
export const POPUP_WIDTH = 390
export const READER_WIDTH = 600 // while an email is open to read (MailReader.tsx)
const MARGIN = 12 // from the screen edges

// Button clicks from the pop-up to the main window: through Tauri's events in the desktop
// app; through a BroadcastChannel in the browser (only used to test the pop-up page in a tab)
// The battery card: battery-open = a click on its text (the Mouse battery window), battery-done =
// Done or faded
export type BatteryAction = 'battery-open' | 'battery-done'
// The "Added to queue" card (queuedNote.ts): open = a click on its text (the Queue in the Video
// tab), watch = Watch, done = ✕ or faded
export type QueuedAction = 'queued-open' | 'queued-watch' | 'queued-done'
export interface PopupMessage {
  id: string // an event alert's key (DueItem.key), an email's (MailAlert.key, "mail:…"), LOW_ALERT_ID, a video's id or the queued card's time
  action: ReminderAction | MailAction | BatteryAction | VideoAlertAction | QueuedAction
}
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

// Is this page the pop-up? By its window label in the desktop app (works whatever its
// address), or by ?view=reminder-popup (browser test)
export const isPopupPage = () =>
  new URLSearchParams(location.search).get('view') === POPUP_LABEL ||
  (isPcApp() && getCurrentWindow().label === POPUP_LABEL)

// The screen a pop-up shows on (Settings): the chosen one while it's plugged in, else the
// main one. Keeps the chosen screen's name and spot up to date (also called once at start, so
// they're known before Windows next renumbers its screens). of: the other pop-ups' screen, or the
// phone pop-up's own.
export async function popupMonitor(of: ScreenFor = 'popup'): Promise<Monitor | null> {
  const background = loadBackground()
  const main = await primaryMonitor()
  const choice = screenChoice(background, of)
  if (!choice.screen) return main
  const monitors = await availableMonitors()
  const change = screenChange(monitors, main, background, of)
  if (change) saveBackground({ ...loadBackground(), ...change }) // read again: Settings may have saved meanwhile
  return findScreen(monitors, choice) ?? main
}

// Where a pop-up of this height and width (logical pixels) goes: the chosen corner of its screen's work
// area (the screen without the taskbar). In physical pixels with that screen's scale, so it
// also lands right on a second screen with another scale than the main one.
// maxHeight / maxWidth: the most it may grow (logical pixels), the work area's size.
export async function popupPlace(height: number, width = POPUP_WIDTH) {
  return (await popupPlacer())(height, width)
}

// The same, with the screen and corner looked up once: for the many steps of an animation
export async function popupPlacer() {
  const monitor = await popupMonitor()
  const { popupCorner } = loadBackground()
  return (height: number, width = POPUP_WIDTH) => {
    if (!monitor) return { position: new PhysicalPosition(100, 100), scale: 1, maxHeight: 600, maxWidth: 800 }
    const { position, size } = monitor.workArea
    const scale = monitor.scaleFactor
    const margin = MARGIN * scale
    const x = popupCorner.endsWith('left') ? position.x + margin : position.x + size.width - width * scale - margin
    const y = popupCorner.startsWith('top') ? position.y + margin : position.y + size.height - height * scale - margin
    return {
      position: new PhysicalPosition(Math.round(x), Math.round(y)),
      scale,
      maxHeight: size.height / scale - 2 * MARGIN,
      maxWidth: size.width / scale - 2 * MARGIN,
    }
  }
}

let opening = false
let wanted = false // something to show: false once all is done (a pop-up still opening then closes)

async function openPopup(onError: () => void) {
  // Marked at once: two changes in a row (e.g. reminders and emails loading at start) must not
  // both open one, the second would fail and the main window would stop closing the pop-up
  if (opening) return
  opening = true
  let created = false
  try {
    if (await WebviewWindow.getByLabel(POPUP_LABEL)) return
    await createPopup(onError)
    created = true // "opening" ends when Tauri says it's there (createPopup)
  } finally {
    if (!created) opening = false
  }
}

async function createPopup(onError: () => void) {
  const height = 150 // first guess; the pop-up resizes itself to fit
  const { position, scale } = await popupPlace(height)
  const popup = new WebviewWindow(POPUP_LABEL, {
    url: 'index.html?view=reminder-popup',
    title: t('SyncR reminder'),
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
    // See-through, so it can change size at once while only the drawn part grows (opening an
    // email, ReminderPopup.tsx). Windows' shadow would outline the see-through part: the page
    // draws its own border.
    transparent: true,
    shadow: false,
    // Same origin as the main window (https://tauri.localhost, tauri.conf.json), so the pop-up
    // sees the same database. Without it, it loaded from http://… and found no reminders.
    useHttpsScheme: true,
  })
  popup.once('tauri://created', () => {
    opening = false
    if (!wanted) closePopup() // everything was done while it opened
  })
  popup.once('tauri://error', (error) => {
    console.error('Reminder pop-up failed', error)
    opening = false
    onError()
  })
}

async function closePopup() {
  await (await WebviewWindow.getByLabel(POPUP_LABEL))?.destroy()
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
// (1 or 0), the phone's (phoneNotices.ts)
export function useReminderPopup(due: DueItem[] | undefined, mails: MailAlert[], battery: LowAlert | null, others: number) {
  const [failed, setFailed] = useState(false)

  // Checked on every change (not just "some due / none due"), so a pop-up closed with
  // Alt+F4 comes back within a minute while reminders are still due
  useEffect(() => {
    if (!isPcApp() || due === undefined || failed) return
    wanted = due.length > 0 || mails.length > 0 || battery !== null || others > 0
    if (wanted) openPopup(() => setFailed(true)).catch(() => setFailed(true))
    else closePopup()
  }, [due, mails, battery, others, failed])

  useEffect(() => {
    if (!isPcApp()) return
    return onPopupMessage(({ id, action }) => {
      if (action === 'battery-open') {
        showMainWindow()
        emit('mouse-battery-open') // App opens Settings on the Mouse battery window
      }
      else if (action === 'battery-done') closeLowAlert()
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
