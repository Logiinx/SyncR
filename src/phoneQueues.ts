import { useSyncExternalStore } from 'react'
import { listen } from '@tauri-apps/api/event'
import { getAirPurifier, subscribeAirPurifier } from './airPurifier'
import { t } from './i18n'
import { invoke } from './invoke'
import { currentLink, currentPairing, onPairingChange } from './phoneLink'
import { isAndroidApp, isPcApp } from './platform'
import { checkedAction, getQueues, getRun, saveFromPc, subscribeQueues, type Queue, type QueueAction, type QueueRun } from './purifierQueue'
import { queueAction } from './purifierQueueRun'
import { checkNow } from './purifierLive'
import { subscribeVesync, vesyncReady } from './vesync'

// The air purifier's queues on the phone (Android app; mockup purifier-in-app-and-queue.html, 5):
// the PC keeps and runs them, the phone's Air purifier page shows them and asks the PC for changes,
// over their link (phone_queues.rs), so only while connected. The PC tells its queues and the
// running one when asked, after every change and once the link is back; the phone keeps the last it heard, to show them
// (grayed) while the PC is away.

interface PcSays {
  queues: Queue[]
  run: QueueRun | null
  ready: boolean // the PC's module is on and signed in: it can run one
  now: number // the PC's clock: the run's times are put on the phone's
}
type PhoneSays = { ask: true } | { action: QueueAction }

const SETTLED = 2000 // ms
const ANSWER = 5000 // ms: how long the phone waits for the PC

// One after the other: sent together, an older one could get there last and win (a name being typed)
let last: Promise<unknown> = Promise.resolve()
function send(message: PcSays | PhoneSays) {
  const text = JSON.stringify(message)
  const sending = last.then(() =>
    invoke<boolean>('link_queues', { text }).catch((error) => {
      console.error('Queues to the other side', error)
      return false
    }),
  )
  last = sending
  return sending
}

function heard<T>(text: string): T | null {
  try {
    return JSON.parse(text) as T
  } catch (error) {
    console.warn('Queues from the other side not read', error)
    return null
  }
}

// Both apps, once the link's events are heard (main.tsx)
export function startPhoneQueues() {
  if (isPcApp()) startPc()
  else if (isAndroidApp()) startPhone()
}

// ── The PC ──

const say = () => void send({ queues: getQueues(), run: getRun(), ready: getAirPurifier().on && vesyncReady(), now: Date.now() })

let telling = false
// Several changes in a row: told once, after the last
function tell() {
  if (telling || !currentLink().connected) return
  telling = true
  queueMicrotask(() => {
    telling = false
    say()
  })
}

function startPc() {
  void listen<string>('link-queues', ({ payload }) => {
    const said = heard<{ action?: unknown }>(payload)
    const action = checkedAction(said?.action)
    if (action) queueAction(action)
    if (said) tell()
  })
  // The link is up, or answers again: what changed meanwhile wasn't told, and the phone may not have
  // noticed it was gone, so it wouldn't ask
  void listen<boolean>('link-status', ({ payload }) => payload && say())
  subscribeQueues(tell)
  subscribeAirPurifier(tell)
  subscribeVesync(tell)
}

// ── The phone ──

let ready: boolean | null = null // null: the PC hasn't said yet
let silent = false // asked, no answer
let unsaved: QueueAction | null = null // the connection went while a queue was being changed: sent once back
let waiting: ReturnType<typeof setTimeout> | undefined
const listeners = new Set<() => void>()
const changed = () => listeners.forEach((listener) => listener())

const notice = (text: string) => window.dispatchEvent(new CustomEvent('sync-notice', { detail: text })) // SyncButton

function startPhone() {
  void listen<string>('link-queues', ({ payload }) => {
    const said = heard<PcSays>(payload)
    if (!said || !Array.isArray(said.queues)) return
    clearTimeout(waiting)
    // The PC made a step (or ended with one): read once the purifier has settled
    if (getRun()?.done !== said.run?.done) setTimeout(() => document.visibilityState === 'visible' && void checkNow(), SETTLED)
    ready = said.ready
    silent = false
    saveFromPc(said.queues, said.run && { ...said.run, startedAt: said.run.startedAt + Date.now() - said.now })
    changed()
  })
  let was = false
  const follow = () => {
    const { connected } = currentLink()
    if (connected !== was) {
      was = connected
      ready = null
      silent = false
      clearTimeout(waiting)
      if (connected) {
        if (unsaved) void sendChange(unsaved)
        askPcQueues()
      }
    }
    changed()
  }
  onPairingChange(follow)
  follow()
}

// No answer: the PC's SyncR is too old to know the queues, or stuck
function wait(late: () => void) {
  clearTimeout(waiting)
  waiting = setTimeout(() => {
    ready = null
    silent = true
    changed()
    late()
  }, ANSWER)
}

// The page opened, or the PC is back: what it has now
export function askPcQueues() {
  if (!isAndroidApp() || !currentLink().connected) return
  void send({ ask: true })
  wait(() => {})
}

const queueOf = (action: QueueAction | null) => (action?.do === 'delete' ? action.id : action && 'queue' in action ? action.queue.id : null)

// False: it didn't go. The unsaved one is kept until it did, or a newer change to the same queue.
async function sendChange(action: QueueAction) {
  const went = await send({ action })
  if (went && queueOf(action) === queueOf(unsaved)) unsaved = null
  return went
}

// A change made on the phone
export async function askPc(action: QueueAction) {
  const noAnswer = () => notice(t('Your PC didn’t answer: try again'))
  if (currentLink().connected) {
    wait(noAnswer) // before it's sent: the answer can be there first
    if (await sendChange(action)) return
    clearTimeout(waiting)
  }
  if (action.do === 'save') unsaved = action
  else noAnswer()
}

// Why the PC can't take a queue now ('': it can); null: no PC paired, so no queues here
function blockedNow(): string | null {
  if (!isAndroidApp() || !currentPairing()) return null
  if (!currentLink().connected) return t('Needs your PC: it’s not connected')
  if (silent) return t('Your PC doesn’t answer: is its SyncR up to date?')
  return ready === false ? t('Turn on Air purifier in SyncR on your PC first') : ''
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
export const useQueuesBlocked = () => useSyncExternalStore(subscribe, blockedNow)
