import { afterEach, beforeEach, expect, test, vi } from 'vitest'

// Instant mail's request to the queue cut while it waits (instantMail.ts): asked again within seconds,
// and "not working" only when that fails too. An error that isn't a cut shows at once.

const env = vi.hoisted(() => ({ pulls: 0, answers: [] as (object | Error)[] }))

vi.mock('../src/i18n', () => ({ t: (text: string) => text }))
vi.mock('../src/platform', () => ({ isPcApp: () => true }))
vi.mock('../src/localState', () => ({ read: () => ({ projectId: 'p' }), write: () => {} }))
vi.mock('../src/mailAlerts', () => ({ checkMail: async () => {} }))
vi.mock('../src/gmail', () => ({
  loadAccounts: () => [{ email: 'a@x', enabled: true, pubsub: true }],
  gmailApi: async () => ({}),
  googleApi: async (_: string, url: string) => {
    if (!url.endsWith(':pull')) return {}
    env.pulls++
    const answer = env.answers.shift()
    if (!answer) return new Promise(() => {}) // waits for a signal
    if (answer instanceof Error) throw answer
    return answer
  },
}))

const cut = () => Object.assign(new Error('Pub/Sub pull: TypeError: Failed to fetch'), { offline: true })
const refused = () => Object.assign(new Error('Pub/Sub pull failed (403)'), { status: 403 })
const signal = { receivedMessages: [{ ackId: '1', message: {} }] }

let instantMail: typeof import('../src/instantMail')
let said: ReturnType<typeof vi.spyOn>
let stop = () => {}
beforeEach(async () => {
  vi.useFakeTimers()
  vi.stubGlobal('window', Object.assign(new EventTarget(), { setTimeout, clearTimeout }))
  said = vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.resetModules()
  env.pulls = 0
  instantMail = await import('../src/instantMail')
})
afterEach(() => {
  stop()
  vi.useRealTimers()
  said.mockRestore()
})

test('one cut: asked again after a second, still on, only the log knows', async () => {
  env.answers = [signal, cut(), signal, cut(), signal]
  stop = instantMail.startInstantMail()
  await vi.advanceTimersByTimeAsync(900)
  expect(env.pulls).toBe(2)
  expect(instantMail.instantOn()).toBe(true)
  await vi.advanceTimersByTimeAsync(2_000)
  expect(env.pulls).toBe(6)
  expect(instantMail.instantOn()).toBe(true)
  expect(said.mock.calls).toEqual([['Instant mail: cut, asking again', cut()], ['Instant mail: cut, asking again', cut()]])
})

test('really offline: said after the quick tries, then every minute, and back on', async () => {
  env.answers = [signal, cut(), cut(), cut(), cut(), signal]
  stop = instantMail.startInstantMail()
  await vi.advanceTimersByTimeAsync(5_900)
  expect(env.pulls).toBe(3)
  expect(instantMail.instantOn()).toBe(true)
  await vi.advanceTimersByTimeAsync(200)
  expect(env.pulls).toBe(4)
  expect(instantMail.instantOn()).toBe(false)
  await vi.advanceTimersByTimeAsync(59_000)
  expect(env.pulls).toBe(4)
  await vi.advanceTimersByTimeAsync(61_000)
  expect(env.pulls).toBe(7)
  expect(instantMail.instantOn()).toBe(true)
  expect(said.mock.calls.filter(([what]: unknown[]) => what === 'Instant mail:')).toHaveLength(2)
})

test('refused: said at once', async () => {
  env.answers = [signal, refused()]
  stop = instantMail.startInstantMail()
  await vi.advanceTimersByTimeAsync(10)
  expect(instantMail.instantOn()).toBe(false)
  expect(env.pulls).toBe(2)
})

test('Mail turned off between two tries: not asked again', async () => {
  env.answers = [signal, cut()]
  stop = instantMail.startInstantMail()
  await vi.advanceTimersByTimeAsync(500)
  stop()
  await vi.advanceTimersByTimeAsync(120_000)
  expect(env.pulls).toBe(2)
})
