import { deviceName } from './device'
import { cancelStuckRequests, isConnected, renewTokenEarly, waitForChanges, warmConnections } from './dropbox'
import { plural, t } from './i18n'
import { read, write } from './localState'
import { endAllSessions } from './noteHistory'
import { RetrySoonError, syncNow, type SyncResult } from './sync'
import { playSyncSign } from './syncSign'

// Runs sync automatically and keeps track of its status for the cloud button.
// Syncs: when started (app open + unlocked), ~1.5 s after the user stops editing, right away
// when the user leaves a note or card editor (then a buzz on a phone: vibrateDone), when the
// window gets focus again, when the connection comes back, when the PC wakes from sleep, when
// the app goes to the background with changes waiting, and when Dropbox reports a change
// (longpoll). At those moments (and on a click) a sync stuck on a dead connection starts over.

export type SyncStatus = 'off' | 'synced' | 'syncing' | 'pending' | 'offline' | 'error'

const EDIT_DELAY_MS = 1000
const SAVE_DELAY_MS = 500 // note and card editors save this long after the last key
const RETRY_SOON_MS = 3000
const RETRY_LATER_MS = 60_000
const FOCUS_MIN_GAP_MS = 5000 // no new sync on focus if the last one was this recent
const MAX_QUICK_RETRIES = 3
const HEARTBEAT_MS = 5000
const WAKE_GAP_MS = 20_000 // the heartbeat came this late: the computer was asleep
const VIBRATION_MS = 20 // the moment syncing is done, on a phone: safe to close the app
// The sync sign waits until nothing was typed for this long: a short pause mid-sentence still
// syncs, but shows no sign
const SIGN_QUIET_MS = 2500

let status: SyncStatus = 'off'
// Same object until the status changes (React's useSyncExternalStore needs that)
// When the last sync finished without an error (shown on hover). Saved, so it's known after a restart.
let lastSuccessAt = read<number | null>('syncr.lastSyncedAt', null)
let snapshot: { status: SyncStatus; errorMessage: string | null; lastSuccessAt: number | null } = {
  status,
  errorMessage: null,
  lastSuccessAt,
}
const listeners = new Set<() => void>()

let enabled = false
let running = false
let changedDuringSync = false
let urgentAfterSync = false // syncSoon() was called during a sync: go again right away
// A click on the cloud during a sync: the sign (syncSign.ts) shows after the next one
let signWanted = false
// A sync sent or received changes: the sign shows once all is sent and typing stopped (signWhenQuiet)
let signDue = false
let signTimer: number | undefined
let lastTypedAt = 0
let buzzWanted = false // the user left the editor: buzz once everything is sent (vibrateDone)
let quickRetries = 0
let failing = false // the last sync ended with an error (already reported)
let lastUnreadable = 0 // unreadable files found by the last sync (sync.ts readFile)
let lastSyncAt = 0
let timer: number | undefined
let cursor: string | null = null
let pollAbort: AbortController | null = null
// The poll is waiting on this cursor and Dropbox has reported nothing (see quietCursor)
let listening: { cursor: string; since: number } | null = null
let heartbeat: number | undefined
let lastBeat = 0

// ---------- Status for the UI ----------

export function getStatus() {
  return snapshot
}

export function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function setStatus(next: SyncStatus, message: string | null = null) {
  status = next
  snapshot = { status: next, errorMessage: message, lastSuccessAt }
  listeners.forEach((listener) => listener())
}

// Short message under the cloud button (shown by SyncButton)
function notify(message: string) {
  window.dispatchEvent(new CustomEvent('sync-notice', { detail: message }))
}

// ---------- Running a sync ----------

function schedule(delay: number) {
  window.clearTimeout(timer)
  timer = window.setTimeout(() => run().catch(() => {}), delay)
}

// manual = the user clicked: problems are always reported. Automatic syncs report an error
// only the first time, not on every retry.
// heard = Dropbox reported a change: maybe only the other device noting its time (devices.ts) or
// a note's history, so a green cloud stays green until there's something to receive.
async function run(manual = false, heard = false): Promise<SyncResult | undefined> {
  if (!enabled) return
  if (running) {
    changedDuringSync = true
    if (manual) signWanted = true
    return
  }
  window.clearTimeout(timer)
  running = true
  changedDuringSync = false
  if (!heard || status !== 'synced') setStatus('syncing')
  const news = () => {
    if (status === 'synced') setStatus('syncing')
  }
  try {
    // Green as soon as everything is sent (sync.ts): the tidy-up steps after it still run, so
    // `running` stays true until they end (markChanged turns the cloud blue again meanwhile)
    // A click on the cloud always asks Dropbox what changed
    const result = await syncNow((sent) => synced(sent, manual), manual ? null : quietCursor(), news)
    cursor = result.cursor // moved past our own writes by the tidy-up
    poll()
    return result
  } catch (e) {
    listening = null // the retry asks Dropbox what changed (until the poll answers again)
    if (!enabled) return // signed out or locked meanwhile: the cloud stays "off"
    console.warn('Sync failed', e)
    const message =
      e instanceof DOMException && e.name === 'TimeoutError'
        ? t('Dropbox isn’t answering')
        : e instanceof Error
          ? e.message
          : String(e)
    if (e instanceof DOMException && e.name === 'AbortError') {
      // Stuck on a dead connection and cancelled (cancelStuckRequests): start over right away
      setStatus('pending')
      schedule(0)
    } else if (e instanceof RetrySoonError && quickRetries < MAX_QUICK_RETRIES) {
      quickRetries++
      setStatus('pending')
      schedule(RETRY_SOON_MS)
    } else if (e instanceof TypeError || !navigator.onLine) {
      // fetch() throws TypeError when there's no connection
      if (manual) notify(t('You’re offline. Changes will sync when you’re back online.'))
      buzzWanted = false // no buzz much later, when it's back
      signWanted = false
      setStatus('offline')
      schedule(RETRY_LATER_MS)
    } else {
      buzzWanted = false
      signWanted = false
      if (manual || !failing) notify(message)
      failing = true
      quickRetries = 0
      setStatus('error', message)
      schedule(RETRY_LATER_MS)
    }
  } finally {
    running = false
    if (changedDuringSync && enabled) syncAfter(urgentAfterSync ? 0 : EDIT_DELAY_MS)
    urgentAfterSync = false
  }
}

// Everything is sent and received: green cloud, buzz, sign, notices
function synced(result: SyncResult, manual: boolean) {
  if (!enabled) return // signed out or locked meanwhile: the cloud stays "off"
  lastSyncAt = Date.now()
  lastSuccessAt = lastSyncAt
  write('syncr.lastSyncedAt', lastSuccessAt)
  quickRetries = 0
  failing = false
  setStatus(changedDuringSync ? 'pending' : 'synced')
  if (!changedDuringSync && (buzzWanted || manual)) vibrateDone()
  if (result.uploaded + result.downloaded + result.deleted + result.conflicts > 0) signDue = true
  if (manual || signWanted) {
    // A click on the cloud: the sign right away
    signDue = false
    window.clearTimeout(signTimer)
    playSyncSign()
  } else signWhenQuiet()
  signWanted = false
  if (!manual && result.conflicts) {
    notify(plural(result.conflicts, '{n} conflict copy created.', '{n} conflict copies created.'))
  }
  // Unreadable files are skipped every sync: told once, and again if their number changes
  if (!manual && result.unreadable && result.unreadable !== lastUnreadable) {
    notify(plural(result.unreadable, '{n} item in Dropbox couldn’t be read and was skipped (saved with another passphrase?).', '{n} items in Dropbox couldn’t be read and were skipped (saved with another passphrase?).'))
  }
  lastUnreadable = result.unreadable
}

// A short buzz on a phone once the user left the editor (keyboard closed, tapped outside) and
// everything is sent: the app can be closed. Not after the syncs that run during pauses in
// typing (user: a pause mid-sentence buzzed); those still sync as before. A click on the cloud
// buzzes too.
function vibrateDone() {
  buzzWanted = false
  // Android ignores this until the page was touched once since it opened
  if (deviceName() === 'phone' && document.visibilityState === 'visible') navigator.vibrate?.(VIBRATION_MS)
}

// The sign that a sync worked (syncSign.ts), user 2026-11-23: only once everything is sent (green
// cloud) and the user stopped typing, not after the syncs during short pauses (it showed all the
// time on a phone). Typing again cancels it until the next sync that ends green.
function signWhenQuiet() {
  window.clearTimeout(signTimer)
  if (!signDue || status !== 'synced') return
  const wait = lastTypedAt + SIGN_QUIET_MS - Date.now()
  if (wait > 0) {
    signTimer = window.setTimeout(signWhenQuiet, wait)
    return
  }
  signDue = false
  playSyncSign()
}

// Like schedule(), but when the app is in the background, starts right away: Android
// pauses timers in hidden apps, so a timer might only fire when the app is opened again.
function syncAfter(delay: number) {
  if (document.visibilityState === 'hidden' || delay === 0) {
    window.clearTimeout(timer)
    run().catch(() => {})
  } else {
    schedule(delay)
  }
}

// The user is done editing for now (left the editor or the app): sync waiting changes
// right away instead of after the usual delay, then buzz. Already sent: buzz now.
export function syncSoon() {
  if (!enabled) return
  lastTypedAt = 0 // done typing: the sign needn't wait (signWhenQuiet)
  // (Green while running = the tidy-up after a sync: all is sent, as below)
  if (running && status !== 'synced') {
    buzzWanted = true
    if (changedDuringSync) urgentAfterSync = true
    return
  }
  if (status === 'pending') {
    buzzWanted = true
    syncAfter(0)
  } else if (status === 'synced') {
    vibrateDone()
    signWhenQuiet()
  }
}

// The user clicked the cloud. Returns undefined if it failed or a sync was already running.
export function syncByUser() {
  if (running) cancelStuckRequests()
  return run(true)
}

// One sync, waiting for its end (and first for one that's running). For what must be up to date
// before it shows (dueReminders.ts). Never throws. At the app's start, sync may be about to be
// turned on (SyncButton): gives that a moment.
export async function syncAndWait() {
  for (let i = 0; !enabled && isConnected() && i < 20; i++) await sleep(50)
  if (!enabled) return
  while (running) await sleep(50)
  await run().catch(() => {})
}

// Before a change the app makes by itself: saving makes this device's copy the newest, so it would
// erase an edit from the other device that hasn't arrived yet. True once everything has arrived
// (or without Dropbox); false: the sync failed, the change waits for the next check.
export async function caughtUp() {
  if (!isConnected()) return true
  const asked = Date.now()
  await syncAndWait()
  return (lastSuccessAt ?? 0) >= asked
}

// ---------- Last sync before closing or updating ----------

const FINAL_SYNC_TIMEOUT_MS = 5000

// Saves waiting edits (and their note history snapshots) and sends everything that's waiting to Dropbox. Gives up after
// 5 seconds (e.g. offline): the changes stay safe on this device and sync next time.
export async function finalSync() {
  const work = async () => {
    await endAllSessions() // saves waiting edits first
    if (!enabled) return
    while (running) await sleep(50) // let a running sync finish first
    if (status !== 'synced') await run()
  }
  await Promise.race([work().catch(() => {}), sleep(FINAL_SYNC_TIMEOUT_MS)])
}

// ---------- Hearing about changes on the other device (longpoll) ----------

const sleep = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms))

// Waiting this long without an answer: Dropbox had nothing to report when the poll began (it
// answers at once if there was), so a sync can skip asking (quietCursor)
const QUIET_AFTER_MS = 1000

// The cursor a sync can trust as up to date without asking Dropbox (sync.ts remoteListing), or
// null. Only while the poll waits, and never after something may have cut its connection
// unnoticed: sleep, focus, back online, a failed sync (stopPoll and onFocus forget it).
function quietCursor() {
  return listening && Date.now() - listening.since >= QUIET_AFTER_MS ? listening.cursor : null
}

function stopPoll() {
  pollAbort?.abort()
  listening = null
}

async function poll() {
  stopPoll()
  const abort = new AbortController()
  pollAbort = abort
  while (enabled && cursor && !abort.signal.aborted && document.visibilityState === 'visible') {
    try {
      listening = { cursor, since: Date.now() }
      const { changes, backoff } = await waitForChanges(cursor, abort.signal).finally(() => {
        if (pollAbort === abort) listening = null
      })
      if (abort.signal.aborted) return
      if (backoff) await sleep(backoff * 1000)
      if (changes) {
        // A successful sync starts a new poll. If one is running already, its poll will
        // report this change again, so nothing is lost.
        if (!running) await run(false, true).catch(() => {})
        return
      }
    } catch (e) {
      if (abort.signal.aborted) return
      console.warn('Waiting for Dropbox changes failed', e)
      await sleep(30_000) // e.g. offline: try again later
    }
  }
}

// ---------- Events ----------

function onLocalChange() {
  markChanged(EDIT_DELAY_MS)
}

// Something changed or is about to (typing, not saved yet): blue cloud, sync after the delay
function markChanged(delay: number) {
  buzzWanted = false // editing again: no buzz until the editor is left again (syncSoon)
  window.clearTimeout(signTimer) // changed again: the sign waits for the sync that follows
  if (running) changedDuringSync = true
  // Once, not at every key. During a sync the cloud spins, except in its tidy-up after green
  if (status !== 'pending' && (!running || status === 'synced')) setStatus('pending')
  syncAfter(delay)
}

// Any typing (note, card, text box). Saves come only 0.5 s after the last key, so they can't
// tell that the user is typing again.
function onTyped(event: Event) {
  lastTypedAt = Date.now() // a waiting sign waits longer (signWhenQuiet checks again)
  // In a note or card: the cloud turns blue at the first key (user 2026-11-23: blue = something
  // waiting), not at the save. The save that follows syncs as usual; this delay only covers a
  // key that changed nothing to save, so the cloud can't stay blue.
  if (!(event.target instanceof Element && event.target.closest('.tiptap'))) return
  markChanged(EDIT_DELAY_MS + SAVE_DELAY_MS)
  warmConnections() // the sync that follows needn't wait for the connection
}

function onVisible() {
  if (document.visibilityState === 'hidden') {
    stopPoll()
    // Going to the background (back button, switching apps): send waiting changes now
    if (status === 'pending') syncAfter(0)
    return
  }
  onFocus()
}

// During a sync, coming back to the window doesn't queue another one (the poll that follows the
// sync reports anything the other device saves meanwhile), but a sync stuck on a dead
// connection starts over. Also after sleep: the next sync asks Dropbox what changed (the poll's
// connection may have died unnoticed).
function onFocus() {
  listening = null
  if (running) {
    cancelStuckRequests()
    return
  }
  if (Date.now() - lastSyncAt > FOCUS_MIN_GAP_MS) schedule(0)
  else poll()
}

function onOnline() {
  listening = null // the poll's connection may have died with the network
  cancelStuckRequests()
  schedule(0)
}

// Much later than planned while on screen: the computer was asleep. Connections from before are
// probably dead, the longpoll too, and the other device may have saved meanwhile.
function onHeartbeat() {
  const now = Date.now()
  if (now - lastBeat > WAKE_GAP_MS && document.visibilityState === 'visible') onFocus()
  lastBeat = now
  renewTokenEarly() // only when it ends within 10 minutes
}

export function startAutoSync() {
  if (enabled) return
  enabled = true
  window.addEventListener('notes-changed', onLocalChange)
  window.addEventListener('input', onTyped, true)
  window.addEventListener('focus', onFocus)
  window.addEventListener('online', onOnline)
  document.addEventListener('visibilitychange', onVisible)
  lastBeat = Date.now()
  heartbeat = window.setInterval(onHeartbeat, HEARTBEAT_MS)
  schedule(0)
}

export function stopAutoSync() {
  if (!enabled) return
  enabled = false
  window.removeEventListener('notes-changed', onLocalChange)
  window.removeEventListener('input', onTyped, true)
  window.removeEventListener('focus', onFocus)
  window.removeEventListener('online', onOnline)
  document.removeEventListener('visibilitychange', onVisible)
  window.clearTimeout(timer)
  window.clearTimeout(signTimer)
  signDue = false
  window.clearInterval(heartbeat)
  stopPoll()
  cursor = null
  setStatus('off')
}
