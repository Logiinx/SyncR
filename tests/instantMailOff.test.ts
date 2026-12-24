import { expect, test, vi } from 'vitest'

// Mail turned off while instant mail waits for a signal (instantMail.ts: up to 2 minutes): the
// answer is left in the queue, and updates no longer count on the queue (updateSignal.ts).

const env = vi.hoisted(() => ({ checks: 0, asked: [] as string[], answer: (_: unknown) => {} }))

vi.mock('../src/i18n', () => ({ t: (text: string) => text }))
vi.mock('../src/platform', () => ({ isPcApp: () => true }))
vi.mock('../src/localState', () => ({ read: () => ({ projectId: 'p' }), write: () => {} }))
vi.mock('../src/mailAlerts', () => ({ checkMail: async () => void env.checks++ }))
vi.mock('../src/gmail', () => ({
  loadAccounts: () => [{ email: 'a@x', enabled: true, pubsub: true }],
  gmailApi: async () => ({}),
  googleApi: (_: string, url: string) => {
    env.asked.push(url.split(':').pop()!)
    return url.endsWith(':pull') ? new Promise((resolve) => (env.answer = resolve)) : Promise.resolve({})
  },
}))
vi.stubGlobal('window', Object.assign(new EventTarget(), { setTimeout, clearTimeout }))

const { instantOn, startInstantMail } = await import('../src/instantMail')
const signal = { receivedMessages: [{ ackId: '1', message: {} }] }
const settle = () => new Promise((resolve) => setTimeout(resolve, 10))

test('a signal after Mail is off does nothing', async () => {
  const stop = startInstantMail()
  await settle()
  env.answer(signal)
  await settle()
  expect(env.checks).toBe(1)
  expect(env.asked).toEqual(['pull', 'acknowledge', 'pull'])
  expect(instantOn()).toBe(true)

  stop()
  expect(instantOn()).toBe(false)
  env.answer(signal)
  await settle()
  expect(env.checks).toBe(1)
  expect(env.asked).toEqual(['pull', 'acknowledge', 'pull'])
  expect(instantOn()).toBe(false)
})
