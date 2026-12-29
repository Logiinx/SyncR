import { beforeEach, expect, test, vi } from 'vitest'

// The air purifier's queues, the PC's side (phoneQueues.ts): what it tells the phone, and when.

const env = vi.hoisted(() => ({
  connected: true,
  sent: [] as Record<string, unknown>[],
  hear: {} as Record<string, (event: { payload: unknown }) => void>,
}))

vi.mock('../src/i18n', () => ({ t: (text: string) => text, decimal: String }))
vi.mock('../src/platform', () => ({ isPcApp: () => true, isAndroidApp: () => false }))
vi.mock('@tauri-apps/api/event', () => ({ listen: async (event: string, hear: (typeof env.hear)[string]) => ((env.hear[event] = hear), () => {}) }))
vi.mock('../src/invoke', () => ({
  invoke: async (_: string, { text }: { text: string }) => {
    env.sent.push(JSON.parse(text))
    return true
  },
}))
vi.mock('../src/phoneLink', () => ({ currentLink: () => ({ connected: env.connected }), currentPairing: () => null, onPairingChange: () => {} }))
vi.mock('../src/purifierQueueRun', () => ({ queueAction: () => {} }))
vi.mock('../src/purifierLive', () => ({ checkNow: async () => {} }))
vi.mock('../src/vesync', () => ({ subscribeVesync: () => {}, vesyncReady: () => true }))
vi.stubGlobal('addEventListener', () => {})

const { startPhoneQueues } = await import('../src/phoneQueues')
const { saveQueue } = await import('../src/purifierQueue')
startPhoneQueues()

const save = (name: string) => saveQueue({ id: name, name, steps: [{ what: 2, minutes: 30 }] })
const soon = () => new Promise((resolve) => setTimeout(resolve))
const names = () => env.sent.map(({ queues }) => (queues as { name: string }[]).map((queue) => queue.name))

beforeEach(async () => {
  await soon()
  env.connected = true
  env.sent = []
})

test('several changes in a row are told once, after the last; asked, it tells too', async () => {
  save('a')
  save('b')
  await soon()
  expect(names()).toEqual([['a', 'b']])
  env.hear['link-queues']({ payload: '{"ask":true}' })
  await soon()
  expect(names()).toEqual([['a', 'b'], ['a', 'b']])
})

test('changed while the phone was quiet: told once the link is back', async () => {
  env.connected = false
  env.hear['link-status']({ payload: false })
  save('c')
  await soon()
  expect(env.sent).toEqual([])
  env.hear['link-status']({ payload: true }) // may be heard here before phoneLink.ts
  env.connected = true
  await soon()
  expect(names()).toEqual([['a', 'b', 'c']])
})
