import { useSyncExternalStore } from 'react'
import { read, write } from './localState'
import { decimal, t } from './i18n'
import type { PurifierCommand } from './purifierLive'
import type { PurifierStatus, VesyncProblem } from './vesync'

// The air purifier's queues (kept and run by the PC, shown on the phone too: phoneQueues.ts; mockups purifier-queue-editor.html, C, and
// purifier-in-app-and-queue.html, 4A): steps one after the other ("speed 2 for 30 min, speed 1 for
// 1 h, off"), started by hand. Here: what a queue is, the ones kept on this PC and the one running,
// for every window; without the VeSync code. Only the main window changes them and runs the steps
// (purifierQueueRun.ts); the taskbar remote's window reads them, follows them through "storage"
// events, and sends its QueueActions there. Shown by PurifierQueues.tsx.

export type StepWhat = 'auto' | 'sleep' | 'off' | 'wait' | 1 | 2 | 3 // wait: leaves the purifier as it is
export interface QueueStep {
  what: StepWhat
  minutes: number // the last step stays: its time isn't used
}
export interface Queue {
  id: string
  name: string // '': only the last one without a name is kept
  steps: QueueStep[]
}
export interface QueueRun {
  name: string
  steps: QueueStep[]
  startedAt: number // ms
  done: number // the last step the purifier took (its index), -1: none yet
  armed: boolean | null // the purifier's own timer is set for the last step (Off); null: not looked at yet
  problem: VesyncProblem | null // the step due now didn't go through: tried again
}
export type QueueAction = { do: 'save' | 'start'; queue: Queue } | { do: 'delete'; id: string } | { do: 'cancel' }

export const WHATS: StepWhat[] = ['auto', 1, 2, 3, 'sleep', 'off', 'wait'] // as the editor lists them
export const MAX_STEPS = 10
export const MAX_NAME = 40
export const MAX_MINUTES = 24 * 60
const MINUTE = 60_000

// An action that came from the phone, checked: null if it isn't one
export function checkedAction(raw: unknown): QueueAction | null {
  const action = raw as { do?: unknown; id?: unknown; queue?: Partial<Queue> } | null | undefined
  if (action?.do === 'cancel') return { do: 'cancel' }
  if (action?.do === 'delete') return typeof action.id === 'string' ? { do: 'delete', id: action.id } : null
  if (action?.do !== 'save' && action?.do !== 'start') return null
  const { id, name, steps } = action.queue ?? {}
  if (typeof id !== 'string' || typeof name !== 'string' || !Array.isArray(steps) || !steps.length || steps.length > MAX_STEPS) return null
  if (!steps.every((step) => WHATS.includes(step?.what) && step.minutes >= 1 && step.minutes <= MAX_MINUTES)) return null
  return { do: action.do, queue: { id, name: name.slice(0, MAX_NAME), steps: steps.map(({ what, minutes }) => ({ what, minutes })) } }
}

// ── Times ──

// When a step starts, for a queue started at `from`
export const stepStart = (steps: QueueStep[], index: number, from: number) => from + steps.slice(0, index).reduce((sum, step) => sum + step.minutes, 0) * MINUTE

// The step that should be running now
export function stepNow(run: QueueRun, now: number) {
  let index = 0
  while (index < run.steps.length - 1 && now >= stepStart(run.steps, index + 1, run.startedAt)) index++
  return index
}

// The step whose setting should be on during step `index`: itself, or the one before a Wait (-1: none)
export function settingStep(steps: QueueStep[], index: number) {
  while (index >= 0 && steps[index].what === 'wait') index--
  return index
}

// The phone, its PC away: the run it last heard of may be over since (past its end, or the
// purifier off though the step isn't)
export function mayRun(run: QueueRun, status: PurifierStatus, now: number) {
  const index = stepNow(run, now)
  const setting = settingStep(run.steps, index)
  return index < run.steps.length - 1 && (status.on || setting < 0 || run.steps[setting].what === 'off')
}

export const endsOff = (steps: QueueStep[]) => steps[steps.length - 1].what === 'off'

export function stepCommand({ what }: QueueStep): PurifierCommand | null {
  if (what === 'wait') return null
  if (what === 'off') return { kind: 'power', on: false }
  return typeof what === 'number' ? { kind: 'level', level: what } : { kind: 'mode', mode: what }
}

// ── Words ──

export function stepName(what: StepWhat) {
  if (typeof what === 'number') return t('Speed {n}', { n: decimal(what, 0) })
  return what === 'auto' ? t('Auto|purifier') : what === 'sleep' ? t('Sleep|purifier') : what === 'off' ? t('Off|purifier') : t('Wait|purifier')
}
// Where there's little room: a speed is its number
export const stepShortName = (what: StepWhat) => (typeof what === 'number' ? decimal(what, 0) : stepName(what))

// ── Kept on this PC ──

const QUEUES_KEY = 'syncr.airPurifier.queues'
const RUN_KEY = 'syncr.airPurifier.queueRun'

interface State {
  queues: Queue[]
  run: QueueRun | null
}
const load = (): State => ({ queues: read<Queue[]>(QUEUES_KEY, []), run: read<QueueRun | null>(RUN_KEY, null) })
let state = load()
const listeners = new Set<() => void>()

function set(change: Partial<State>) {
  state = { ...state, ...change }
  if (change.queues) write(QUEUES_KEY, state.queues)
  if ('run' in change) write(RUN_KEY, state.run)
  listeners.forEach((listener) => listener())
}

export const getQueues = () => state.queues
export const getRun = () => state.run
export const saveRun = (run: QueueRun | null) => set({ run }) // main window only

// The phone's copy of the PC's
export const saveFromPc = (queues: Queue[], run: QueueRun | null) => set({ queues, run })

// Main window only. Named: kept where it was (a new one last). Without a name: first, in place of the
// one before it.
export function saveQueue(queue: Queue) {
  const named = (other: Queue) => other.name.trim() !== ''
  if (!named(queue)) return set({ queues: [queue, ...state.queues.filter((other) => named(other) && other.id !== queue.id)] })
  const at = state.queues.findIndex((other) => other.id === queue.id)
  const kept = at >= 0 && named(state.queues[at])
  set({ queues: kept ? state.queues.map((other) => (other.id === queue.id ? queue : other)) : [...state.queues.filter((other) => other.id !== queue.id), queue] })
}
export const deleteQueue = (id: string) => set({ queues: state.queues.filter((queue) => queue.id !== id) })

export function subscribeQueues(listener: () => void) {
  const onStorage = (e: StorageEvent) => {
    if (e.key !== QUEUES_KEY && e.key !== RUN_KEY) return
    state = load()
    listener()
  }
  if (listeners.size === 0) state = load() // changed by the main window before this one listened
  listeners.add(listener)
  addEventListener('storage', onStorage)
  return () => {
    listeners.delete(listener)
    removeEventListener('storage', onStorage)
  }
}

// The queues and the one running, in any window
export const useQueues = () => useSyncExternalStore(subscribeQueues, () => state)
