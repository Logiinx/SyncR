import { useSyncExternalStore } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { plural, t } from './i18n'
import { fileSize } from './mailFiles'
import { baseName, missedNames, progressLine, speedOf, type Batch, type FilesEvent, type Reason } from './phoneFiles'
import { currentPairing } from './phoneLink'
import { isPcApp } from './platform'

// Files coming in from the phone (phase 5, release 2), the PC's page: each batch is a card in the
// pop-up, with the phone's cards (mockup phone-send.html 2B). While it comes in: its name, how far
// it is, a bar, ✕ to cancel; done: Open (the file, or the folder for several) · Show in folder ·
// ✕; failed: why, in red. Small batches (done within 1 s) only show the done card. Rust does the
// work (phone_files.rs) and tells every window ("phone-files" events), but the pop-up window only
// exists while it shows something: so the main window keeps the cards in this device's storage,
// where the pop-up reads them (like the clipboard's line, phoneClipboard.ts). Memory of a session
// only: emptied when SyncR starts.

export interface Received {
  id: number
  phone: string // the phone's name
  batch: Batch | null // null: failed before it said what it holds
  state: 'receiving' | 'received' | 'failed'
  shown: boolean // in the pop-up: after SHOW_AFTER_MS, or once ended
  done: number
  total: number
  speed: number | null // bytes a second, once known
  at: number // ms: when it began, then when it ended
  items: string[] // received: the top-level files and folders saved (full paths)
  folder: string // received: where
  bytes: number // received: in all
  reason: Reason | null // failed: why
  missed: number // received, but this many files couldn't be read on the phone
  missedName: string | null // the first one's name
  problem: boolean // Open or Show in folder didn't work (moved or deleted since)
}

// A batch still coming in after this long gets its card (sooner: only the done card)
const SHOW_AFTER_MS = 1000
const KEY = 'syncr.phoneReceived'
const CHANGED = 'phone-received-change' // i18n-ok

// --- The cards (in this device's storage, so every window sees them) -----------------------------

let cachedRaw: string | null = null
let cached: Received[] = []

// Read again only when the stored text changed (the same list otherwise, for React)
function load(): Received[] {
  const raw = localStorage.getItem(KEY)
  if (raw !== cachedRaw) {
    cachedRaw = raw
    try {
      cached = raw ? (JSON.parse(raw) as Received[]) : []
    } catch {
      cached = []
    }
  }
  return cached
}

function save(list: Received[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(list))
  } catch {
    // storage full or blocked: the cards just don't change
  }
  window.dispatchEvent(new Event(CHANGED)) // this window; others get "storage"
}

// Always from what's stored: the pop-up and the main window both change it
const update = (id: number, patch: Partial<Received>) => save(load().map((card) => (card.id === id ? { ...card, ...patch } : card)))
const remove = (id: number) => save(load().filter((card) => card.id !== id))

function subscribe(watcher: () => void) {
  const onStorage = (e: StorageEvent) => e.key === KEY && watcher()
  window.addEventListener(CHANGED, watcher)
  window.addEventListener('storage', onStorage)
  return () => {
    window.removeEventListener(CHANGED, watcher)
    window.removeEventListener('storage', onStorage)
  }
}

const shownCards = () => load().filter((card) => card.shown)
let shownRaw = ''
let shown: Received[] = []
function shownSnapshot() {
  const next = shownCards()
  const raw = JSON.stringify(next)
  if (raw !== shownRaw) {
    shownRaw = raw
    shown = next
  }
  return shown
}

// The cards the pop-up shows, oldest first
export const useReceived = () => useSyncExternalStore(subscribe, shownSnapshot)
// How many (the main window: is the pop-up needed); the same number doesn't redraw
export const useReceivedCount = () => useSyncExternalStore(subscribe, () => shownCards().length)

// --- The main window: Rust's events --------------------------------------------------------------

function onEvent(event: FilesEvent) {
  if (event.out) return // sends: phoneFiles.ts
  const { id } = event
  const now = Date.now()
  switch (event.what) {
    case 'queued': {
      const card: Received = {
        id,
        phone: currentPairing()?.name ?? '',
        batch: event.batch ?? null,
        state: 'receiving',
        shown: false,
        done: 0,
        total: event.batch?.bytes ?? 0,
        speed: null,
        at: now,
        items: [],
        folder: '',
        bytes: 0,
        reason: null,
        missed: 0,
        missedName: null,
        problem: false,
      }
      save([...load(), card])
      setTimeout(() => {
        if (load().some((other) => other.id === id && other.state === 'receiving')) update(id, { shown: true })
      }, SHOW_AFTER_MS)
      return
    }
    case 'progress':
      update(id, { done: event.done ?? 0, total: event.total ?? 0, speed: speedOf(id, event.done ?? 0) })
      return
    case 'done':
      update(id, { state: 'received', shown: true, at: now, items: event.items ?? [], folder: event.folder ?? '', bytes: event.bytes ?? 0, missed: event.missed ?? 0, missedName: event.name ?? null })
      return
    case 'failed': {
      if (event.reason === 'cancelled') return remove(id) // the card's ✕: nothing more to say
      const failed = { state: 'failed' as const, shown: true, at: now, reason: event.reason ?? 'lost' }
      if (load().some((card) => card.id === id)) return update(id, failed)
      // Failed before it said what it holds (the save folder couldn't be made)
      save([...load(), { id, phone: currentPairing()?.name ?? '', batch: null, done: 0, total: 0, speed: null, items: [], folder: '', bytes: 0, missed: 0, missedName: null, problem: false, ...failed }])
    }
  }
}

// Main window only (main.tsx)
export async function startPhoneReceived() {
  if (!isPcApp()) return
  save([]) // cards left from the last time SyncR ran
  await listen<FilesEvent>('phone-files', ({ payload }) => onEvent(payload))
}

// --- The pop-up: the card's buttons --------------------------------------------------------------

// ✕: cancels a batch coming in (its card goes once Rust says so), or closes an ended card
export function closeReceived(card: Received) {
  if (card.state === 'receiving') void invoke('phone_files_cancel', { id: card.id }).catch((error) => console.error('Phone files:', error))
  else remove(card.id)
}

// Faded by itself (an ended card)
export const fadeReceived = (id: number) => remove(id)

// Open: the file or folder when there's one, else the save folder. The card goes once it worked.
export function openReceived(card: Received) {
  const path = card.items.length === 1 ? card.items[0] : card.folder
  void act(card, 'phone_files_open', path)
}

// Show in folder: Explorer with the (first) item selected
export function showReceived(card: Received) {
  void act(card, 'phone_files_show', card.items[0] ?? card.folder)
}

async function act(card: Received, command: string, path: string) {
  try {
    await invoke(command, { path })
    remove(card.id)
  } catch (error) {
    console.error('Phone files:', error)
    update(card.id, { problem: true })
  }
}

// A card's key among the pop-up's fading cards (ReminderPopup.tsx). Coming in: never fades.
// `version`: once ended, its delay starts again.
const FADE_PREFIX = 'received:' // i18n-ok
export const receivedFadeKey = (id: number) => FADE_PREFIX + id
export const receivedIdOf = (key: string) => (key.startsWith(FADE_PREFIX) ? Number(key.slice(FADE_PREFIX.length)) : null)
export const receivedFadeCards = (cards: Received[]) =>
  cards.map((card) => ({ key: receivedFadeKey(card.id), opened: card.state === 'receiving', version: card.state === 'receiving' ? 0 : 1 }))

// --- The card's words ----------------------------------------------------------------------------

// The file's or folder's name, or "3 files"
export function receivedTitle(card: Received) {
  const batch = card.batch
  if (!batch) return t('Files from {name}', { name: card.phone })
  if (batch.count === 1) return card.items[0] ? baseName(card.items[0]) : (batch.items[0] ?? '') // saved as "photo (1).jpg"?
  return plural(batch.files, '{n} file', '{n} files')
}

// "Downloads\SyncR" for a folder in the user's own folder (the whole path in the tooltip)
export const shortFolder = (folder: string) => folder.replace(/^[a-z]:\\users\\[^\\]+\\/i, '')

// The line under the name; failed (or a file missing) = shown in red
export function receivedLine(card: Received): string {
  switch (card.state) {
    case 'receiving':
      return progressLine(card.done, card.total, card.speed)
    case 'received':
      if (card.missed > 0) {
        const total = card.batch?.files ?? 0
        return t('{n} of {total} received: couldn’t read {file}', { n: total - card.missed, total, file: missedNames(card.missed, card.missedName) })
      }
      return t('Received in {folder} · {size}', { folder: shortFolder(card.folder), size: fileSize(card.bytes) })
  }
  switch (card.reason) {
    case 'cancelled-there':
      return t('Not received: cancelled on {name}', { name: card.phone })
    case 'full':
      return t('Not received: no space left on this PC')
    case 'not-saved':
      return t('Not received: the save folder couldn’t be used')
    case 'not-sent':
      return t('Not received: {name} couldn’t read the files', { name: card.phone })
    default:
      return t('Not received: the link was cut')
  }
}
