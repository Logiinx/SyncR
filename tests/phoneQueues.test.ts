import { beforeEach, expect, test, vi } from 'vitest'

// The air purifier's queues on the phone (phoneQueues.ts): what it shows while the PC is there or
// away, what it does without an answer; and what the PC takes from it (checkedAction).

const env = vi.hoisted(() => ({
  connected: false,
  sent: [] as Record<string, unknown>[],
  goes: true, // the link takes the message
  takes: [] as number[], // ms, for the next ones
  hear: (_: { payload: string }) => {},
  link: [] as (() => void)[],
  notices: [] as string[],
  reads: 0,
}))

vi.mock('../src/i18n', () => ({ t: (text: string) => text, decimal: String }))
vi.mock('../src/platform', () => ({ isPcApp: () => false, isAndroidApp: () => true }))
vi.mock('@tauri-apps/api/event', () => ({ listen: async (_: string, hear: typeof env.hear) => ((env.hear = hear), () => {}) }))
vi.mock('../src/invoke', () => ({
  invoke: async (_: string, { text }: { text: string }) => {
    const takes = env.takes.shift()
    if (takes) await new Promise((resolve) => setTimeout(resolve, takes))
    if (env.goes) env.sent.push(JSON.parse(text))
    return env.goes
  },
}))
vi.mock('../src/phoneLink', () => ({
  currentLink: () => ({ connected: env.connected }),
  currentPairing: () => ({ key: 'K', name: 'PC' }),
  onPairingChange: (listener: () => void) => void env.link.push(listener),
}))
vi.mock('../src/purifierQueueRun', () => ({ queueAction: () => {} }))
vi.mock('../src/purifierLive', () => ({ checkNow: async () => void env.reads++ }))
vi.mock('../src/vesync', () => ({ subscribeVesync: () => {}, vesyncReady: () => true }))
vi.mock('react', () => ({ useSyncExternalStore: (_: unknown, get: () => unknown) => get(), useState: () => [], useEffect: () => {} }))
vi.stubGlobal('window', { dispatchEvent: (event: CustomEvent) => env.notices.push(event.detail as string) })
vi.stubGlobal('document', { visibilityState: 'visible' })
vi.useFakeTimers()

const { askPc, askPcQueues, startPhoneQueues, useQueuesBlocked } = await import('../src/phoneQueues')
const { checkedAction, getQueues, getRun, mayRun } = await import('../src/purifierQueue')
type Status = Parameters<typeof mayRun>[1]
startPhoneQueues()

const QUEUE = { id: 'a', name: 'Evening', steps: [{ what: 2 as const, minutes: 30 }, { what: 'off' as const, minutes: 30 }] }
const link = (connected: boolean) => {
  env.connected = connected
  env.link.forEach((listener) => listener())
}
const says = (more = {}) => env.hear({ payload: JSON.stringify({ queues: [QUEUE], run: null, ready: true, now: Date.now(), ...more }) })
const seconds = (n: number) => vi.advanceTimersByTimeAsync(n * 1000)

beforeEach(async () => {
  link(false)
  await seconds(10)
  env.goes = true
  env.sent = []
  env.notices = []
})

test('connected: it asks; the PC’s queues show, its run on the phone’s clock', async () => {
  link(true)
  await seconds(0)
  expect(env.sent).toEqual([{ ask: true }])
  const now = Date.now()
  says({ run: { ...QUEUE, startedAt: now + 90_000 - 60_000, done: 0, armed: true, problem: null }, now: now + 90_000 }) // the PC's clock runs 90 s fast
  expect(getQueues()).toEqual([QUEUE])
  expect(getRun()?.startedAt).toBe(now - 60_000)
  expect(useQueuesBlocked()).toBe('')
})

test('a step made by the PC: the phone reads the purifier again, only then', async () => {
  link(true)
  says()
  await seconds(5)
  env.reads = 0
  const run = { ...QUEUE, startedAt: Date.now(), done: -1, armed: null, problem: null }
  says({ run: { ...run, done: 0 } })
  says({ run: { ...run, done: 0, armed: true } })
  await seconds(5)
  expect(env.reads).toBe(1)
  says({ run: null })
  await seconds(5)
  expect(env.reads).toBe(2)
})

test('the PC away: said, its queues kept', () => {
  link(true)
  says()
  link(false)
  expect(useQueuesBlocked()).toContain('not connected')
  expect(getQueues()).toEqual([QUEUE])
})

test('the module off on the PC: said', () => {
  link(true)
  says({ ready: false })
  expect(useQueuesBlocked()).toContain('Turn on')
})

test('a PC that doesn’t know queues: said after a while, gone once it answers', async () => {
  link(true)
  await seconds(4)
  expect(useQueuesBlocked()).toBe('')
  await seconds(2)
  expect(useQueuesBlocked()).toContain('up to date')
  expect(env.notices).toEqual([])
  askPcQueues()
  says()
  expect(useQueuesBlocked()).toBe('')
})

test('Start: sent; no answer, said once', async () => {
  link(true)
  says()
  void askPc({ do: 'start', queue: QUEUE })
  says()
  await seconds(6)
  expect(env.notices).toEqual([])
  void askPc({ do: 'start', queue: QUEUE })
  await seconds(6)
  expect(env.notices).toHaveLength(1)
  expect(env.sent.at(-1)).toEqual({ action: { do: 'start', queue: QUEUE } })
})

test('the link lost while editing: the last change goes once it is back, a Start never does', async () => {
  link(true)
  says()
  await seconds(0)
  env.goes = false
  await askPc({ do: 'save', queue: QUEUE })
  expect(env.notices).toEqual([])
  link(false)
  await askPc({ do: 'save', queue: { ...QUEUE, name: 'Night' } })
  await askPc({ do: 'start', queue: QUEUE })
  expect(env.notices).toHaveLength(1)
  // Back, but gone again before it went: kept for the next time
  link(true)
  await seconds(1)
  link(false)
  env.goes = true
  link(true)
  await seconds(0)
  const night = { action: { do: 'save', queue: { ...QUEUE, name: 'Night' } } }
  expect(env.sent.slice(1)).toEqual([night, { ask: true }])
  link(false)
  link(true)
  await seconds(0)
  expect(env.sent.slice(3)).toEqual([{ ask: true }])
})

test('an edit still unsaved, then a newer one that went: the older one is never sent', async () => {
  link(true)
  says()
  await seconds(0)
  env.goes = false
  await askPc({ do: 'save', queue: { ...QUEUE, name: 'Old' } })
  env.goes = true
  await askPc({ do: 'save', queue: { ...QUEUE, name: 'New' } })
  link(false)
  link(true)
  await seconds(0)
  expect(env.sent.map((sent) => (sent.action ? 'New' : 'ask'))).toEqual(['ask', 'New', 'ask'])
  expect(JSON.stringify(env.sent)).not.toContain('Old')
})

test('a name typed fast: one message at a time, in order', async () => {
  link(true)
  await seconds(0)
  env.sent = []
  env.takes = [300, 100, 10] // the first ones are the slowest
  for (const name of ['N', 'Ni', 'Nig']) void askPc({ do: 'save', queue: { ...QUEUE, name } })
  await seconds(1)
  expect(env.sent.map(({ action }) => (action as { queue: { name: string } }).queue.name)).toEqual(['N', 'Ni', 'Nig'])
})

test('what the PC takes from the phone', () => {
  expect(checkedAction({ do: 'start', queue: { ...QUEUE, more: 1 } })).toEqual({ do: 'start', queue: QUEUE })
  expect(checkedAction({ do: 'cancel' })).toEqual({ do: 'cancel' })
  expect(checkedAction({ do: 'delete', id: 'a' })).toEqual({ do: 'delete', id: 'a' })
  const steps = (...list: unknown[]) => checkedAction({ do: 'save', queue: { ...QUEUE, steps: list } })
  const step = QUEUE.steps[0]
  for (const bad of [steps(), steps(...Array(11).fill(step)), steps({ what: 4, minutes: 5 }), steps({ what: 2, minutes: 0 }), steps({ what: 2, minutes: 1e9 }), steps({ what: 2, minutes: 'x' }), steps(null), checkedAction(null), checkedAction('start'), checkedAction({ do: 'reset' }), checkedAction({ do: 'delete' })])
    expect(bad).toBe(null)
})

test('the PC away: its run stays shown until it must be over', () => {
  const run = { ...QUEUE, startedAt: 0, done: 0, armed: true, problem: null }
  const status = (on: boolean) => ({ on }) as Status
  expect(mayRun(run, status(true), 60_000)).toBe(true)
  expect(mayRun(run, status(false), 60_000)).toBe(false) // turned off by hand
  expect(mayRun(run, status(true), 31 * 60_000)).toBe(false) // past its end
  expect(mayRun({ ...run, steps: [{ what: 'wait', minutes: 30 }, ...run.steps] }, status(false), 60_000)).toBe(true)
})
