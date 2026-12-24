import { useSyncExternalStore } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { plural, t } from './i18n'
import { fileSize } from './mailFiles'
import { read, write } from './localState'
import { showFilesNote } from './phoneClipboard'
import { currentPairing, onPairingChange, type Pairing } from './phoneLink'
import { isAndroidApp, isPcApp } from './platform'

// Files sent to the phone (phase 5, release 2), the PC's page. Rust does the work
// (phone_files.rs): one send at a time, each told here as "phone-files" events. Each send is a row
// at the top of the 📱 list (progress, speed, ✕; "Sent" for a few seconds then gone; failed = red
// + Try again) and a thin bar under the 📱 button while one is on its way (mockup phone-send.html
// 2A). Ways to send: the upload arrow in the list's head (Windows' picker) and files dropped on
// the 📱 button (1C), and Explorer's Send to (1D, a switch in Settings → Phone): its outcome also
// shows as the corner line when SyncR isn't in front. Main window only; receiving is the pop-up's
// card (phoneReceived.ts), saved in the folder chosen in Settings → Phone.
// The phone (Android app) gets the same events for its sends (Share, the pickers in Settings →
// PC): the same rows under the pickers (PcFilesRows in PhoneSettings.tsx, mockup
// phone-files-settings.html 2B), no Try again (Android's access to the files ends with the send).

export interface Batch {
  files: number
  bytes: number
  items: string[] // the first top-level names
  count: number // top-level names in all
}
export type Reason = 'cancelled' | 'cancelled-there' | 'lost' | 'unreadable' | 'not-sent' | 'full' | 'not-saved' | 'not-connected' | 'no-answer'
// Sends (`out`) and the phone's files coming in (phoneReceived.ts); `items`, `folder`, `files`,
// `bytes`: what was saved, with "done" of a received batch; `missed`: with "done", how many files
// couldn't be read (skipped, the others arrived), `name` the first one's
export type FilesEvent = {
  id: number
  out: boolean
  what: 'queued' | 'progress' | 'done' | 'failed'
  batch?: Batch
  paths?: string[]
  done?: number
  total?: number
  reason?: Reason
  name?: string | null
  items?: string[]
  folder?: string
  files?: number
  bytes?: number
  missed?: number
  explorer?: boolean
}
export interface SendRow {
  id: number
  paths: string[] // for Try again
  batch: Batch | null // null: failed before it could be read
  state: 'waiting' | 'sending' | 'sent' | 'failed'
  done: number
  total: number
  speed: number | null // bytes a second, once known
  reason: Reason | null
  name: string | null // the unreadable file's (the first one's)
  missed: number // sent, but this many files couldn't be read
  explorer: boolean // sent from Explorer's Send to
}

// "Sent" shows this long, then the row goes
const SENT_SECONDS = 4
// The speed is measured over the last few seconds
const SPEED_SECONDS = 3

// --- The rows ------------------------------------------------------------------------------------

let rows: SendRow[] = []
const samples = new Map<number, { at: number; done: number }[]>()
const watchers = new Set<() => void>()

function change(next: SendRow[]) {
  rows = next
  watchers.forEach((watcher) => watcher())
}

const subscribe = (watcher: () => void) => {
  watchers.add(watcher)
  return () => void watchers.delete(watcher)
}

export const useSends = () => useSyncExternalStore(subscribe, () => rows)

const update = (id: number, patch: Partial<SendRow>) => change(rows.map((row) => (row.id === id ? { ...row, ...patch } : row)))

function remove(id: number) {
  samples.delete(id)
  change(rows.filter((row) => row.id !== id))
}

// Bytes a second over the last few seconds, once 1 s is known (ids are shared by sends and
// received batches: one counter in Rust)
export function speedOf(id: number, done: number) {
  const now = Date.now()
  const kept = (samples.get(id) ?? []).filter((sample) => now - sample.at <= SPEED_SECONDS * 1000)
  kept.push({ at: now, done })
  samples.set(id, kept)
  const first = kept[0]
  const seconds = (now - first.at) / 1000
  return seconds >= 1 ? (done - first.done) / seconds : null
}

// Explorer's send ended while SyncR isn't in front (hidden in the tray, minimized or behind
// Explorer): the outcome as the corner line (the row stays in the 📱 list)
function fromExplorer(row: SendRow | undefined) {
  if (!row?.explorer || document.hasFocus()) return
  const phone = currentPairing()?.name ?? ''
  if (row.state === 'failed' || row.missed > 0) return showFilesNote(sendLine(row), true)
  const one = row.batch?.count === 1 && row.batch.items[0]
  showFilesNote(one ? t('{file} sent to {name}', { file: one, name: phone }) : plural(row.batch?.files ?? 0, '{n} file sent to {name}', '{n} files sent to {name}', { name: phone }), false)
}

const rowOf = (id: number) => rows.find((row) => row.id === id)

function onEvent(event: FilesEvent) {
  const { id } = event
  if (!event.out) {
    // Receiving: the pop-up's card (phoneReceived.ts), only its speed is measured here
    if (event.what === 'done' || event.what === 'failed') samples.delete(id)
    return
  }
  const explorer = event.explorer ?? false
  switch (event.what) {
    case 'queued':
      change([...rows, { id, paths: event.paths ?? [], batch: event.batch ?? null, state: 'waiting', done: 0, total: event.batch?.bytes ?? 0, speed: null, reason: null, name: null, missed: 0, explorer }])
      return
    case 'progress':
      update(id, { state: 'sending', done: event.done ?? 0, total: event.total ?? 0, speed: speedOf(id, event.done ?? 0) })
      return
    case 'done':
      samples.delete(id)
      update(id, { state: 'sent', missed: event.missed ?? 0, name: event.name ?? null })
      fromExplorer(rowOf(id))
      if (event.missed) return // stays until closed: a file is missing there
      setTimeout(() => remove(id), SENT_SECONDS * 1000)
      return
    case 'failed': {
      samples.delete(id)
      if (event.reason === 'cancelled') return remove(id) // the ✕: nothing more to say
      const failed = { state: 'failed' as const, reason: event.reason ?? 'lost', name: event.name ?? null, speed: null }
      if (rows.some((row) => row.id === id)) update(id, failed)
      // Failed before it was queued (a file it couldn't read). No paths: a send from before this page
      // was there (Share, then SyncR opened): Android's notification says it
      else if (event.paths) change([...rows, { id, paths: event.paths, batch: null, done: 0, total: 0, missed: 0, explorer, ...failed }])
      fromExplorer(rowOf(id))
    }
  }
}

// --- Actions -------------------------------------------------------------------------------------

export function sendFiles(paths: string[], explorer = false) {
  if (paths.length > 0) void invoke('phone_files_send', { paths, explorer }).catch((error) => console.error('Phone files:', error))
}

// The upload arrow: Windows' picker (files only: it can't mix files and folders)
export async function pickAndSend() {
  try {
    const paths = await invoke<string[] | null>('phone_files_pick')
    if (paths) sendFiles(paths)
  } catch (error) {
    console.error('Phone files:', error)
  }
}

// The phone's "Choose…" rows: Android's picker; what's picked is sent by Android (FileTransfers.kt)
export function pickOnPhone(folder: boolean) {
  void invoke('phone_files_pick', { folder }).catch((error) => console.error('Phone files:', error))
}

// The row's ✕: cancels a send (also one still waiting), or takes an ended row away
export function closeSend(row: SendRow) {
  if (row.state === 'failed' || row.state === 'sent') remove(row.id)
  else void invoke('phone_files_cancel', { id: row.id }).catch((error) => console.error('Phone files:', error))
}

// Before SyncR closes (Quit, an update): the transfers stop and remove what they had saved
// (3 s at most), so no cut file stays on this PC
export async function endTransfers() {
  if (isPcApp()) await invoke('phone_files_end').catch((error) => console.error('Phone files:', error))
}

export function tryAgain(row: SendRow) {
  remove(row.id)
  sendFiles(row.paths)
}

// Files dropped on the 📱 button: a page never sees their paths, so they go to WebView2, which
// gives Rust the paths (phone_files.rs, watch_drops). Text, not an object: see there
type WebView = { postMessageWithAdditionalObjects?: (message: string, objects: FileList) => void }
export function sendDropped(files: FileList) {
  const webview = (window as unknown as { chrome?: { webview?: WebView } }).chrome?.webview
  if (files.length > 0) webview?.postMessageWithAdditionalObjects?.('syncr-phone-drop', files) // i18n-ok
}

// --- The row's words -----------------------------------------------------------------------------

export const baseName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path

// The file's or folder's name, or "3 files"
export function sendTitle(row: SendRow) {
  if (row.batch) return row.batch.count === 1 && row.batch.items[0] ? row.batch.items[0] : plural(row.batch.files, '{n} file', '{n} files')
  return row.paths.length === 1 ? baseName(row.paths[0]) : plural(row.paths.length, '{n} file', '{n} files')
}

function timeLeft(seconds: number) {
  if (seconds < 60) return t('about {n} s left', { n: Math.max(1, Math.round(seconds)) })
  if (seconds < 3600) return t('about {n} min left', { n: Math.round(seconds / 60) })
  return t('about {n} h left', { n: Math.round(seconds / 3600) })
}

// "1.4 GB of 3.4 GB · 48 MB/s · about 40 s left": a send's row and a receiving card
export function progressLine(done: number, total: number, speed: number | null) {
  const parts = [t('{done} of {total}', { done: fileSize(done), total: fileSize(total) })]
  if (speed && speed > 0) {
    parts.push(t('{speed}/s', { speed: fileSize(speed) }))
    if (total > done) parts.push(timeLeft((total - done) / speed))
  }
  return parts.join(' · ')
}

// The files that couldn't be read while the others went: "photo.jpg", "photo.jpg and 2 more"
export function missedNames(missed: number, name: string | null) {
  const file = name || t('a file')
  return missed > 1 ? plural(missed - 1, '{file} and {n} more', '{file} and {n} more files', { file }) : file
}

// The line under the name; failed (or a file missing) = shown in red, sent in green
export function sendLine(row: SendRow): string {
  const phone = currentPairing()?.name ?? ''
  switch (row.state) {
    case 'waiting':
      return t('Waiting…')
    case 'sent': {
      const total = row.batch?.files ?? 0
      return row.missed > 0 ? t('{n} of {total} sent: couldn’t read {file}', { n: total - row.missed, total, file: missedNames(row.missed, row.name) }) : t('Sent')
    }
    case 'sending':
      return progressLine(row.done, row.total, row.speed)
  }
  switch (row.reason) {
    case 'cancelled-there':
      return t('Not sent: cancelled on {name}', { name: phone })
    case 'unreadable':
      return row.name ? t('Not sent: couldn’t read {file}', { file: row.name }) : t('Not sent: a file couldn’t be read')
    case 'full':
      return t('Not sent: {name}’s storage is full', { name: phone })
    case 'not-saved':
      return t('Not sent: {name} couldn’t save the files', { name: phone })
    case 'not-connected':
      return t('Not sent: {name} isn’t connected', { name: phone })
    case 'no-answer':
      return t('Not sent: {name} didn’t answer', { name: phone })
    default:
      return t('Not sent: the link was cut')
  }
}

// The thin bar under the 📱 button: shown while something is waiting or sending; how far the one
// sending is (0 while waiting). null: nothing on its way.
export function barShare(all: SendRow[]): number | null {
  const going = all.filter((row) => row.state === 'waiting' || row.state === 'sending')
  if (going.length === 0) return null
  const sending = going.find((row) => row.state === 'sending')
  return sending && sending.total > 0 ? Math.min(1, sending.done / sending.total) : 0
}

// --- A file drag over the window -----------------------------------------------------------------

// True while files from outside (Explorer, the desktop) are dragged over the window: the 📱
// button lights up, and its open list lets the drag through to it. A drag started in the page
// (an image in a note) doesn't count.
let fileDrag = false
const dragWatchers = new Set<() => void>()

function setFileDrag(on: boolean) {
  if (on === fileDrag) return
  fileDrag = on
  dragWatchers.forEach((watcher) => watcher())
}

export const useFileDrag = () =>
  useSyncExternalStore(
    (watcher) => {
      dragWatchers.add(watcher)
      return () => void dragWatchers.delete(watcher)
    },
    () => fileDrag,
  )

function watchFileDrags() {
  let inPage = false
  let depth = 0 // dragenter/dragleave come for every element crossed
  const fromOutside = (e: DragEvent) => !inPage && (e.dataTransfer?.types.includes('Files') ?? false)
  const end = () => {
    inPage = false
    depth = 0
    setFileDrag(false)
  }
  window.addEventListener('dragstart', () => (inPage = true), true)
  window.addEventListener('dragend', end, true)
  window.addEventListener(
    'dragenter',
    (e) => {
      if (!fromOutside(e)) return
      depth++
      setFileDrag(true)
    },
    true,
  )
  window.addEventListener(
    'dragleave',
    (e) => {
      if (!fromOutside(e)) return
      depth = Math.max(0, depth - 1)
      if (depth === 0) setFileDrag(false)
    },
    true,
  )
  // Later, not now: a real drop lets the page update between listeners, and the 📱 button's
  // onDrop would then find no file drag and skip the files
  window.addEventListener('drop', () => setTimeout(end), true)
}

// --- Settings → Phone: the save folder, Explorer's Send to -------------------------------------

// The folder chosen for the phone's files (this PC only); none: Downloads\SyncR
const FOLDER_KEY = 'syncr.phoneFilesFolder'

// Tells Rust the chosen folder; gives the one in use
const applyFolder = (path: string | null) => invoke<string>('phone_files_folder', { path })
export const saveFolder = () => applyFolder(read<string | null>(FOLDER_KEY, null))

// "Change…": Windows' folder picker; the folder now in use, or null when cancelled
export async function pickSaveFolder(): Promise<string | null> {
  const path = await invoke<string | null>('phone_files_pick_folder')
  if (!path) return null
  write(FOLDER_KEY, path)
  return applyFolder(path)
}

// The switch: on = "<phone> (SyncR)" is in Explorer's Send to
export const sendToOn = () => invoke<boolean>('phone_files_send_to_on')
export const setSendTo = (phone: string | null) => invoke('phone_files_send_to', { phone })

// Paired (also when read at start): an existing shortcut is made again, so it points at this
// SyncR with this phone's name. Forgotten (here or on the phone): the shortcut goes.
function followSendTo() {
  let was: Pairing | null = null
  const follow = () => {
    const now = currentPairing()
    if (now && !was) void sendToOn().then((on) => on && setSendTo(now.name)).catch((error) => console.error('Send to:', error))
    else if (!now && was) void setSendTo(null).catch((error) => console.error('Send to:', error))
    was = now
  }
  onPairingChange(follow)
  follow()
}

// Explorer's sends wait in Rust until this page is ready (after the PIN unlock)
async function takeFromExplorer() {
  try {
    for (const paths of await invoke<string[][]>('phone_files_explorer_take')) sendFiles(paths, true)
  } catch (error) {
    console.error('Phone files:', error)
  }
}

// --- Start ---------------------------------------------------------------------------------------

// Main window only (main.tsx), once unlocked; on the phone only its sends' rows
export async function startPhoneFiles() {
  if (isAndroidApp()) return void (await listen<FilesEvent>('phone-files', ({ payload }) => onEvent(payload)))
  if (!isPcApp()) return
  watchFileDrags()
  void saveFolder().catch((error) => console.error('Phone files folder:', error))
  followSendTo()
  await listen<FilesEvent>('phone-files', ({ payload }) => onEvent(payload))
  await listen('phone-files-explorer', () => void takeFromExplorer())
  void takeFromExplorer()
}
