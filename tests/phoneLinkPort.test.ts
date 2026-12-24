import { afterEach, expect, test, vi } from 'vitest'

// The PC's port for the phone taken when SyncR starts (another SyncR on this PC, or the one before
// still closing): phoneLink.ts tries again until it's free, and stops once the phone is forgotten.

const env = vi.hoisted(() => ({ busy: 0, asked: [] as unknown[] }))

vi.mock('react', () => ({ useSyncExternalStore: (_subscribe: unknown, get: () => unknown) => get() }))
vi.mock('../src/i18n', () => ({ t: (text: string) => text }))
vi.mock('../src/localState', () => ({ read: (_key: string, fallback: unknown) => fallback, write: () => {} }))
vi.mock('../src/platform', () => ({ isPcApp: () => true, isAndroidApp: () => false }))
vi.mock('../src/phoneNotices', () => ({ startPhoneNotices: async () => {} }))
vi.mock('@tauri-apps/api/core', () => ({
  invoke: async (command: string, args: { key: string | null }) => {
    if (command !== 'phone_link_key') return undefined
    env.asked.push(args.key)
    if (args.key !== null && env.busy-- > 0) throw 'port'
  },
}))
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }))
vi.mock('../src/secrets', () => ({
  PHONE_LINK_SECRET: 'phone-link',
  getSecret: () => JSON.stringify({ key: 'K', name: 'Fold' }),
  setSecret: async () => true,
}))
vi.stubGlobal('window', { dispatchEvent: () => true, setInterval: () => 0, clearInterval: () => {} })
vi.spyOn(console, 'error').mockImplementation(() => {})
vi.useFakeTimers()

const { forgetPairing, startPhoneLink } = await import('../src/phoneLink')

afterEach(() => void (env.asked.length = 0))

test('a busy port is tried again until it opens', async () => {
  env.busy = 2
  await startPhoneLink()
  await vi.advanceTimersByTimeAsync(120_000)
  expect(env.asked).toEqual(['K', 'K', 'K'])
})

test('forgotten meanwhile: no more tries', async () => {
  env.busy = 99
  await startPhoneLink()
  await vi.advanceTimersByTimeAsync(0)
  await forgetPairing()
  await vi.advanceTimersByTimeAsync(120_000)
  expect(env.asked).toEqual(['K', null])
})
