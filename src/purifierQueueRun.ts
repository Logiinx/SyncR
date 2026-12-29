import { getAirPurifier, subscribeAirPurifier } from './airPurifier'
import { isPcApp } from './platform'
import { checkNow, getLive, send, sendStep, subscribeLive } from './purifierLive'
import { deleteQueue, endsOff, getRun, saveQueue, saveRun, settingStep, stepCommand, stepNow, stepStart, type Queue, type QueueAction, type QueueRun } from './purifierQueue'
import { clearTimer, hasVesyncAccount, readTimer, subscribeVesync, vesyncReady } from './vesync'

// Runs the air purifier's queue (PC, main window only: main.tsx). Each step is sent when it's due.
// - The PC asleep or SyncR closed then: once back, straight to the step that should be running.
// - Before a step the purifier is read again: turned off by hand meanwhile, the queue is over.
// - A change by hand lasts until the next step.
// - A step that didn't go through (no internet…) is tried again until the next one.
// - A queue ending with Off also sets the purifier's own timer to that moment, so it turns off even
//   with the PC off; set again after each step, or when a reading shows it's gone.

const LOOK = 30_000 // ms: how often it looks at the time (a timer set before the PC slept can be late), and tries again
const LATE = 2 * 60_000 // ms: past the end by more than this, the purifier's own timer has done it
const REARM = 5 * 60_000 // ms: at most this often, the purifier's timer found missing is set again

let timer: ReturnType<typeof setTimeout> | undefined
let working = false
let turningOff = false // the step being sent is Off: not a turn-off by hand
let wasOn = false
let armTried = 0
let armFailed = false // the purifier's timer couldn't be set: tried again at the next look

export function startPurifierQueue() {
  if (!isPcApp()) return
  wasOn = !!getLive().status?.on
  subscribeLive(followPurifier)
  subscribeAirPurifier(followModule)
  subscribeVesync(followModule)
  followModule()
}

export function queueAction(action: QueueAction) {
  if (action.do === 'save') saveQueue(action.queue)
  else if (action.do === 'delete') deleteQueue(action.id)
  else if (action.do === 'start') start(action.queue)
  else if (action.do === 'cancel') cancel()
}

function start(queue: Queue) {
  saveQueue(queue)
  armTried = 0
  armFailed = false
  saveRun({ name: queue.name.trim(), steps: queue.steps, startedAt: Date.now(), done: -1, armed: null, problem: null })
  void work()
}

// Cancel in the remote: the purifier stays as it is, without the queue's timer
function cancel() {
  const run = getRun()
  over()
  if (run?.armed) send({ kind: 'timer', seconds: 0 })
}

function over() {
  clearTimeout(timer)
  saveRun(null)
}

// Turned off by hand (SyncR, its own button, VeSync's app, the phone): the queue is over
function followPurifier() {
  const status = getLive().status
  if (!status) return
  const turnedOff = wasOn && !status.on && !turningOff
  wasOn = status.on
  const run = getRun()
  if (!run || !turnedOff || run.steps[run.done]?.what === 'off') return
  over()
  if (run.armed) void sendStep({ kind: 'timer', seconds: 0 })
}

// The module turned off, or signed out by the user: over. Signed out by VeSync: waits for the sign-in.
function followModule() {
  const run = getRun()
  if (!run) return
  if (getAirPurifier().on && hasVesyncAccount()) return void work()
  over()
  if (!run.armed || !vesyncReady()) return
  readTimer()
    .then((own) => own && clearTimer(own.id))
    .catch((error) => console.warn('Purifier queue: its timer is still set', error))
}

const same = (run: QueueRun) => getRun()?.startedAt === run.startedAt
function change(run: QueueRun, to: Partial<QueueRun>) {
  const now = getRun()
  if (now && same(run) && (Object.keys(to) as (keyof QueueRun)[]).some((key) => now[key] !== to[key])) saveRun({ ...now, ...to })
}

// One at a time; then the next look: at the next step, or in LOOK
async function work() {
  clearTimeout(timer)
  if (working) return
  working = true
  const run = getRun()
  try {
    if (run) await step(run)
  } catch (error) {
    console.error('Purifier queue', error)
  } finally {
    working = false
  }
  const next = getRun()
  if (!next) return
  const index = stepNow(next, Date.now())
  const ends = index < next.steps.length - 1 ? stepStart(next.steps, index + 1, next.startedAt) - Date.now() : LOOK
  clearTimeout(timer)
  timer = setTimeout(() => void work(), run && same(run) ? Math.max(0, Math.min(ends, LOOK)) : 0) // another one started meanwhile: at once
}

async function step(run: QueueRun) {
  if (!vesyncReady()) return change(run, { problem: 'signed-out' })
  const last = run.steps.length - 1
  const index = stepNow(run, Date.now())
  const due = settingStep(run.steps, index)
  let sent = false
  if (due > run.done) {
    if (run.done >= 0 || Date.now() - run.startedAt > LOOK) {
      await checkNow()
      if (!same(run)) return // turned off by hand
      const { problem } = getLive()
      if (problem) return change(run, { problem })
    }
    // The PC is back long after the end: the purifier's timer turned it off then; on, it was turned on again since
    if (due === last && run.armed && endsOff(run.steps) && Date.now() - stepStart(run.steps, last, run.startedAt) > LATE) return over()
    const command = stepCommand(run.steps[due])!
    turningOff = command.kind === 'power'
    const problem = await sendStep(command)
    turningOff = false
    if (!same(run)) return
    if (problem) return change(run, { problem })
    change(run, { done: due, problem: null })
    sent = true
  } else change(run, { problem: null })
  if (index === last) return over()
  await ownTimer(run, sent)
}

// The purifier's own timer: set to the queue's end when that's Off, else the one there was goes
// (the queue takes its place)
async function ownTimer(run: QueueRun, sent: boolean) {
  const first = getRun()?.armed == null
  if (armFailed) {
    await checkNow()
    if (!same(run) || getLive().problem) return
  }
  const { status } = getLive()
  if (!status?.on) return
  if (!endsOff(run.steps)) {
    if (first && (!status.timer || !(await sendStep({ kind: 'timer', seconds: 0 })))) change(run, { armed: false })
    return
  }
  if (!first && !sent && !armFailed && (status.timer || Date.now() - armTried < REARM)) return
  armTried = Date.now()
  const seconds = Math.round((stepStart(run.steps, run.steps.length - 1, run.startedAt) - Date.now()) / 1000)
  if (seconds < 1) return
  armFailed = !!(await sendStep({ kind: 'timer', seconds }))
  // Not set: the one from the step before may still be on the purifier, so `armed` stays as it was
  if (armFailed) return
  if (same(run)) change(run, { armed: true })
  else if (!getRun()) await sendStep({ kind: 'timer', seconds: 0 }) // cancelled meanwhile
}
