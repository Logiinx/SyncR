import { beforeEach, expect, test, vi } from 'vitest'

// The air purifier's queue (purifierQueueRun.ts), with a small stand-in for VeSync: each step sent
// once, when it's due; the PC asleep; turned off by hand; refused; the purifier's own timer.

const env = vi.hoisted(() => ({
  device: { on: true, mode: 'auto', level: 1 },
  timer: null as { id: number; total: number; remain: number; since: number } | null,
  offline: false,
  timerFails: '' as '' | 'read' | 'set', // the timer only: before the old one is removed, or after
  timerTries: 0,
  powerFails: false,
  signedIn: true,
  calls: [] as string[],
}))

vi.mock('../src/i18n', () => ({ t: (text: string) => text, decimal: String }))
vi.mock('../src/platform', () => ({ isPcApp: () => true, isAndroidApp: () => false }))
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true }))
vi.mock('../src/vesync', () => {
  class VesyncError extends Error {
    constructor(
      public problem: string,
      detail = '',
      public code: number | null = null,
    ) {
      super(detail || problem)
    }
  }
  const call = (name: string, change: () => void, needsOn = false) => {
    if (env.offline) throw new VesyncError('offline')
    if (needsOn && !env.device.on) throw new VesyncError('device-off')
    env.calls.push(name)
    change()
  }
  return {
    VesyncError,
    vesyncReady: () => env.signedIn,
    hasVesyncAccount: () => true,
    subscribeVesync: () => () => {},
    readStatus: async () => {
      if (env.offline) throw new VesyncError('offline')
      return { ...env.device, filter: 80, airLevel: 1, pm25: 5, display: true, childLock: false, preference: 'default', roomSize: 20, timer: env.timer }
    },
    setPower: async (on: boolean) => {
      if (env.powerFails) throw new VesyncError('server', '', 7)
      call(on ? 'on' : 'off', () => (env.device.on = on))
    },
    setMode: async (mode: string) => call(mode, () => (env.device.mode = mode), true),
    setLevel: async (level: number) => call(`speed ${level}`, () => Object.assign(env.device, { level, mode: 'manual' }), true),
    readTimer: async () => {
      env.timerTries++
      if (env.timerFails === 'read') throw new VesyncError('offline')
      return env.timer
    },
    clearTimer: async () => call('no timer', () => (env.timer = null)),
    setTimer: async (seconds: number) => {
      if (env.timerFails === 'set') throw new VesyncError('offline')
      call(`timer ${Math.round(seconds / 60)}`, () => (env.timer = { id: 1, total: seconds, remain: seconds, since: Date.now() }), true)
    },
  }
})

vi.useFakeTimers()
;(globalThis as { window?: unknown }).window ??= globalThis

const { saveAirPurifier } = await import('../src/airPurifier')
saveAirPurifier({ on: true, refresh: 60, filterAlert: 0 })
const { startAirPurifier, send, checkNow, getLive } = await import('../src/purifierLive')
const { startPurifierQueue, queueAction } = await import('../src/purifierQueueRun')
const { getQueues, getRun, saveQueue } = await import('../src/purifierQueue')
startAirPurifier()
startPurifierQueue()

type Step = import('../src/purifierQueue').QueueStep
const steps = (...list: [Step['what'], number][]): Step[] => list.map(([what, minutes]) => ({ what, minutes }))
const start = (list: Step[], name = '') => queueAction({ do: 'start', queue: { id: `q${name}`, name, steps: list } })
const minutes = (n: number) => vi.advanceTimersByTimeAsync(n * 60_000)
const sent = () => env.calls.filter((call) => !call.includes('timer'))
// The PC sleeps: the clock goes on, nothing runs
const sleep = (n: number) => vi.setSystemTime(Date.now() + n * 60_000)
const EXAMPLE = steps([2, 30], [1, 60], ['off', 30])

beforeEach(async () => {
  env.offline = false
  env.timerFails = ''
  env.powerFails = false
  env.signedIn = true
  env.device = { on: true, mode: 'auto', level: 1 }
  queueAction({ do: 'cancel' })
  await minutes(3)
  env.timer = null
  await checkNow()
  await minutes(3)
  env.calls = []
})

test('each step once, when it is due; over after the last', async () => {
  start(EXAMPLE)
  await minutes(1)
  expect(sent()).toEqual(['speed 2'])
  await minutes(28)
  expect(sent()).toEqual(['speed 2'])
  await minutes(2)
  expect(sent()).toEqual(['speed 2', 'speed 1'])
  await minutes(58)
  expect(getRun()).not.toBe(null)
  await minutes(2)
  expect(sent()).toEqual(['speed 2', 'speed 1', 'off'])
  expect(getRun()).toBe(null)
})

test('ending with Off: the purifier’s own timer goes to the end, again after each step', async () => {
  start(EXAMPLE)
  await minutes(31)
  expect(env.calls.filter((call) => call.startsWith('timer'))).toEqual(['timer 90', 'timer 60'])
})

test('the purifier’s timer gone (a change by hand dropped it): set again', async () => {
  start(EXAMPLE)
  await minutes(10)
  env.timer = null
  await minutes(3)
  expect(env.timer).not.toBe(null)
})

test('its timer not set again after a step: Cancel still removes the one before', async () => {
  start(EXAMPLE)
  await minutes(29)
  env.timerFails = 'read'
  await minutes(2)
  expect(sent()).toEqual(['speed 2', 'speed 1'])
  expect(env.timer).not.toBe(null)
  env.timerFails = ''
  queueAction({ do: 'cancel' })
  await minutes(1)
  expect(env.timer).toBe(null)
})

test('its timer removed, then not set: tried again at the next look, then left alone', async () => {
  start(EXAMPLE)
  await minutes(29)
  env.timerFails = 'set'
  await minutes(2)
  expect(env.timer).toBe(null)
  env.timerFails = ''
  await minutes(1)
  expect(env.timer).not.toBe(null)
  env.calls = []
  await minutes(20)
  expect(env.calls).toEqual([])
})

test('its timer never set: tried at each look for a while, then now and then; set once it works', async () => {
  for (const list of [EXAMPLE, steps([2, 90], ['auto', 30])]) {
    queueAction({ do: 'cancel' })
    await minutes(10)
    env.timer = { id: 1, total: 600, remain: 600, since: Date.now() }
    await checkNow()
    env.timerFails = 'read'
    env.timerTries = 0
    start(list)
    await minutes(3)
    expect(env.timerTries).toBe(4)
    await minutes(20)
    expect(env.timerTries).toBeLessThanOrEqual(8)
    env.timerFails = ''
    await minutes(6)
    expect(getRun()?.armed).toBe(list === EXAMPLE)
    expect(env.timer === null).toBe(list !== EXAMPLE)
  }
})

test('an end further than its longest timer: set once near enough, the one from before removed', async () => {
  env.timer = { id: 1, total: 600, remain: 600, since: Date.now() }
  await checkNow()
  start(steps([2, 20 * 60], [1, 10 * 60], ['off', 30]))
  await minutes(1)
  expect(env.calls).toEqual(['speed 2', 'no timer'])
  await minutes(5 * 60)
  expect(env.timer).toBe(null)
  await minutes(60)
  expect(env.timer?.total).toBeGreaterThan(23 * 3600)
  expect(getRun()?.armed).toBe(true)
})

test('a timer from before, not replaced at first: replaced at the next look', async () => {
  env.timer = { id: 1, total: 600, remain: 600, since: Date.now() }
  await checkNow()
  env.timerFails = 'read'
  start(EXAMPLE)
  await minutes(1)
  expect(env.timer.total).toBe(600)
  env.timerFails = ''
  await minutes(1)
  expect(env.timer.total).toBeGreaterThan(80 * 60)
})

test('not ending with Off: a timer from before goes, none is set', async () => {
  env.timer = { id: 1, total: 600, remain: 600, since: Date.now() }
  await checkNow()
  start(steps([3, 20], ['auto', 30]))
  await minutes(1)
  expect(env.calls).toEqual(['speed 3', 'no timer'])
  await minutes(20)
  expect(sent()).toEqual(['speed 3', 'auto'])
  expect(getRun()).toBe(null)
})

test('asleep over a step: straight to the one that should be running', async () => {
  start(steps([2, 30], [3, 30], [1, 60], ['auto', 30]))
  await minutes(1)
  sleep(70)
  await minutes(1)
  expect(sent()).toEqual(['speed 2', 'speed 1'])
})

test('asleep until a Wait: the setting before it', async () => {
  start(steps([2, 30], [1, 30], ['wait', 60], ['auto', 30]))
  await minutes(1)
  sleep(70)
  await minutes(1)
  expect(sent()).toEqual(['speed 2', 'speed 1'])
})

test('asleep past the end: its timer turned it off, and turned on by hand since, it stays on', async () => {
  start(EXAMPLE)
  await minutes(1)
  sleep(200)
  env.timer = null
  await minutes(2)
  expect(sent()).toEqual(['speed 2'])
  expect(env.device.on).toBe(true)
  expect(getRun()).toBe(null)
})

test('a change by hand lasts until the next step', async () => {
  start(EXAMPLE)
  await minutes(5)
  send({ kind: 'level', level: 3 })
  await minutes(20)
  expect(env.device.level).toBe(3)
  await minutes(6)
  expect(env.device.level).toBe(1)
})

test('turned off in SyncR: over, its timer too', async () => {
  start(EXAMPLE)
  await minutes(5)
  send({ kind: 'power', on: false })
  await vi.advanceTimersByTimeAsync(100)
  expect(getRun()).toBe(null)
  await minutes(120)
  expect(env.device.on).toBe(false)
  expect(env.timer).toBe(null)
  expect(sent()).toEqual(['speed 2', 'off'])
})

test('turning off refused: the queue and its timer stay, the next step is made', async () => {
  start(EXAMPLE)
  await minutes(5)
  env.powerFails = true
  send({ kind: 'power', on: false })
  await minutes(1)
  expect(getRun()).not.toBe(null)
  expect(env.timer).not.toBe(null)
  expect(getLive()).toMatchObject({ status: { on: true } })
  await minutes(25)
  expect(sent()).toEqual(['speed 2', 'speed 1'])
})

test('turned off just as a step is due: the step does not turn it on again', async () => {
  start(steps([2, 30], [1, 60], ['auto', 30]))
  await minutes(29)
  sleep(1)
  send({ kind: 'power', on: false })
  await minutes(3)
  expect(getRun()).toBe(null)
  expect(env.device.on).toBe(false)
})

test('turned off on the purifier while the PC slept: the next step does not turn it on', async () => {
  start(steps([2, 30], [1, 60], ['auto', 30]))
  await minutes(5)
  env.device.on = false
  sleep(30)
  await minutes(3)
  expect(getRun()).toBe(null)
  expect(env.device.on).toBe(false)
})

test('an Off in the middle does not end it', async () => {
  start(steps([2, 10], ['off', 20], ['auto', 30]))
  await minutes(25)
  expect(env.device.on).toBe(false)
  expect(getRun()).not.toBe(null)
  await minutes(6)
  expect(sent()).toEqual(['speed 2', 'off', 'on', 'auto'])
})

test('a Wait first, the purifier off: left off until its step, then its timer', async () => {
  env.device.on = false
  await checkNow()
  start(steps(['wait', 60], [2, 30], ['off', 30]))
  await minutes(59)
  expect(env.calls).toEqual([])
  await minutes(2)
  expect(env.calls).toEqual(['on', 'speed 2', 'timer 30'])
})

test('no internet when a step is due: said, then made once it is back', async () => {
  start(EXAMPLE)
  await minutes(29)
  env.offline = true
  await minutes(5)
  expect(getRun()?.problem).toBe('offline')
  env.offline = false
  await minutes(1)
  expect(env.device.level).toBe(1)
  expect(getRun()?.problem).toBe(null)
  expect(sent()).toEqual(['speed 2', 'speed 1'])
})

test('Cancel leaves the purifier as it is, without the timer', async () => {
  start(EXAMPLE)
  await minutes(5)
  queueAction({ do: 'cancel' })
  await minutes(120)
  expect(sent()).toEqual(['speed 2'])
  expect(env.timer).toBe(null)
  expect(env.device).toEqual({ on: true, mode: 'manual', level: 2 })
})

test('cancelled while its first step is being sent: no timer stays', async () => {
  start(EXAMPLE)
  for (let i = 0; i < 6; i++) await Promise.resolve()
  queueAction({ do: 'cancel' })
  await minutes(3)
  expect(env.timer).toBe(null)
})

test('another one started takes its place', async () => {
  start(EXAMPLE)
  await minutes(5)
  start(steps([3, 10], ['auto', 30]))
  await minutes(1)
  expect(env.timer).toBe(null)
  await minutes(60)
  expect(sent()).toEqual(['speed 2', 'speed 3', 'auto'])
})

test('one without a name takes the last one’s place, the named ones stay in order', () => {
  for (const queue of [...getQueues()]) queueAction({ do: 'delete', id: queue.id })
  const save = (id: string, name: string) => saveQueue({ id, name, steps: EXAMPLE })
  save('a', 'Evening')
  save('b', '')
  save('c', 'Cooking')
  save('d', '')
  save('a', 'Night')
  expect(getQueues().map((queue) => queue.id)).toEqual(['d', 'a', 'c'])
  save('d', 'Kept')
  expect(getQueues().map((queue) => queue.id)).toEqual(['a', 'c', 'd'])
})
