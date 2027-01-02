import { useEffect, useState, useSyncExternalStore } from 'react'
import { invoke } from './invoke'
import { listen } from '@tauri-apps/api/event'
import { isPcApp } from './platform'
import { getSecret, PHONE_APPS_SECRET, setSecret } from './secrets'

// The phone's notifications on the PC (phase 3), the page's side: the list lives in Rust
// (phone_notifications.rs, memory only, empty while the link is down), which says when it
// changed. PC only. Shown by the 📱 button in the title bar (PhoneButton.tsx).

export type PhoneNotice = {
  key: string
  app: string // the app's package name
  title: string
  lines: string[]
  time: number // the time it shows (ms, the phone's clock)
  posted: number
  picture: string | null // a contact's photo (base64 PNG)
  silent: boolean
  buttons: NoticeButton[] // its own buttons the PC can press (none opening an app on the phone)
  chat?: NoticeChat // a chat app's notification (phase 4): the messages it holds now
  call?: { own: boolean } // a call ringing now (own: the phone's, not another app's); its only button = Decline
}

// Ringing calls apart from the other notifications: their own cards (CallCards in PhoneCards.tsx)
export const splitCalls = (notices: PhoneNotice[]) => ({
  calls: notices.filter((notice) => notice.call),
  others: notices.filter((notice) => !notice.call),
})

// A chat notification's messages (usually the unread ones and your replies since), oldest first
export type NoticeChat = { id: string; group: boolean; messages: ChatMessage[] }

// `index` = its place in Android's list, `reply` = it takes a text (Reply)
export type NoticeButton = { index: number; title: string; reply: boolean }

export type PhoneApp = { app: string; name: string; icon: string | null } // icon: base64 PNG
// last: when its last notification came (since the phone's reader started; ms, the PC's clock),
// icon: base64 PNG
export type PhoneAppRow = { app: string; name: string; last: number | null; icon?: string | null }
// access: SyncR has notification access on the phone
export type PhoneAppList = { access: boolean; apps: PhoneAppRow[] }

export type PhoneNotices = {
  notices: PhoneNotice[] // newest first
  apps: Record<string, PhoneApp>
  appList: PhoneAppList | null // the phone's apps, once asked
}

const listeners = new Set<() => void>()
let state: PhoneNotices = { notices: [], apps: {}, appList: null }

function set(change: Partial<PhoneNotices>) {
  state = { ...state, ...change }
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export const usePhoneNotices = () => useSyncExternalStore(subscribe, () => state)

async function refresh() {
  const shown = await invoke<{ notices: PhoneNotice[]; apps: PhoneApp[] }>('phone_notices').catch((error) => {
    console.error('Phone notifications could not be read', error)
    return null
  })
  if (!shown) return
  const apps = { ...state.apps }
  for (const app of shown.apps) apps[app.app] = app
  set({ notices: shown.notices, apps })
}

// Dismissed on the PC: gone here and on the phone
export function dismissPhoneNotices(keys: string[]) {
  set({ notices: state.notices.filter((notice) => !keys.includes(notice.key)) })
  void invoke('phone_notices_dismiss', { keys }).catch((error) => console.error('Phone notification not dismissed', error))
}

// A reminder done or postponed on the PC: the phone's Calendar notification for that event goes
// too (user, 2026-12-14), even if Calendar isn't let through. Link down: Rust keeps it and sends
// it once linked again, while forMs lasts (6 h at most; a postponed one: until its new alert).
export function clearCalendarOnPhone(title: string, forMs: number) {
  if (!isPcApp() || !title.trim() || forMs <= 0) return
  void invoke('phone_calendar_done', { title, forMs: Math.round(forMs) }).catch((error) => console.error('Calendar notification not cleared on the phone', error))
}

// An email read, archived or deleted on the PC: its Gmail notification on the phone goes too (user,
// 2027-01-02), even if Gmail isn't let through. Link down: Rust keeps it, 6 h at most.
export function clearGmailOnPhone({ account, from, subject, date }: { account: string; from: string; subject: string; date: number }) {
  if (!isPcApp()) return
  void invoke('phone_mail_done', { mail: { account, from, subject, at: date } }).catch((error) => console.error('Gmail notification not cleared on the phone', error))
}

// The PC pop-up's phone cards (step 4): Rust keeps them (also while the link is down, until closed
// or gone from the phone) and tells every window when they change. Read by the main window (it
// opens the pop-up) and by the pop-up (it shows them). Empty outside the PC app.
export type PhonePopped = { notices: PhoneNotice[]; apps: Record<string, PhoneApp> }

export function usePhonePopped() {
  const [popped, setPopped] = useState<PhonePopped>({ notices: [], apps: {} })
  useEffect(() => {
    if (!isPcApp()) return
    let live = true
    const read = () =>
      invoke<{ notices: PhoneNotice[]; apps: PhoneApp[] }>('phone_popped')
        .then(({ notices, apps }) => live && setPopped({ notices, apps: Object.fromEntries(apps.map((app) => [app.app, app])) }))
        .catch((error) => console.error('Phone pop-up cards could not be read', error))
    const stop = listen('phone-popped', () => void read())
    void stop.then(read)
    return () => {
      live = false
      void stop.then((unlisten) => unlisten())
    }
  }, [])
  return popped
}

// The chats the PC kept (phase 4): every message their notifications showed since the PC app
// opened, also once read on the phone. Rust keeps them (phone_notifications.rs, memory only); read
// only while something shows them, again at each change. Empty outside the PC app.
export type ChatMessage = { from: string | null; text: string; time: number } // from: null = you
export type KeptChat = {
  app: string
  id: string
  title: string
  group: boolean
  picture: string | null
  messages: ChatMessage[] // oldest first
  key: string | null // its notification on the phone now (unread, Reply possible)
  gaps: number[] // messages may be missing just before the first one at each of these times
}
// read: false until first read (a chat asked for by the pop-up waits for it)
export type PhoneChats = { chats: KeptChat[]; apps: Record<string, PhoneApp>; read: boolean } // newest first

// One chat's id among all apps' (`app`: package name, `id`: the chat's id in it)
export const chatId = (chat: { app: string; id: string }) => `${chat.app}\n${chat.id}` // i18n-ok

export function usePhoneChats() {
  const [chats, setChats] = useState<PhoneChats>({ chats: [], apps: {}, read: false })
  useEffect(() => {
    if (!isPcApp()) return
    let live = true
    const read = () =>
      invoke<{ chats: KeptChat[]; apps: PhoneApp[] }>('phone_chats')
        .then(({ chats, apps }) => live && setChats({ chats, apps: Object.fromEntries(apps.map((app) => [app.app, app])), read: true }))
        .catch((error) => console.error('Phone chats could not be read', error))
    const stop = listen('phone-notices', () => void read())
    void stop.then(read)
    return () => {
      live = false
      void stop.then((unlisten) => unlisten())
    }
  }, [])
  return chats
}

// Faded in the pop-up: gone from it, still on the phone and in the 📱 list
export function closePhonePopped(keys: string[]) {
  void invoke('phone_popped_close', { keys }).catch((error) => console.error('Phone pop-up card not closed', error))
}

// Presses one of a notification's own buttons on the phone (Reply: with the text): true once the
// phone did; false when not connected, the notification or button is gone, or the app refused
export const pressPhoneButton = (key: string, index: number, text?: string) =>
  invoke<boolean>('phone_notice_act', { key, index, text: text ?? null }).catch((error) => {
    console.error('Phone notification button not pressed', error)
    return false
  })

// Is `shown` this reply as the phone sent it back: a long one comes cut, "…" at its end
// (phone_notifications.rs, MAX_MESSAGE)
export function sameReply(shown: string, sent: string) {
  const [a, b] = [shown.trim(), sent.trim()]
  return a === b || (a.length > 500 && a.endsWith('…') && b.startsWith(a.slice(0, -1).trimEnd()))
}

// Asks the phone for its app list (arrives in `appList`); false if not connected
export const askPhoneApps = () => invoke<boolean>('phone_apps').catch(() => false)

// Which apps are sent (Settings → Phone, step 6; mockup phone-notifications.html 3C): `on` off =
// none; else only the picked apps, or all except them (`except`). Bells: the sent apps in `quiet`
// only go in the 📱 list, never pop up. The picked apps' names and icons are kept so they show
// while the phone isn't connected. Kept on the PC with the sign-ins (behind the PIN lock), never
// synced, kept after Forget (user, 2026-12-04).
export type PhoneAppPicks = {
  on: boolean
  except: boolean
  picked: Record<string, { name: string; icon: string | null }>
  quiet: string[]
}

const NO_PICKS: PhoneAppPicks = { on: true, except: false, picked: {}, quiet: [] }

function readPicks(): PhoneAppPicks {
  try {
    const stored = getSecret(PHONE_APPS_SECRET)
    return stored ? { ...NO_PICKS, ...(JSON.parse(stored) as Partial<PhoneAppPicks>) } : NO_PICKS
  } catch {
    return NO_PICKS
  }
}

let picks: PhoneAppPicks | null = null // read once unlocked (the secret is behind the PIN)
const pickListeners = new Set<() => void>()

export function usePhoneAppPicks() {
  return useSyncExternalStore(
    (listener) => {
      pickListeners.add(listener)
      return () => pickListeners.delete(listener)
    },
    () => (picks ??= readPicks()),
  )
}

// Saves the picks and tells Rust (the phone gets the new filter at once if connected)
export function savePhoneAppPicks(next: PhoneAppPicks) {
  picks = next
  void setSecret(PHONE_APPS_SECRET, JSON.stringify(next))
  for (const listener of pickListeners) listener()
  void sendPicks(next)
}

// Is this app sent to the PC with these picks
export const appSent = (picks: PhoneAppPicks, app: string) => picks.on && (app in picks.picked) !== picks.except

function sendPicks(picks: PhoneAppPicks) {
  // calls: the phone's own always (the app showing them isn't in the list), other apps' if sent
  const filter = picks.on
    ? { except: picks.except, apps: Object.keys(picks.picked), calls: true }
    : { except: false, apps: [], calls: false }
  return invoke('phone_notice_apps', { filter, quiet: picks.quiet }).catch((error) => console.error('Phone apps not set', error))
}

// Gmail on the phone (user, 2026-12-04): its notifications for the addresses Mail checks stay in
// the 📱 list but never pop up (the mail's own card does), and one appearing or going (read or
// deleted on the phone) makes Mail check at once, then again after a few seconds (the Gmail app
// may clear its notification before Google has the change). `emails`: the addresses Mail checks
// now. PC only; runs until the returned function stops it.
const MAIL_AGAIN_MS = 5000

export function watchPhoneMail(emails: () => string[], check: () => void) {
  const tell = (list: string[]) =>
    void invoke('phone_mail_accounts', { emails: list }).catch((error) => console.error('Phone mail addresses not set', error))
  const onChange = () => tell(emails())
  let again = 0
  const stop = listen('phone-mail', () => {
    check()
    window.clearTimeout(again)
    again = window.setTimeout(check, MAIL_AGAIN_MS)
  })
  onChange()
  window.addEventListener('gmail-change', onChange)
  return () => {
    window.removeEventListener('gmail-change', onChange)
    window.clearTimeout(again)
    void stop.then((unlisten) => unlisten())
    tell([]) // Mail turned off: the phone's Gmail pops up again
  }
}

// At start, on the PC, before the link starts (phoneLink.ts): the picks go to Rust first, so the
// phone gets them at the first connection
export async function startPhoneNotices() {
  picks = readPicks() // read again: a read before the unlock may have cached none
  for (const listener of pickListeners) listener()
  await sendPicks(picks)
  await listen('phone-notices', () => void refresh())
  // The phone says how long ago: made a time at once, or it would drift while Settings stays open
  await listen<PhoneAppList>('phone-apps', ({ payload }) => {
    const now = Date.now()
    set({ appList: { ...payload, apps: payload.apps.map((row) => ({ ...row, last: row.last === null ? null : now - row.last })) } })
  })
  await refresh()
}
