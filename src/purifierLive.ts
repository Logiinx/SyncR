import { useSyncExternalStore } from 'react'
import { read, write } from './localState'
import { isTauri } from '@tauri-apps/api/core'
import { invoke } from './invoke'
import { t } from './i18n'
import { isAndroidApp, isPcApp } from './platform'
import { FILTER_ARMED_KEY, loadFilterAlert, saveFilterAlert } from './filterAlert'
import { LIVE_KEY, getAirPurifier, loadLive, problemText, subscribeAirPurifier, useSavedLive, type PurifierLive } from './airPurifier'
import {
  VesyncError,
  clearTimer,
  readStatus,
  readTimer,
  resetFilter,
  setChildLock,
  setDisplay,
  setLevel,
  setPower,
  setPreference,
  setMode,
  setTimer,
  subscribeVesync,
  tileLink,
  vesyncReady,
  type AutoPreference,
  type PurifierMode,
  type PurifierStatus,
  type VesyncProblem,
} from './vesync'

// The air purifier's latest state (PC and Android apps, main window only): read from VeSync every
// Settings → Air purifier → Refresh readings (the phone: only while its page is open, watchPurifier),
// and right away when the remote or that page opens (checkNow). The
// remote's changes go through here too (send): shown at once, undone with a short message if
// VeSync refuses. Kept in localStorage so the PC's pop-up window (the remote) can read it and
// follow it through "storage" events (LIVE_KEY, airPurifier.ts); nothing private in it (readings,
// the purifier's settings). The PC's taskbar strip follows it too (purifierStrip.ts).

export type PurifierCommand =
  | { kind: 'power'; on: boolean }
  | { kind: 'mode'; mode: PurifierMode }
  | { kind: 'level'; level: number }
  | { kind: 'preference'; preference: AutoPreference }
  | { kind: 'display'; on: boolean }
  | { kind: 'childLock'; on: boolean }
  | { kind: 'timer'; seconds: number } // 0: no timer
  | { kind: 'resetFilter' }

const BUSY_WAIT = 60 // s: VeSync said "too many requests"
const AFTER_CHANGE = 2000 // ms: read again after the last change, the purifier has settled
// ms: VeSync's device list can still show the state from before a change for a few seconds: a read
// that doesn't show the changes yet is asked again after these waits, the changes kept on screen
// meanwhile; after the last one, VeSync's answer wins (the change didn't take)
const CONFIRM_WAITS = [3000, 5000, 10000]
// Changes only the purifier's full report shows (it comes about every 3 min, readStatus in
// vesync.ts): kept on screen until a read shows them, or for this long (then VeSync's answer wins)
const REPORT_ONLY: PurifierCommand['kind'][] = ['preference', 'display', 'childLock', 'resetFilter']
const REPORT_HOLD = 5 * 60_000

let live: PurifierLive = loadLive()
const listeners = new Set<() => void>()

function update(change: Partial<PurifierLive>) {
  live = { ...live, ...change }
  write(LIVE_KEY, live)
  listeners.forEach((listener) => listener())
}

export function subscribeLive(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
export const getLive = () => live

// The latest state, kept current: in the main window from here, in the pop-up from localStorage
export function useLive() {
  const mine = useSyncExternalStore(subscribeLive, getLive)
  const saved = useSavedLive()
  return started ? mine : saved
}

// ── Checks ──

let started = false
let timer: ReturnType<typeof setTimeout> | undefined
let reading: Promise<void> | null = null
let queue: Promise<void> = Promise.resolve()
let pending = 0 // changes waiting or being sent: no check meanwhile, one after the last
let afterChange: ReturnType<typeof setTimeout> | undefined
let unconfirmed: PurifierCommand[] = [] // changes VeSync took, not seen in a read yet
let confirmTries = 0
let held: { command: PurifierCommand; until: number }[] = [] // REPORT_ONLY changes VeSync took

// Main window only (main.tsx), once the sign-ins are decrypted
export function startAirPurifier() {
  if (started || !isTauri()) return
  started = true
  live = { ...loadLive(), checking: false, failed: null }
  let was = active()
  const follow = () => {
    const now = active()
    if (now && !was) void checkNow() // turned on, or signed in
    else plan()
    if (!now) {
      clearTimeout(afterChange)
      unconfirmed = []
      held = []
    }
    was = now
  }
  subscribeAirPurifier(follow)
  subscribeVesync(follow)
  if (was) void checkNow()
  // Phone: back in the app, one reading if the last one is older than the refresh time
  if (isAndroidApp())
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') return clearTimeout(timer)
      const every = getAirPurifier().refresh || 60 // "Only when opened": at most once a minute
      if (Date.now() - live.tried >= every * 1000) void checkNow()
      else plan()
    })
  // Phone: the quick settings tile's copy of the sign-in, only while the module is on
  if (isAndroidApp()) {
    subscribeAirPurifier(copyForTile)
    subscribeVesync(copyForTile)
    copyForTile()
  }
  // PC: the filter alert's card follows the readings and its setting
  if (isPcApp()) {
    subscribeLive(checkFilter)
    subscribeAirPurifier(checkFilter)
    subscribeVesync(checkFilter)
    checkFilter()
  }
}

// The filter alert (filterAlert.ts): shown once when the filter gets to the level, again only
// after it went above it (a reset, which shows at once: it's held on screen, see REPORT_ONLY)
function checkFilter() {
  const { filterAlert: level } = getAirPurifier()
  if (!level || !active()) return saveFilterAlert(null)
  if (!live.status) return // no reading yet: nothing to go by
  const alert = loadFilterAlert()
  if (live.status.filter > level) {
    write(FILTER_ARMED_KEY, true)
    saveFilterAlert(null)
  } else if (alert) {
    saveFilterAlert({ ...alert, percent: live.status.filter }) // still showing: its percent follows
  } else if (read(FILTER_ARMED_KEY, true)) {
    write(FILTER_ARMED_KEY, false)
    saveFilterAlert({ percent: live.status.filter, at: Date.now() })
  }
}

const active = () => getAirPurifier().on && vesyncReady()

// The tile (PurifierStore.kt) reads the purifier with SyncR closed: it gets the sign-in while the
// module is on and signed in with a purifier, removed otherwise (no copy = the tile is grayed).
// Written once at start too (none yet after an update), then only when it changes.
let copied: string | null | undefined
function copyForTile() {
  const link = getAirPurifier().on ? tileLink() : null
  if (link === copied) return
  copied = link
  invoke('phone_purifier_link', { link }).catch((error) => {
    copied = undefined // tried again on the next change
    console.error('Purifier tile:', error)
  })
}

// Phone: the regular checks only run while its Air purifier page is open (PurifierView.tsx), to
// spare the battery and data; otherwise once when the app opens or comes back
let watched = false
export function watchPurifier(open: boolean) {
  watched = open
  if (open) void checkNow()
  else plan()
}

// The next check, from the last one (none: "Only when the remote is open", or not active)
function plan() {
  clearTimeout(timer)
  const every = getAirPurifier().refresh
  if (!active() || every <= 0 || unconfirmed.length > 0) return // confirming: its own reads, then plan()
  if (isAndroidApp() && (!watched || document.visibilityState === 'hidden')) return
  const wait = (live.problem === 'busy' ? Math.max(every, BUSY_WAIT) : every) * 1000
  timer = setTimeout(() => void checkNow(), Math.max(0, live.tried + wait - Date.now()))
}

// Read the purifier now (the remote opened, "Check again"); one at a time
export function checkNow(): Promise<void> {
  if (!active()) return Promise.resolve()
  if (reading) return reading
  if (pending > 0) return queue // the read after the last change comes soon
  clearTimeout(timer)
  update({ checking: true })
  reading = readStatus()
    .then((read) => {
      // A change was made while it was read: it may still show the state from before. The changes
      // stay on screen, and the read after the last one tells.
      if (pending > 0) return update({ checking: false })
      held = held.filter((change) => !shows(read, change.command) && Date.now() < change.until)
      const status = held.reduce((shown, change) => applied(shown, change.command), read)
      if (unconfirmed.length > 0 && !unconfirmed.every((command) => shows(status, command)) && confirmTries < CONFIRM_WAITS.length) {
        clearTimeout(afterChange)
        afterChange = setTimeout(() => void checkNow(), CONFIRM_WAITS[confirmTries++])
        return update({ checking: false }) // the changes stay on screen
      }
      unconfirmed = []
      update({ status, at: Date.now(), tried: Date.now(), problem: null, checking: false })
    })
    .catch((error) => {
      unconfirmed = [] // no answer: the regular checks take over
      update({ problem: problemOf(error), tried: Date.now(), checking: false }) // `at` stays the reading's
    })
    .finally(() => {
      reading = null
      plan()
    })
  return reading
}

const problemOf = (error: unknown): VesyncProblem => (error instanceof VesyncError ? error.problem : 'server')

// A refused change, for the user: an unknown VeSync answer with its code, so it can be looked up
function refusedText(error: unknown) {
  const problem = problemOf(error)
  const code = error instanceof VesyncError ? error.code : null
  return problem === 'server' && code !== null ? t('VeSync answered with an error ({code})', { code }) : problemText(problem)
}

// The purifier didn't answer VeSync in time: tried once more after a short wait
const TIMEOUT_RETRY = 1500 // ms
async function runOnce(command: PurifierCommand, before: PurifierStatus) {
  try {
    await run(command, before)
  } catch (error) {
    if (problemOf(error) !== 'timeout') throw error
    await new Promise((resolve) => setTimeout(resolve, TIMEOUT_RETRY))
    await run(command, before)
  }
}

// ── Changes ──

// A change from the remote: shown at once, sent in order; refused: back as before, with a message
export function send(command: PurifierCommand) {
  if (!active() || !live.status) return
  const before = live.status
  changing() // before it shows: it isn't answered yet
  update({ status: applied(before, command), failed: null })
  queue = queue
    .then(() => runOnce(command, before))
    .then(() => taken(command))
    .catch((error) => {
      console.error('Purifier change refused', command, error)
      // Others queued after it were shown on top of this one: the next read puts everything right
      update({ status: before, failed: { text: refusedText(error), at: Date.now() } })
    })
    .finally(changed)
}

// A queue's step (purifierQueueRun.ts): sent in order too, but shown once VeSync took it. Answers what
// went wrong (null: nothing): the queue tries again and says it.
export function sendStep(command: PurifierCommand): Promise<VesyncProblem | null> {
  if (!active() || !live.status) return Promise.resolve(live.problem ?? 'offline')
  const mine = changing()
  const sending = queue
    .then(async () => {
      const before = live.status!
      // Never turns the purifier on only to set its timer
      if (command.kind === 'timer' && command.seconds > 0 && !before.on) throw new VesyncError('device-off')
      try {
        await runOnce(command, before)
      } catch (error) {
        // Off without our knowing: turned on first
        if (problemOf(error) !== 'device-off' || command.kind === 'timer' || command.kind === 'power') throw error
        await runOnce(command, { ...before, on: false })
      }
      taken(command)
      // Changed by hand while it was sent: that one stays on screen
      if (mine === changes) update({ status: applied(live.status!, command), failed: null })
      return null
    })
    .catch((error) => {
      console.warn('Purifier queue: step not made', command, error)
      return problemOf(error)
    })
    .finally(changed)
  queue = sending.then(() => {})
  return sending
}

// Around each change: no check meanwhile, one after the last
let changes = 0
function changing() {
  pending++
  clearTimeout(afterChange)
  confirmTries = 0
  return ++changes
}
function changed() {
  pending--
  if (pending > 0) return
  afterChange = setTimeout(() => void checkNow(), AFTER_CHANGE)
  update({}) // told again: what's shown is no longer only asked for
}

// VeSync answered every change: what's shown is what it took, not one it may still refuse
export const isAnswered = () => pending === 0

// VeSync took a change: kept until a read shows it. It replaces an earlier change to the same
// setting: kept, that one (on, before this off) stayed on screen once a late read showed this one,
// and flipped it back
function taken(command: PurifierCommand) {
  const other = (earlier: PurifierCommand) => setting(earlier) !== setting(command)
  if (REPORT_ONLY.includes(command.kind)) held = [...held.filter((change) => other(change.command)), { command, until: Date.now() + REPORT_HOLD }]
  else unconfirmed = [...unconfirmed.filter(other), command]
  if (live.problem) update({ problem: null }) // it answers again
}

// Which setting a change is about (a fan speed sets the mode too: Manual)
const setting = (command: PurifierCommand) => (command.kind === 'level' ? 'mode' : command.kind)

async function run(command: PurifierCommand, before: PurifierStatus) {
  // Off: picking a mode, a speed or a timer turns it on first (as the remote shows it)
  const wakes = command.kind === 'mode' || command.kind === 'level' || command.kind === 'timer'
  if (wakes && !before.on && !(command.kind === 'timer' && command.seconds === 0)) await setPower(true)
  switch (command.kind) {
    case 'power':
      return void (await setPower(command.on))
    case 'mode':
      return void (await setMode(command.mode, before.level))
    case 'level':
      return void (await setLevel(command.level))
    case 'preference':
      return void (await setPreference(command.preference, before.roomSize ?? undefined))
    case 'display':
      return void (await setDisplay(command.on))
    case 'childLock':
      return void (await setChildLock(command.on))
    case 'timer': {
      // Asked first: the one shown may be a change not read back yet (no id)
      const timer = await readTimer()
      if (timer) await clearTimer(timer.id)
      if (command.seconds > 0) await setTimer(command.seconds)
      return
    }
    case 'resetFilter':
      return void (await resetFilter())
  }
}

// A read already shows this change (a timer: only whether there is one, its time runs)
function shows(status: PurifierStatus, command: PurifierCommand) {
  const after = applied(status, command)
  if (command.kind === 'timer') return after.on === status.on && (after.timer === null) === (status.timer === null)
  return JSON.stringify(after) === JSON.stringify(status)
}

// How the purifier will be once the change is made
export function applied(status: PurifierStatus, command: PurifierCommand): PurifierStatus {
  switch (command.kind) {
    case 'power':
      return { ...status, on: command.on }
    case 'mode':
      return { ...status, on: true, mode: command.mode }
    case 'level':
      return { ...status, on: true, mode: 'manual', level: command.level }
    case 'preference':
      return { ...status, preference: command.preference }
    case 'display':
      return { ...status, display: command.on }
    case 'childLock':
      return { ...status, childLock: command.on }
    case 'timer':
      if (command.seconds <= 0) return { ...status, timer: null }
      return { ...status, on: true, timer: { id: -1, total: command.seconds, remain: command.seconds, since: Date.now() } }
    case 'resetFilter':
      return { ...status, filter: 100 }
  }
}
